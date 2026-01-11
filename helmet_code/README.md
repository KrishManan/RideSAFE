<!-- File: ./helmet_code/README.md -->

# Helmet Firmware (ESP32-S3)

This directory contains all ESP32-side firmware variants used throughout the RideSAFE development cycle: BLE bring-up, data collection, ML inference, threshold tuning, and real-world testing.

## Directory Layout
- **cnn_training/** — Python training pipeline for the crash model (separate README here: [cnn_training/README.md](./cnn_training/README.md))
- **helmet_code_BLE_ping/** — minimal BLE sanity check (“is BLE alive?”)
- **helmet_code_data_collection/** — records crash windows / inertial sequences for dataset creation
- **helmet_code_ML_inference/** — runs the trained model for inference on-device
- **helmet_code_ML+threshold/** — combined ML inference + thresholding logic to reduce false positives
- **helmet_code_threshold/** — threshold-only baseline
- **helmet_code_testing/** — real-world testing firmware (logging + iterative tuning)

> Naming convention: the suffix after `helmet_code_` describes the firmware’s role (inference, testing, data collection, etc.).

## Build System
These firmware projects are structured as **PlatformIO** projects (each has `platformio.ini`, `src/`, etc.).

### Build / Upload (Typical)
From inside a specific firmware folder (e.g. `helmet_code_ML+threshold/`):
```bash
pio run
pio run -t upload
````

PlatformIO’s CLI uses `pio run` with targets like `upload`. ([PlatformIO Documentation][3])

### Serial Monitor

```bash
pio device monitor
```

(Or many setups use “upload then monitor” as a combined workflow depending on your environment/targets.) ([PlatformIO Documentation][3])

## How to Choose Which Firmware to Flash

* **Just verify BLE works:** `helmet_code_BLE_ping/`
* **Collect training data:** `helmet_code_data_collection/`
* **Run the model only:** `helmet_code_ML_inference/`
* **Closest to “production” behavior:** `helmet_code_ML+threshold/`
* **Real-world ride testing + logging:** `helmet_code_testing/`

## Integration Notes (BLE → App)

The firmware sends crash alerts over BLE, and the app listens for crash notifications. Keep the UUIDs and payload format consistent between:

* app provider logic (BLE subscription)
* firmware GATT service/characteristics

## Related Docs

* App: [../crash_detection_app/](../crash_detection_app/)
* PCB: [../crash_detection_pcb/](../crash_detection_pcb/)
