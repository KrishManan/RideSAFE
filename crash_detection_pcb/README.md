<!-- File: ./crash_detection_pcb/README.md -->

# Crash Detection PCB

This directory contains PCB-related assets for the RideSAFE helmet module, including manufacturing outputs and design backups.

## What’s Inside
- **Manufacturing Files/**  
  Files used to order/assemble the PCB (commonly includes Gerbers, drill, BOM, pick-and-place, assembly drawings, etc.).
- **Helmet Crash Detection PCB KiCAD Files**
    Schematic and PCB Layout Files for KiCAD

## Ordering Notes
- Double-check polarity/orientation for IMU, ESD diodes, and any power management ICs
- If using assembly services, include:
  - BOM with MPNs
  - pick-and-place file
  - assembly drawing

## Safety / Validation
Before helmet mounting:
- Validate charging and thermal behavior
- Validate IMU readings and crash event generation
- Validate BLE communication stability

## Related Docs
- App: [../crash_detection_app/](../crash_detection_app/)
- Enclosures: [../3D_models/](../3D_models/)
