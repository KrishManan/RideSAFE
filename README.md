<!-- File: ./README.md -->


**Note: This repository is not complete, certain parts of the source code and more recent iterations of the PCB and CAD are not included due to an ongoing patent filing. This repository does include most of RideSAFE, but doesn't include the following:**
- Recent ML model implementations (as outlined here: [Improved ML Paper (PDF)](./Assets/Improved_Embedded_Crash_Detection_Research.pdf))
- Version 3 of the RideSAFE PCB
- Updated BOMs 
- Updated Android app with pilot testing capabilities
- Helmet integration CAD files

# RideSAFE: Low-Power, Real-Time Helmet Crash Detection with On-Device ML and Bluetooth Low Energy Integration


![RideSAFE System Diagram](./Assets/System_Diagram.jpg)

## Abstract
Urban delivery riders face high crash risk while relying on minimal protection beyond standard helmets. This project develops an integrated crash-detection system that combines embedded sensing, on-device AI, and a mobile application to detect crashes and automate emergency response. A custom ESP32-S3 PCB with a 6-axis IMU, and power path management continuously collects inertial data and runs a lightweight machine learning model trained to distinguish severe impact signatures from normal riding events. When the model flags a likely crash, the helmet transmits a Bluetooth Low Energy alert to a companion mobile app. The app prompts the rider to confirm their safety; if no response is received within ten seconds, it automatically initiates a call to a preconfigured emergency contact. Preliminary testing in simulated crash events and abrupt stops shows the feasibility of this system, demonstrating high reliability and low cost. The ML layer provides over 85% accuracy in testing, increasing to over 95% for high acceleration events (These metrics are outdated, new training data and improved model architectures have improved performance). End-to-end alert latency from crash to phone notification remained under 200ms, battery life averages over 12 hours of continuous usage, and the system demonstrates significant impact resistance. RideSAFE's AI-enhanced safety layer for delivery workers and other vulnerable road users offers a cheap, easily integrated solution for large deployment for delivery drivers and other riders.

## What RideSAFE Does (End-to-End)
1. **Helmet/PCB senses motion** using an IMU and runs a lightweight crash model + thresholds. (**[RideSAFE Firmware](./helmet_code/helmet_code_ML+threshold/src/main.cpp)**)
2. On a suspected crash, the helmet **sends a BLE alert** to the phone.
3. The mobile app shows a **10-second “Are you OK?” prompt**.
4. If the rider doesn’t respond, the app **texts and/or calls** a configured emergency contact.

## Repo Structure (Start Here)

- **[crash_detection_app/](./crash_detection_app/)** — React Native (Expo) companion app (BLE, crash UI, SMS/call escalation).
- **[helmet_code/](./helmet_code/)** — ESP32 firmware projects (data collection, inference, testing, BLE alerting) + ML tooling.
- **[crash_detection_pcb/](./crash_detection_pcb/)** — PCB design/manufacturing outputs and backups.
- **[3D_models/](./3D_models/)** — 3D-printable enclosures, mounts, display stand, attachment mechanisms.
- **[Images/](./Images/)** — diagrams and figures used in documentation/posters.

### Research Papers
- **[Improved ML Paper (PDF)](./Assets/Improved_Embedded_Crash_Detection_Research.pdf)**
- **[Research Paper (PDF)](./Assets/RideSAFE_Research_Paper.pdf)**

## Quick Start
### 1) Run the Mobile App
See **[crash_detection_app/README.md](./crash_detection_app/README.md)** for setup, BLE pairing, and Android build/run instructions.

### 2) Flash the Helmet Firmware
See **[helmet_code/README.md](./helmet_code/README.md)** for the different firmware variants and how to build/upload with PlatformIO.

### 3) Hardware + Enclosures
- PCB manufacturing outputs: **[crash_detection_pcb/README.md](./crash_detection_pcb/README.md)**
- Printables & mounts: **[3D_models/README.md](./3D_models/README.md)**

## Safety Note
RideSAFE is a research/engineering prototype and **not** a certified safety device. Do not rely on it as the sole safety mechanism.

## Contributing / Contact
If you’re a rider safety org, delivery platform, or researcher and want to collaborate, open an issue or reach out.
