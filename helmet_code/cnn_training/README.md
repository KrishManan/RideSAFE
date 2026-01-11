<!-- File: ./helmet_code/cnn_training/README.md -->

# CNN Training (Crash Model)

This folder contains the Python training pipeline used to train the crash-detection model (and supporting scripts for log cleanup/merging).

## What’s Inside

Key scripts:
- `training.py` — main training script
- `requirements.txt` — Python dependencies
- `clean_ble_log.py` — log cleaning utility
- `merge_txt_dir.py` — merges/organizes logs or text datasets

Data Collection:
- Collect data in BLE logs from [../helmet_code_data_collection/](../helmet_code_data_collection/) using nrf connect app

## Setup
```bash
python -m venv .venv
# activate it:
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate

pip install -r requirements.txt
````

## Run Training

```bash
python training.py
```


