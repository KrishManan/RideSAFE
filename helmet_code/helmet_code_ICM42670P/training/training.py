import os, datetime
import numpy as np
import pandas as pd
import tf_keras as keras
from tf_keras import layers, models
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import StandardScaler
from sklearn.utils.class_weight import compute_class_weight
from sklearn.metrics import classification_report, confusion_matrix

# ----------------------
# Config / Hyperparams
# ----------------------
WINDOW_LEN     = 42
NUM_FEATURES   = 7     # [Resultant, ax, ay, az, gx, gy, gz]
BATCH_SIZE     = 32
EPOCHS         = 60
LEARNING_RATE  = 1e-3
VAL_RATIO      = 0.15  # portion of TOTAL for validation
TEST_RATIO     = 0.15  # portion of TOTAL for test

CRASH_CSV     = "crash_windows.csv"
NONCRASH_CSV  = "noncrash_windows.csv"

LOG_DIR       = os.path.join("logs", "fit", datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
CKPT_DIR      = "checkpoints"
BEST_MODEL    = os.path.join(CKPT_DIR, "model_best.h5")
SCALER_PATH   = "scaler_window42x7.pkl"

FEATURE_COLS  = ["Resultant", "ax", "ay", "az", "gx", "gy", "gz"]


# ----------------------
# Data loading helpers
# ----------------------
def load_windows_from_csv(csv_path, label):
    """
    Expects a CSV with rows concatenating many windows.
    Columns (8): Index, Resultant, ax, ay, az, gx, gy, gz
    Each window is 42 rows; total rows must be a multiple of 42.
    Returns X: (N, 42, 7), y: (N,)
    """
    df = pd.read_csv(csv_path)
    # Keep only the 7 features; drop Index column
    data = df[FEATURE_COLS].to_numpy(dtype=np.float32)

    total_rows = data.shape[0]
    assert total_rows % WINDOW_LEN == 0, f"{csv_path}: rows ({total_rows}) not multiple of {WINDOW_LEN}"
    N = total_rows // WINDOW_LEN
    X = data.reshape((N, WINDOW_LEN, NUM_FEATURES))
    y = np.full((N,), label, dtype=np.int32)
    return X, y


def build_datasets():
    Xc, yc = load_windows_from_csv(CRASH_CSV,    label=1)
    Xn, yn = load_windows_from_csv(NONCRASH_CSV, label=0)

    X = np.concatenate([Xc, Xn], axis=0)
    y = np.concatenate([yc, yn], axis=0)

    # Stratified split: first carve out test, then val from the remainder
    X_rest, X_test, y_rest, y_test = train_test_split(
        X, y, test_size=TEST_RATIO, random_state=42, stratify=y
    )
    # Compute val size relative to remaining pool
    val_rel = VAL_RATIO / (1.0 - TEST_RATIO)
    X_train, X_val, y_train, y_val = train_test_split(
        X_rest, y_rest, test_size=val_rel, random_state=42, stratify=y_rest
    )

    # Fit scaler on TRAIN only (per-feature)
    scaler = StandardScaler()
    train_flat = X_train.reshape((-1, NUM_FEATURES))
    scaler.fit(train_flat)

    def apply_scaler(arr):
        s = arr.shape
        flat = arr.reshape((-1, NUM_FEATURES))
        flat_s = scaler.transform(flat)
        return flat_s.reshape(s)

    X_train = apply_scaler(X_train)
    X_val   = apply_scaler(X_val)
    X_test  = apply_scaler(X_test)

    # Class weights for imbalance
    classes = np.array([0, 1])
    cw = compute_class_weight(class_weight='balanced', classes=classes, y=y_train)
    class_weights = {int(c): float(w) for c, w in zip(classes, cw)}

    print("Class counts (train):", dict(zip(*np.unique(y_train, return_counts=True))))
    print("Class weights:", class_weights)

    return (X_train, y_train), (X_val, y_val), (X_test, y_test), class_weights, scaler


# ----------------------
# Model
# ----------------------
def build_model():
    model = models.Sequential([
        layers.Input(shape=(WINDOW_LEN, NUM_FEATURES)),
        layers.Conv1D(16, 5, padding='same', activation='relu'),
        layers.BatchNormalization(),
        layers.Conv1D(32, 5, padding='same', activation='relu'),
        layers.BatchNormalization(),
        layers.MaxPooling1D(2),

        layers.Conv1D(64, 3, padding='same', activation='relu'),
        layers.BatchNormalization(),
        layers.MaxPooling1D(2),

        layers.Flatten(),
        layers.Dense(64, activation='relu'),
        layers.Dropout(0.4),
        layers.Dense(32, activation='relu'),
        layers.Dense(1, activation='sigmoid')
    ])

    model.compile(
        optimizer=keras.optimizers.Adam(learning_rate=LEARNING_RATE),
        loss='binary_crossentropy',
        metrics=[
            'accuracy',
            keras.metrics.Precision(name='precision'),
            keras.metrics.Recall(name='recall'),
            keras.metrics.AUC(name='auc_roc', curve='ROC'),  # ROC-AUC
            keras.metrics.AUC(name='auc_pr',  curve='PR'),   # PR-AUC
        ]
    )
    return model


# ----------------------
# Train & evaluate
# ----------------------
def main():
    (X_train, y_train), (X_val, y_val), (X_test, y_test), class_weights, scaler = build_datasets()

    os.makedirs(CKPT_DIR, exist_ok=True)

    model = build_model()
    model.summary()

    tensorboard_cb = keras.callbacks.TensorBoard(
        log_dir=LOG_DIR, histogram_freq=1, write_graph=True
    )
    ckpt_cb = keras.callbacks.ModelCheckpoint(
        filepath=BEST_MODEL, monitor='val_loss', save_best_only=True
    )
    es_cb = keras.callbacks.EarlyStopping(
        monitor='val_loss', patience=6, restore_best_weights=True
    )
    rlrop_cb = keras.callbacks.ReduceLROnPlateau(
        monitor='val_loss', factor=0.5, patience=3, min_lr=1e-5, verbose=1
    )

    history = model.fit(
        X_train, y_train,
        validation_data=(X_val, y_val),
        epochs=EPOCHS,
        batch_size=BATCH_SIZE,
        class_weight=class_weights,
        callbacks=[tensorboard_cb, ckpt_cb, es_cb, rlrop_cb],
        verbose=2
    )

    print("\n== Test evaluation ==")
    test_metrics = model.evaluate(X_test, y_test, verbose=0)
    for name, val in zip(model.metrics_names, test_metrics):
        print(f"{name}: {val:.4f}")

    # Predictions for detailed report
    y_prob = model.predict(X_test, batch_size=BATCH_SIZE, verbose=0).ravel()
    y_pred = (y_prob >= 0.5).astype(int)

    print("\n== Classification report (threshold=0.5) ==")
    print(classification_report(y_test, y_pred, digits=3))

    print("Confusion matrix:")
    print(confusion_matrix(y_test, y_pred))

    # Save scaler to reuse at inference/conversion time
    import joblib
    joblib.dump(scaler, SCALER_PATH)
    print(f"\nSaved scaler to {SCALER_PATH}")
    print(f"Best model saved to {BEST_MODEL}")
    print(f"TensorBoard logs in {LOG_DIR}\n"
          f"Launch: tensorboard --logdir {os.path.dirname(LOG_DIR)}")

if __name__ == "__main__":
    main()
