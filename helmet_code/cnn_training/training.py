#!/usr/bin/env python3
"""
Train a tiny 1D CNN on (128,6) IMU windows for binary crash detection,
with optional time-series augmentation, then export:
- best.keras (Keras model)
- model_float32.tflite
- model_int8.tflite  (fully int8, for TFLite Micro / ESP32)
- model_int8.h       (C array)
- quant_params.json  (input/output scale & zero_point)

DATA FORMAT (both files):
Repeated blocks like:

CRASH_BEGIN
Index., ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw
0., 2, -16, 64, -771, -628, 712
...
127., ...
CRASH_END

Notes:
- empty lines are OK
- header line is optional (ignored if present)
- begin/end tag can be CRASH_* or NONCRASH_* etc (we accept "*_BEGIN" and "*_END")
"""

import argparse
import json
import random
import re
from dataclasses import dataclass
from pathlib import Path
from typing import List, Tuple

import numpy as np
import tensorflow as tf


# -----------------------------
# Config (matches your firmware)
# -----------------------------
WINDOW_SAMPLES = 128
N_FEATURES = 6

ACCEL_FSR_G = 16.0
GYRO_FSR_DPS = 2000.0
ACCEL_SCALE_G_PER_LSB = ACCEL_FSR_G / 32768.0
GYRO_SCALE_DPS_PER_LSB = GYRO_FSR_DPS / 32768.0


@dataclass
class ParsedWindow:
    x: np.ndarray  # shape (128,6), float32
    y: int         # 1=crash, 0=noncrash
    source: str


# Accept CRASH_BEGIN/END, NONCRASH_BEGIN/END, etc.
BEGIN_RE = re.compile(r"^\s*([A-Z0-9_]+)_BEGIN\s*$", re.IGNORECASE)
END_RE   = re.compile(r"^\s*([A-Z0-9_]+)_END\s*$", re.IGNORECASE)

# “Index., ax_raw, ...” (anything starting with Index)
HEADER_RE = re.compile(r"^\s*index\b", re.IGNORECASE)

# Robust row parsing: just grab ints from the line.
# We expect 7 ints: idx + 6 values.
INT_RE = re.compile(r"-?\d+")


def _raw_to_float_features(raw_128x6: np.ndarray) -> np.ndarray:
    """
    Convert raw int16 IMU to float features.
    accel -> g, gyro -> dps, then normalize to roughly [-1,1]:
      accel_g / 16, gyro_dps / 2000
    """
    raw = raw_128x6.astype(np.float32)

    ax = raw[:, 0] * ACCEL_SCALE_G_PER_LSB
    ay = raw[:, 1] * ACCEL_SCALE_G_PER_LSB
    az = raw[:, 2] * ACCEL_SCALE_G_PER_LSB

    gx = raw[:, 3] * GYRO_SCALE_DPS_PER_LSB
    gy = raw[:, 4] * GYRO_SCALE_DPS_PER_LSB
    gz = raw[:, 5] * GYRO_SCALE_DPS_PER_LSB

    ax /= ACCEL_FSR_G
    ay /= ACCEL_FSR_G
    az /= ACCEL_FSR_G

    gx /= GYRO_FSR_DPS
    gy /= GYRO_FSR_DPS
    gz /= GYRO_FSR_DPS

    return np.stack([ax, ay, az, gx, gy, gz], axis=-1).astype(np.float32)  # (128,6)


def parse_windows_from_txt(fp: Path, label: int, verbose: bool = True) -> List[ParsedWindow]:
    """
    Parse ALL windows from a single txt file that contains repeated *_BEGIN ... *_END blocks.
    Inside a block, we collect lines that contain 7 integers (idx + 6 channels).
    Empty lines and header lines are ignored.

    If a block has != 128 rows, it is skipped (with a warning).
    """
    text = fp.read_text(encoding="utf-8", errors="ignore")
    lines = text.splitlines()

    windows: List[ParsedWindow] = []
    in_block = False
    cur_tag = None
    rows: List[List[int]] = []

    def finalize_block(tag: str, rows_local: List[List[int]]):
        if len(rows_local) != WINDOW_SAMPLES:
            if verbose and len(rows_local) > 0:
                print(f"[WARN] {fp.name}: {tag} block had {len(rows_local)} rows (expected {WINDOW_SAMPLES}); skipping.")
            return

        raw = np.array(rows_local, dtype=np.int16)  # (128,6)
        x = _raw_to_float_features(raw)
        windows.append(ParsedWindow(x=x, y=label, source=f"{fp}#{tag}#{len(windows)}"))

    for ln in lines:
        line = ln.strip()
        if not line:
            continue

        m_begin = BEGIN_RE.match(line)
        if m_begin:
            # If nested begin happens, finalize the previous block first.
            if in_block and rows:
                finalize_block(cur_tag or "BLOCK", rows)
            in_block = True
            cur_tag = (m_begin.group(1) or "BLOCK").upper()
            rows = []
            continue

        m_end = END_RE.match(line)
        if m_end and in_block:
            finalize_block(cur_tag or (m_end.group(1) or "BLOCK"), rows)
            in_block = False
            cur_tag = None
            rows = []
            continue

        if not in_block:
            continue

        if HEADER_RE.match(line):
            continue

        nums = INT_RE.findall(line)
        if len(nums) == 7:
            vals = list(map(int, nums[1:7]))  # ax,ay,az,gx,gy,gz
            rows.append(vals)

    # EOF while in block
    if in_block and rows:
        finalize_block(cur_tag or "BLOCK", rows)

    return windows


def load_dataset_from_two_files(crash_txt: Path, noncrash_txt: Path) -> List[ParsedWindow]:
    windows: List[ParsedWindow] = []
    windows += parse_windows_from_txt(crash_txt, label=1, verbose=True)
    windows += parse_windows_from_txt(noncrash_txt, label=0, verbose=True)

    if not windows:
        raise RuntimeError("No windows found. Check your txt formatting and BEGIN/END markers.")

    return windows


def stratified_split(items: List[ParsedWindow], seed: int, val_ratio: float, test_ratio: float):
    rnd = random.Random(seed)
    crash = [w for w in items if w.y == 1]
    non   = [w for w in items if w.y == 0]
    rnd.shuffle(crash)
    rnd.shuffle(non)

    def split_class(arr):
        n = len(arr)
        n_test = int(round(n * test_ratio))
        n_val  = int(round(n * val_ratio))
        test = arr[:n_test]
        val  = arr[n_test:n_test + n_val]
        train = arr[n_test + n_val:]
        return train, val, test

    tr_c, va_c, te_c = split_class(crash)
    tr_n, va_n, te_n = split_class(non)

    train = tr_c + tr_n
    val   = va_c + va_n
    test  = te_c + te_n

    rnd.shuffle(train); rnd.shuffle(val); rnd.shuffle(test)
    return train, val, test


def to_xy(batch: List[ParsedWindow]) -> Tuple[np.ndarray, np.ndarray]:
    x = np.stack([b.x for b in batch], axis=0).astype(np.float32)  # (N,128,6)
    y = np.array([b.y for b in batch], dtype=np.int32)            # (N,)
    return x, y


def build_tiny_cnn(input_shape=(WINDOW_SAMPLES, N_FEATURES)) -> tf.keras.Model:
    inp = tf.keras.Input(shape=input_shape)

    x = tf.keras.layers.Conv1D(16, kernel_size=5, padding="same", use_bias=False)(inp)
    x = tf.keras.layers.BatchNormalization()(x)
    x = tf.keras.layers.ReLU()(x)

    x = tf.keras.layers.SeparableConv1D(32, kernel_size=5, padding="same", use_bias=False)(x)
    x = tf.keras.layers.BatchNormalization()(x)
    x = tf.keras.layers.ReLU()(x)
    x = tf.keras.layers.MaxPool1D(pool_size=2)(x)  # 128 -> 64

    x = tf.keras.layers.SeparableConv1D(32, kernel_size=3, padding="same", use_bias=False)(x)
    x = tf.keras.layers.BatchNormalization()(x)
    x = tf.keras.layers.ReLU()(x)

    x = tf.keras.layers.GlobalAveragePooling1D()(x)
    x = tf.keras.layers.Dropout(0.2)(x)

    out = tf.keras.layers.Dense(1, activation="sigmoid")(x)
    return tf.keras.Model(inp, out, name="tiny_1dcnn_crash")


# -----------------------------
# Augmentation (training only)
# -----------------------------
def _random_rotation_matrix(max_rad: tf.Tensor) -> tf.Tensor:
    """
    Random 3D rotation matrix using axis-angle (Rodrigues).
    max_rad: scalar float32 radians, rotation sampled in [-max_rad, +max_rad].
    """
    axis = tf.random.normal([3], dtype=tf.float32)
    axis = axis / (tf.norm(axis) + 1e-8)
    x, y, z = axis[0], axis[1], axis[2]

    theta = tf.random.uniform([], -max_rad, max_rad, dtype=tf.float32)
    c = tf.cos(theta)
    s = tf.sin(theta)
    C = 1.0 - c

    # Rodrigues rotation formula
    r00 = c + x*x*C
    r01 = x*y*C - z*s
    r02 = x*z*C + y*s

    r10 = y*x*C + z*s
    r11 = c + y*y*C
    r12 = y*z*C - x*s

    r20 = z*x*C - y*s
    r21 = z*y*C + x*s
    r22 = c + z*z*C

    R = tf.stack([
        tf.stack([r00, r01, r02]),
        tf.stack([r10, r11, r12]),
        tf.stack([r20, r21, r22]),
    ])
    return R  # (3,3)


def augment_window(x: tf.Tensor,
                   jitter_std: float,
                   scale_range: float,
                   shift_max: int,
                   rot_prob: float,
                   rot_max_deg: float,
                   bias_std: float,
                   clip_abs: float) -> tf.Tensor:
    """
    x: (128,6) float32, normalized already (~[-1,1]).
    Returns augmented x with same shape.
    """
    x = tf.cast(x, tf.float32)

    # 1) Random circular time shift
    if shift_max > 0:
        shift = tf.random.uniform([], -shift_max, shift_max + 1, dtype=tf.int32)
        x = tf.roll(x, shift=shift, axis=0)

    accel = x[:, 0:3]
    gyro  = x[:, 3:6]

    # 2) Random 3D rotation (apply same R to accel+gyro)
    if rot_prob > 0.0 and rot_max_deg > 0.0:
        p = tf.random.uniform([], 0.0, 1.0, dtype=tf.float32)

        def _do_rot():
            max_rad = tf.constant(rot_max_deg * np.pi / 180.0, dtype=tf.float32)
            R = _random_rotation_matrix(max_rad)
            # (T,3) @ (3,3)^T
            a2 = tf.linalg.matmul(accel, R, transpose_b=True)
            g2 = tf.linalg.matmul(gyro,  R, transpose_b=True)
            return a2, g2

        accel, gyro = tf.cond(p < rot_prob, _do_rot, lambda: (accel, gyro))

    # 3) Random per-axis scaling
    if scale_range > 0.0:
        a_scale = tf.random.uniform([3], 1.0 - scale_range, 1.0 + scale_range, dtype=tf.float32)
        g_scale = tf.random.uniform([3], 1.0 - scale_range, 1.0 + scale_range, dtype=tf.float32)
        accel = accel * a_scale
        gyro  = gyro  * g_scale

    x = tf.concat([accel, gyro], axis=-1)

    # 4) Jitter noise
    if jitter_std > 0.0:
        x = x + tf.random.normal(tf.shape(x), mean=0.0, stddev=jitter_std, dtype=tf.float32)

    # 5) Small bias drift (constant offset per channel for the whole window)
    if bias_std > 0.0:
        b = tf.random.normal([6], mean=0.0, stddev=bias_std, dtype=tf.float32)
        x = x + b[None, :]

    # 6) Clip to keep extremes bounded (helps avoid crazy augmented values)
    if clip_abs > 0.0:
        x = tf.clip_by_value(x, -clip_abs, clip_abs)

    return x


def make_train_dataset(x_train: np.ndarray,
                       y_train: np.ndarray,
                       batch: int,
                       seed: int,
                       augment: bool,
                       jitter_std: float,
                       scale_range: float,
                       shift_max: int,
                       rot_prob: float,
                       rot_max_deg: float,
                       bias_std: float,
                       clip_abs: float) -> tf.data.Dataset:
    ds = tf.data.Dataset.from_tensor_slices((x_train, y_train))
    ds = ds.shuffle(buffer_size=len(x_train), seed=seed, reshuffle_each_iteration=True)

    if augment:
        ds = ds.map(
            lambda x, y: (augment_window(
                x,
                jitter_std=jitter_std,
                scale_range=scale_range,
                shift_max=shift_max,
                rot_prob=rot_prob,
                rot_max_deg=rot_max_deg,
                bias_std=bias_std,
                clip_abs=clip_abs,
            ), y),
            num_parallel_calls=tf.data.AUTOTUNE
        )

    ds = ds.batch(batch).prefetch(tf.data.AUTOTUNE)
    return ds


# -----------------------------
# TFLite export helpers
# -----------------------------
def make_representative_dataset(x_train: np.ndarray, max_samples: int = 200):
    n = min(len(x_train), max_samples)
    for i in range(n):
        yield [x_train[i:i+1].astype(np.float32)]


def export_int8_tflite(model: tf.keras.Model, x_train: np.ndarray, out_path: Path) -> bytes:
    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.representative_dataset = lambda: make_representative_dataset(x_train)

    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.int8
    converter.inference_output_type = tf.int8

    tflite_model = converter.convert()
    out_path.write_bytes(tflite_model)
    return tflite_model


def export_float_tflite(model: tf.keras.Model, out_path: Path) -> bytes:
    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    tflite_model = converter.convert()
    out_path.write_bytes(tflite_model)
    return tflite_model


def write_c_array(tflite_bytes: bytes, header_path: Path, var_name: str = "g_model") -> None:
    hex_bytes = ", ".join(f"0x{b:02x}" for b in tflite_bytes)
    content = f"""#pragma once
#include <cstdint>
#include <cstddef>

static const unsigned char {var_name}[] = {{
  {hex_bytes}
}};

static const size_t {var_name}_len = sizeof({var_name});
"""
    header_path.write_text(content, encoding="utf-8")


def extract_quant_params(tflite_path: Path, out_json: Path):
    interpreter = tf.lite.Interpreter(model_path=str(tflite_path))
    interpreter.allocate_tensors()

    in_details = interpreter.get_input_details()[0]
    out_details = interpreter.get_output_details()[0]

    def _shape_list(shape_arr):
        return [int(x) for x in shape_arr]

    def _first_or_none(arr, caster):
        return caster(arr[0]) if arr is not None and len(arr) else None

    in_q = in_details.get("quantization_parameters", {})
    out_q = out_details.get("quantization_parameters", {})

    params = {
        "input": {
            "dtype": str(in_details["dtype"]),
            "shape": _shape_list(in_details["shape"]),
            "scale": _first_or_none(in_q.get("scales", []), float),
            "zero_point": _first_or_none(in_q.get("zero_points", []), int),
        },
        "output": {
            "dtype": str(out_details["dtype"]),
            "shape": _shape_list(out_details["shape"]),
            "scale": _first_or_none(out_q.get("scales", []), float),
            "zero_point": _first_or_none(out_q.get("zero_points", []), int),
        },
    }

    out_json.write_text(json.dumps(params, indent=2), encoding="utf-8")
    return params


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crash_txt", type=str, required=True, help="Path to crash windows txt")
    ap.add_argument("--noncrash_txt", type=str, required=True, help="Path to noncrash windows txt")
    ap.add_argument("--out_dir", type=str, default="out", help="Output directory")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--val_ratio", type=float, default=0.15)
    ap.add_argument("--test_ratio", type=float, default=0.15)
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--batch", type=int, default=64)

    # Augmentation knobs
    ap.add_argument("--augment", action="store_true", help="Enable training augmentation")
    ap.add_argument("--no_augment", action="store_true", help="Disable training augmentation")
    ap.add_argument("--jitter_std", type=float, default=0.02, help="Gaussian noise std on normalized features")
    ap.add_argument("--scale_range", type=float, default=0.10, help="Per-axis scale range, e.g. 0.10 => [0.9..1.1]")
    ap.add_argument("--shift_max", type=int, default=4, help="Max circular time shift in samples (±shift_max)")
    ap.add_argument("--rot_prob", type=float, default=0.6, help="Probability of applying 3D rotation")
    ap.add_argument("--rot_max_deg", type=float, default=20.0, help="Max rotation magnitude (degrees)")
    ap.add_argument("--bias_std", type=float, default=0.01, help="Per-channel bias drift std")
    ap.add_argument("--clip_abs", type=float, default=1.5, help="Clip augmented features to [-clip_abs, +clip_abs]")

    args = ap.parse_args()

    tf.random.set_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)

    crash_txt = Path(args.crash_txt)
    noncrash_txt = Path(args.noncrash_txt)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    windows = load_dataset_from_two_files(crash_txt, noncrash_txt)
    n_crash = sum(w.y == 1 for w in windows)
    n_non   = sum(w.y == 0 for w in windows)
    print(f"Loaded {len(windows)} windows total: {n_crash} crash, {n_non} noncrash")

    train_w, val_w, test_w = stratified_split(windows, args.seed, args.val_ratio, args.test_ratio)
    x_train, y_train = to_xy(train_w)
    x_val, y_val = to_xy(val_w)
    x_test, y_test = to_xy(test_w)

    print(f"Split: train={len(train_w)}, val={len(val_w)}, test={len(test_w)}")

    # Decide augmentation on/off
    do_aug = True
    if args.no_augment:
        do_aug = False
    if args.augment:
        do_aug = True

    ds_train = make_train_dataset(
        x_train, y_train,
        batch=args.batch,
        seed=args.seed,
        augment=do_aug,
        jitter_std=args.jitter_std,
        scale_range=args.scale_range,
        shift_max=args.shift_max,
        rot_prob=args.rot_prob,
        rot_max_deg=args.rot_max_deg,
        bias_std=args.bias_std,
        clip_abs=args.clip_abs,
    )
    print(f"Augmentation: {'ON' if do_aug else 'OFF'} "
          f"(jitter_std={args.jitter_std}, scale_range={args.scale_range}, shift_max={args.shift_max}, "
          f"rot_prob={args.rot_prob}, rot_max_deg={args.rot_max_deg}, bias_std={args.bias_std}, clip_abs={args.clip_abs})")

    model = build_tiny_cnn()
    model.compile(
        optimizer=tf.keras.optimizers.Adam(1e-3),
        loss="binary_crossentropy",
        metrics=[
            "accuracy",
            tf.keras.metrics.AUC(name="auc"),
            tf.keras.metrics.Precision(name="precision"),
            tf.keras.metrics.Recall(name="recall"),
        ],
    )
    model.summary()

    log_dir = out_dir / "tb"
    callbacks = [
        tf.keras.callbacks.TensorBoard(log_dir=str(log_dir)),
        tf.keras.callbacks.ModelCheckpoint(
            filepath=str(out_dir / "best.keras"),
            monitor="val_auc",
            mode="max",
            save_best_only=True,
        ),
        tf.keras.callbacks.EarlyStopping(
            monitor="val_auc",
            mode="max",
            patience=10,
            restore_best_weights=True,
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_auc",
            mode="max",
            factor=0.5,
            patience=4,
            min_lr=1e-5,
        ),
    ]

    model.fit(
        ds_train,
        validation_data=(x_val, y_val),
        epochs=args.epochs,
        callbacks=callbacks,
        verbose=1,
    )

    test_metrics = model.evaluate(x_test, y_test, verbose=0)
    print("Test metrics:", dict(zip(model.metrics_names, test_metrics)))

    float_path = out_dir / "model_float32.tflite"
    int8_path = out_dir / "model_int8.tflite"

    export_float_tflite(model, float_path)
    tflite_bytes = export_int8_tflite(model, x_train, int8_path)

    write_c_array(tflite_bytes, out_dir / "model_int8.h", var_name="g_crash_model")
    qp = extract_quant_params(int8_path, out_dir / "quant_params.json")
    print("Quant params written:", qp)

    print("\nDone.")
    print(f"- TensorBoard: tensorboard --logdir {log_dir}")
    print(f"- INT8 model:  {int8_path}")
    print(f"- C header:    {out_dir / 'model_int8.h'}")


if __name__ == "__main__":
    main()
