<!-- File: ./crash_detection_app/README.md -->

# Crash Detection App (React Native / Expo)

This is the RideSAFE companion mobile application. It connects to the helmet over BLE, receives crash alerts, shows a 10-second safety confirmation prompt, and escalates to an emergency contact (SMS + call) if the rider does not respond.

## Download APK
[RideSAFE App Apk](./RideSAFE.apk)

## Key Features
- BLE scanning/pairing + connection management
- Crash alert UX (foreground + notification flow)
- Emergency escalation:
  - SMS (direct send on Android, compose on iOS)
  - Phone call initiation
- Stores emergency contact/message and last known location locally

## Directory Overview
- **app/** — screens/routes (UI)
- **providers/** — BLE + crash flow logic (CrashProvider, etc.)
- **assets/** — icons/images
- **android/** — native Android project (if prebuilt/ejected or dev client)
- **apks/** — built APKs for testing/distribution
- **debugging_app/** — tools/side apps used during debugging
- **types/** — shared types
- **patches/** — local dependency patches (if used)

## Prerequisites
- Node.js + npm/yarn/pnpm
- Expo tooling

## Install & Run (Development)
From this folder:
```bash
npm install
npx expo start
````

Expo will show a QR code and options to run on Android/iOS/emulators. ([Expo Documentation][2])

## Android Notes (SMS / Phone Permissions)

The app requires Android permissions such as:

* `SEND_SMS` (for direct SMS sending)
* `CALL_PHONE` (for direct calling)
* Bluetooth permissions (scan/connect)
* Location permission (to include last known location)

> If SMS/call behaviors vary across devices, test on multiple OEMs (Samsung/Xiaomi/etc.). Some phones throttle background SMS or enforce extra security prompts.

## Build / Release

If you’re using EAS Build, set it up per Expo’s build docs and then build Android/iOS targets.

* Start with Expo’s “build setup” docs: ([Expo Documentation][2])

## Troubleshooting

* If BLE scanning shows devices but can’t connect: check Android Bluetooth permissions and location permission.
* If SMS splits oddly or doesn’t arrive: carriers + device firmware can impose limits; keep chunks conservative and avoid non-ASCII characters.
* If Android blocks “direct call”: some OEMs require user interaction; consider falling back to opening the dialer.

## Related Docs

* Helmet firmware: [../helmet_code/](../helmet_code/)
* PCB files: [../crash_detection_pcb/](../crash_detection_pcb/)