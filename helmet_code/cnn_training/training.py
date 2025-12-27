#!/usr/bin/env python3
"""
Train a tiny 1D CNN on (128,6) IMU windows for binary crash detection,
then export:
- best.keras (Keras model)
- model_float32.tflite
- model_int8.tflite  (fully int8, for TFLite Micro / ESP32)
- model_int8.h       (C array)
- quant_params.json  (input/output scale & zero_point)
"""

import argparse
import json
import os
import random
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Tuple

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


def _maybe_extract_windows_from_text(text: str) -> List[np.ndarray]:
    """
    Extract windows from your dump text.
    We look for a CSV header containing:
    'Index, ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw'
    then read the next 128 lines that look like CSV int rows.
    """
    lines = text.splitlines()

    # Find header line index
    header_idx = None
    header_regex = re.compile(r"^\s*Index\s*,\s*ax_raw\s*,\s*ay_raw\s*,\s*az_raw\s*,\s*gx_raw\s*,\s*gy_raw\s*,\s*gz_raw\s*$")
    for i, ln in enumerate(lines):
        if header_regex.match(ln.strip()):
            header_idx = i
            break
    if header_idx is None:
        return []

    # Read data rows after header
    data = []
    row_regex = re.compile(r"^\s*\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*$")
    for ln in lines[header_idx + 1:]:
        if row_regex.match(ln):
            parts = [p.strip() for p in ln.split(",")]
            # idx = int(parts[0])  # not strictly needed
            vals = list(map(int, parts[1:]))  # 6 ints
            data.append(vals)
        # Stop once we have 128 rows (one window)
        if len(data) == WINDOW_SAMPLES:
            break

    if len(data) != WINDOW_SAMPLES:
        return []

    raw = np.array(data, dtype=np.int16)  # (128,6)
    return [raw]


def _raw_to_float_features(raw_128x6: np.ndarray) -> np.ndarray:
    """
    Convert raw int16 IMU to float features.
    accel -> g, gyro -> dps, then normalize to roughly [-1,1] range:
      accel_g / 16, gyro_dps / 2000
    This helps training and makes int8 quantization behave nicely.
    """
    raw = raw_128x6.astype(np.float32)

    ax = raw[:, 0] * ACCEL_SCALE_G_PER_LSB
    ay = raw[:, 1] * ACCEL_SCALE_G_PER_LSB
    az = raw[:, 2] * ACCEL_SCALE_G_PER_LSB

    gx = raw[:, 3] * GYRO_SCALE_DPS_PER_LSB
    gy = raw[:, 4] * GYRO_SCALE_DPS_PER_LSB
    gz = raw[:, 5] * GYRO_SCALE_DPS_PER_LSB

    # Normalize to approx [-1,1]
    ax /= ACCEL_FSR_G
    ay /= ACCEL_FSR_G
    az /= ACCEL_FSR_G

    gx /= GYRO_FSR_DPS
    gy /= GYRO_FSR_DPS
    gz /= GYRO_FSR_DPS

    x = np.stack([ax, ay, az, gx, gy, gz], axis=-1).astype(np.float32)  # (128,6)
    return x


def load_dataset(data_dir: Path) -> List[ParsedWindow]:
    windows: List[ParsedWindow] = []

    for label_name, y in [("crash", 1), ("noncrash", 0)]:
        folder = data_dir / label_name
        if not folder.exists():
            raise FileNotFoundError(f"Missing folder: {folder}")

        for fp in sorted(folder.rglob("*")):
            if fp.is_dir():
                continue
            if fp.suffix.lower() not in [".txt", ".log", ".csv"]:
                continue

            text = fp.read_text(encoding="utf-8", errors="ignore")
            raws = _maybe_extract_windows_from_text(text)
            for raw in raws:
                x = _raw_to_float_features(raw)
                if x.shape != (WINDOW_SAMPLES, N_FEATURES):
                    continue
                windows.append(ParsedWindow(x=x, y=y, source=str(fp)))

    if not windows:
        raise RuntimeError("No windows found. Check your data format / folders.")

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
        val  = arr[n_test:n_test+n_val]
        train = arr[n_test+n_val:]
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

    model = tf.keras.Model(inp, out, name="tiny_1dcnn_crash")
    return model


def make_representative_dataset(x_train: np.ndarray, max_samples: int = 200):
    """
    Representative dataset generator for full-int8 post-training quantization.
    TensorFlow uses this to calibrate activation ranges. :contentReference[oaicite:2]{index=2}
    """
    n = min(len(x_train), max_samples)
    for i in range(n):
        # converter expects list of input tensors
        yield [x_train[i:i+1].astype(np.float32)]


def export_int8_tflite(model: tf.keras.Model, x_train: np.ndarray, out_path: Path) -> bytes:
    """
    Fully int8 quantization:
      optimizations = DEFAULT
      representative_dataset provided
      supported_ops = INT8
      inference input/output = int8
    :contentReference[oaicite:3]{index=3}
    """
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

    params = {
        "input": {
            "dtype": str(in_details["dtype"]),
            "shape": list(in_details["shape"]),
            "scale": float(in_details["quantization_parameters"]["scales"][0]) if len(in_details["quantization_parameters"]["scales"]) else None,
            "zero_point": int(in_details["quantization_parameters"]["zero_points"][0]) if len(in_details["quantization_parameters"]["zero_points"]) else None,
        },
        "output": {
            "dtype": str(out_details["dtype"]),
            "shape": list(out_details["shape"]),
            "scale": float(out_details["quantization_parameters"]["scales"][0]) if len(out_details["quantization_parameters"]["scales"]) else None,
            "zero_point": int(out_details["quantization_parameters"]["zero_points"][0]) if len(out_details["quantization_parameters"]["zero_points"]) else None,
        },
    }
    out_json.write_text(json.dumps(params, indent=2), encoding="utf-8")
    return params


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data_dir", type=str, required=True, help="Path to data/ with crash/ and noncrash/")
    ap.add_argument("--out_dir", type=str, default="out", help="Output directory")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--val_ratio", type=float, default=0.15)
    ap.add_argument("--test_ratio", type=float, default=0.15)
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--batch", type=int, default=64)
    args = ap.parse_args()

    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    windows = load_dataset(data_dir)
    print(f"Loaded {len(windows)} windows total: "
          f"{sum(w.y==1 for w in windows)} crash, {sum(w.y==0 for w in windows)} noncrash")

    train_w, val_w, test_w = stratified_split(windows, args.seed, args.val_ratio, args.test_ratio)
    x_train, y_train = to_xy(train_w)
    x_val, y_val = to_xy(val_w)
    x_test, y_test = to_xy(test_w)

    print(f"Split: train={len(train_w)}, val={len(val_w)}, test={len(test_w)}")

    # Build + train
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

    history = model.fit(
        x_train, y_train,
        validation_data=(x_val, y_val),
        epochs=args.epochs,
        batch_size=args.batch,
        callbacks=callbacks,
        verbose=1,
    )

    # Final eval
    test_metrics = model.evaluate(x_test, y_test, verbose=0)
    print("Test metrics:", dict(zip(model.metrics_names, test_metrics)))

    # Export models
    float_path = out_dir / "model_float32.tflite"
    int8_path = out_dir / "model_int8.tflite"

    export_float_tflite(model, float_path)
    tflite_bytes = export_int8_tflite(model, x_train, int8_path)

    # Export C header + quant params
    write_c_array(tflite_bytes, out_dir / "model_int8.h", var_name="g_crash_model")
    qp = extract_quant_params(int8_path, out_dir / "quant_params.json")
    print("Quant params written:", qp)

    print("\nDone.")
    print(f"- TensorBoard: tensorboard --logdir {log_dir}")
    print(f"- INT8 model:  {int8_path}")
    print(f"- C header:    {out_dir / 'model_int8.h'}")


if __name__ == "__main__":
    main()
