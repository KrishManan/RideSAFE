// app/providers/CrashProvider.tsx
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Buffer } from "buffer";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Linking,
  PermissionsAndroid,
  Platform,
} from "react-native";
import {
  BleManager,
  Characteristic,
  Device,
  LogLevel,
} from "react-native-ble-plx";
import RNImmediatePhoneCall from "react-native-immediate-phone-call";
import { SendDirectSms } from "react-native-send-direct-sms";

// Polyfill Buffer for React Native
(global as any).Buffer = (global as any).Buffer || Buffer;

// ==== BLE constants (must match your ESP32) ====
const SVC_UUID = "12345678-1234-1234-1234-1234567890ab";
const STATE_TX_UUID = "12345678-1234-1234-1234-1234567890ad";
const CRASH_TX_UUID = "12345678-1234-1234-1234-1234567890ae";

type DeviceMap = Record<string, Device>;

const normalizeUuid = (uuid: string | null | undefined) =>
  (uuid || "").toLowerCase();

const getDeviceName = (device: Device) =>
  device.name || (device as any).localName || "Unnamed device";

// Single global BleManager instance
const manager = new BleManager();

const STORAGE_KEYS = {
  emergencyNumber: "ridesafe_emergency_number_v1",
  emergencyMessage: "ridesafe_emergency_message_v1",
};

// ====== Context types ======
export interface CrashContextValue {
  // BLE & device state
  isScanning: boolean;
  devices: DeviceMap;
  connectedDevice: Device | null;
  isCrashDevice: boolean;
  latestStateValue: string | null; // latest STATE_TX text
  batteryPercent: number | null;   // placeholder (currently always 100)

  // Emergency contacts
  emergencyNumber: string;
  emergencyMessage: string;
  setEmergencyNumber: (val: string) => void;
  setEmergencyMessage: (val: string) => void;

  // Debug
  logLines: string[];

  // Actions
  startScan: () => Promise<void>;
  stopScan: () => void;
  connectTo: (device: Device) => Promise<void>;
  disconnect: () => Promise<void>;
}

const CrashContext = createContext<CrashContextValue | undefined>(undefined);

export const useCrash = (): CrashContextValue => {
  const ctx = useContext(CrashContext);
  if (!ctx) {
    throw new Error("useCrash must be used within a CrashProvider");
  }
  return ctx;
};

// ====== Helper to decode BLE value (base64 -> utf-8) ======
function decodeValue(characteristic: Characteristic): string {
  try {
    const { value } = characteristic;
    if (!value) return "";
    const buff = Buffer.from(value, "base64");
    return buff.toString("utf-8");
  } catch {
    return "[decode error]";
  }
}

// ====== Provider ======
export const CrashProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [devices, setDevices] = useState<DeviceMap>({});
  const [connectedDevice, setConnectedDevice] = useState<Device | null>(null);
  const [isCrashDevice, setIsCrashDevice] = useState(false);
  const [latestStateValue, setLatestStateValue] = useState<string | null>(null);
  const [batteryPercent, setBatteryPercent] = useState<number | null>(100); // stub for now

  const [logLines, setLogLines] = useState<string[]>([]);

  const [emergencyNumber, setEmergencyNumber] = useState("");
  const [emergencyMessage, setEmergencyMessage] = useState(
    "Hi, this is an automated message from RideSAFE. A crash was detected; please check on me."
  );

  // Always-current refs for emergency data & crash alert throttle
  const emergencyNumberRef = useRef("");
  const emergencyMessageRef = useRef("");
  const crashAlertVisibleRef = useRef(false);
  const crashTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // IMPORTANT: this ref MUST be inside the component (hooks only inside components)
  const connectedDeviceRef = useRef<Device | null>(null);

  useEffect(() => {
    emergencyNumberRef.current = emergencyNumber;
  }, [emergencyNumber]);

  useEffect(() => {
    emergencyMessageRef.current = emergencyMessage;
  }, [emergencyMessage]);

  // Init / cleanup BleManager
  useEffect(() => {
    manager.setLogLevel(LogLevel.Verbose);
    return () => {
      manager.destroy();
      if (crashTimeoutRef.current) {
        clearTimeout(crashTimeoutRef.current);
      }
    };
  }, []);

  const appendLog = useCallback((line: string) => {
    setLogLines((prev) => [line, ...prev].slice(0, 300));
  }, []);

  // ==== Load emergency contact info from AsyncStorage on startup ====
  useEffect(() => {
    const loadEmergencySettings = async () => {
      try {
        const [savedNumber, savedMessage] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEYS.emergencyNumber),
          AsyncStorage.getItem(STORAGE_KEYS.emergencyMessage),
        ]);

        if (savedNumber) {
          setEmergencyNumber(savedNumber);
          emergencyNumberRef.current = savedNumber;
        }

        if (savedMessage) {
          setEmergencyMessage(savedMessage);
          emergencyMessageRef.current = savedMessage;
        }

        if (savedNumber || savedMessage) {
          appendLog("🔁 Loaded emergency contact settings from storage.");
        }
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to load stored emergency settings: ${
            e?.message ?? String(e)
          }`
        );
      }
    };

    loadEmergencySettings();
  }, [appendLog]);

  // ==== Persist emergencyNumber when it changes ====
  useEffect(() => {
    const saveNumber = async () => {
      try {
        await AsyncStorage.setItem(
          STORAGE_KEYS.emergencyNumber,
          emergencyNumber
        );
        appendLog("💾 Saved emergency number.");
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to save emergency number: ${e?.message ?? String(e)}`
        );
      }
    };
    // Avoid writing empty string if you don't want that; up to you.
    saveNumber();
  }, [emergencyNumber, appendLog]);

  // ==== Persist emergencyMessage when it changes ====
  useEffect(() => {
    const saveMessage = async () => {
      try {
        await AsyncStorage.setItem(
          STORAGE_KEYS.emergencyMessage,
          emergencyMessage
        );
        appendLog("💾 Saved emergency message.");
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to save emergency message: ${e?.message ?? String(e)}`
        );
      }
    };
    saveMessage();
  }, [emergencyMessage, appendLog]);

  // ==== Dialer helper (dev mode: open dialer, not direct call) ====
  // ==== Direct call helper (production mode) ====
const dialCall = useCallback(
  async (rawNumber: string) => {
    const cleaned = rawNumber.replace(/[^\d+]/g, ""); // keep digits and +
    if (!cleaned) {
      appendLog("⚠️ No valid emergency number set; cannot place call.");
      return;
    }

    // Android: use direct call with CALL_PHONE permission
    if (Platform.OS === "android") {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.CALL_PHONE,
          {
            title: "Phone Call Permission",
            message:
              "RideSAFE needs permission to place emergency phone calls on your behalf.",
            buttonPositive: "OK",
          }
        );

        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          appendLog("🚫 CALL_PHONE permission denied by user");
          return;
        }

        RNImmediatePhoneCall.immediatePhoneCall(cleaned);
        appendLog(`📞 Direct call started to ${cleaned}`);
      } catch (e: any) {
        appendLog(
          `❌ Error starting direct call: ${e?.message ?? String(e)}`
        );
      }
    } else {
      // iOS (and others): fall back to opening the dialer
      const url = `tel:${cleaned}`;
      try {
        const can = await Linking.canOpenURL(url);
        if (!can) {
          appendLog("❌ Cannot open phone dialer on this device.");
          return;
        }
        await Linking.openURL(url);
        appendLog(`📞 Dialer opened for ${cleaned}`);
      } catch (e: any) {
        appendLog(`❌ Error opening dialer: ${e?.message ?? String(e)}`);
      }
    }
  },
  [appendLog]
);


  // Optional SMS helper (opens SMS app with prefilled body)
  // ==== Direct SMS helper (production mode) ====
const sendSms = useCallback(
  async (rawNumber: string, body: string) => {
    const cleaned = rawNumber.replace(/[^\d+]/g, "");
    const trimmedBody = body.trim();

    if (!cleaned || !trimmedBody) {
      appendLog("⚠️ Missing number or message; cannot send SMS.");
      return;
    }

    // Android: use direct SMS with SEND_SMS permission
    if (Platform.OS === "android") {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.SEND_SMS,
          {
            title: "SMS Permission",
            message:
              "RideSAFE needs permission to send emergency SMS messages on your behalf.",
            buttonPositive: "OK",
          }
        );

        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          appendLog("🚫 SEND_SMS permission denied by user");
          return;
        }

        // react-native-send-direct-sms
        SendDirectSms(cleaned, trimmedBody)
          .then((res) => {
            appendLog(`✉️ Direct SMS sent to ${cleaned}: ${String(res)}`);
          })
          .catch((err) => {
            appendLog(
              `❌ Error sending direct SMS: ${err?.message ?? String(err)}`
            );
          });

        appendLog(`✉️ Direct SMS sent to ${cleaned}`);
      } catch (e: any) {
        appendLog(
          `❌ Error sending direct SMS: ${e?.message ?? String(e)}`
        );
      }
    } else {
      // iOS (and others): fall back to opening the SMS composer
      const url = `sms:${cleaned}?body=${encodeURIComponent(trimmedBody)}`;
      try {
        const can = await Linking.canOpenURL(url);
        if (!can) {
          appendLog("❌ Cannot open SMS app on this device.");
          return;
        }
        await Linking.openURL(url);
        appendLog(`✉️ SMS composer opened for ${cleaned}`);
      } catch (e: any) {
        appendLog(`❌ Error opening SMS app: ${e?.message ?? String(e)}`);
      }
    }
  },
  [appendLog]
);
  // ==== Permissions for BLE (Android) ====
  const requestAndroidPermissions = useCallback(async () => {
    if (Platform.OS !== "android") return true;

    const result = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    ]);

    const allGranted =
      result["android.permission.BLUETOOTH_SCAN"] ===
        PermissionsAndroid.RESULTS.GRANTED &&
      result["android.permission.BLUETOOTH_CONNECT"] ===
        PermissionsAndroid.RESULTS.GRANTED;

    if (!allGranted) {
      appendLog("❌ Bluetooth permissions not granted");
    }
    return allGranted;
  }, [appendLog]);

  // ==== Scan / stop scan ====
  const startScan = useCallback(async () => {
    const ok = await requestAndroidPermissions();
    if (!ok) return;

    setDevices({});
    setIsScanning(true);
    appendLog("🔍 Starting scan...");

    manager.startDeviceScan(null, null, (error, device) => {
      if (error) {
        appendLog(`Scan error: ${error.message}`);
        setIsScanning(false);
        return;
      }
      if (!device) return;

      const raw = device as any;
      const displayName = getDeviceName(device);

      console.log("Found device:", {
        id: device.id,
        name: device.name,
        localName: raw.localName,
        manufacturerData: raw.manufacturerData,
        serviceUUIDs: raw.serviceUUIDs,
        isConnectable: raw.isConnectable,
        displayName,
      });

      setDevices((prev) => {
        if (prev[device.id]) return prev;
        return { ...prev, [device.id]: device };
      });
    });
  }, [appendLog, requestAndroidPermissions]);

  const stopScan = useCallback(() => {
    manager.stopDeviceScan();
    if (isScanning) appendLog("🛑 Stopped scan");
    setIsScanning(false);
  }, [appendLog, isScanning]);

  // ==== Connect / disconnect ====
  const connectTo = useCallback(
    async (device: Device) => {
      try {
        stopScan();
        setLatestStateValue(null);
        setIsCrashDevice(false);
        setBatteryPercent(100); // placeholder

        appendLog(`🔗 Connecting to ${getDeviceName(device)}...`);

        const connected = await manager.connectToDevice(device.id, {
          autoConnect: true,
        });

        const discovered =
          await connected.discoverAllServicesAndCharacteristics();
        setConnectedDevice(discovered);
        connectedDeviceRef.current = discovered;
        appendLog(`✅ Connected to ${getDeviceName(discovered)}`);

        const services = await discovered.services();

        const svc = services.find(
          (s) => normalizeUuid(s.uuid) === normalizeUuid(SVC_UUID)
        );

        if (!svc) {
          appendLog(
            "ℹ️ Connected device does not expose crash-detection service; treating as generic BLE device."
          );
          setIsCrashDevice(false);
          return;
        }

        setIsCrashDevice(true);
        appendLog("✅ Crash-detection service found on this device");

        const chars = await discovered.characteristicsForService(svc.uuid);

        const stateChar = chars.find(
          (c) => normalizeUuid(c.uuid) === normalizeUuid(STATE_TX_UUID)
        );
        const crashChar = chars.find(
          (c) => normalizeUuid(c.uuid) === normalizeUuid(CRASH_TX_UUID)
        );

        if (!stateChar) {
          appendLog(
            "⚠️ STATE_TX_UUID characteristic not found on crash-detection service"
          );
        }
        if (!crashChar) {
          appendLog(
            "⚠️ CRASH_TX_UUID characteristic not found on crash-detection service"
          );
        }

        // Subscribe to STATE notifications
        if (stateChar?.isNotifiable) {
          appendLog(
            `📡 Subscribing to STATE notifications: ${svc.uuid} / ${stateChar.uuid}`
          );
          discovered.monitorCharacteristicForService(
            svc.uuid,
            stateChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ STATE monitor error: ${error.message}`);
                return;
              }
              if (!characteristic?.value) return;

              const decoded = decodeValue(characteristic);
              setLatestStateValue(decoded.trim());
            }
          );
        }

        // Subscribe to CRASH notifications
        if (crashChar?.isNotifiable) {
          appendLog(
            `📡 Subscribing to CRASH notifications: ${svc.uuid} / ${crashChar.uuid}`
          );
          discovered.monitorCharacteristicForService(
            svc.uuid,
            crashChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ CRASH monitor error: ${error.message}`);
                return;
              }

              if (characteristic?.value && !crashAlertVisibleRef.current) {
                crashAlertVisibleRef.current = true;

                const decoded = decodeValue(characteristic);
                appendLog(`💥 Crash data received (len=${decoded.length})`);

                // Clear any existing timer
                if (crashTimeoutRef.current) {
                  clearTimeout(crashTimeoutRef.current);
                }

                // Function that actually triggers call + SMS
                const triggerEmergencyActions = () => {
                  if (!crashAlertVisibleRef.current) return; // already handled

                  crashAlertVisibleRef.current = false;
                  if (crashTimeoutRef.current) {
                    clearTimeout(crashTimeoutRef.current);
                    crashTimeoutRef.current = null;
                  }

                  const numberToUse = emergencyNumberRef.current.trim();
                  const msgToUse = emergencyMessageRef.current.trim();

                  appendLog(
                    `ℹ️ Emergency number at trigger: "${numberToUse}" (msg len=${msgToUse.length})`
                  );

                  if (numberToUse) {
                    appendLog("📞 Initiating emergency dialer...");
                    dialCall(numberToUse);
                  } else {
                    appendLog(
                      "⚠️ Crash detected but no emergency number set; cannot call."
                    );
                  }

                  if (numberToUse && msgToUse) {
                    sendSms(numberToUse, msgToUse);
                  }
                };

                // 10-second timer: no response => emergency actions
                crashTimeoutRef.current = setTimeout(() => {
                  appendLog(
                    "⏰ Crash alert timed out (no response); triggering emergency actions."
                  );
                  triggerEmergencyActions();
                }, 10_000);

                Alert.alert(
                  "Crash Detected",
                  "Are You OK?",
                  [
                    {
                      text: "Yes",
                      onPress: () => {
                        appendLog("✅ User reported OK");
                        crashAlertVisibleRef.current = false;
                        if (crashTimeoutRef.current) {
                          clearTimeout(crashTimeoutRef.current);
                          crashTimeoutRef.current = null;
                        }
                      },
                    },
                    {
                      text: "No",
                      onPress: () => {
                        appendLog("🚑 User reported NOT OK");
                        triggerEmergencyActions();
                      },
                    },
                  ],
                  { cancelable: false }
                );
              }
            }
          );
        }
      } catch (e: any) {
        appendLog(`❌ Connection error: ${e?.message ?? String(e)}`);
      }
    },
    [appendLog, dialCall, sendSms, stopScan]
  );

  const disconnect = useCallback(async () => {
  const current = connectedDeviceRef.current;

  if (!current) {
    appendLog(
      "ℹ️ Disconnect requested, but no device is currently connected (ref is null)."
    );
    return;
  }

  try {
    appendLog(`🔌 Disconnect requested for ${current.id}...`);

    // Guard against native crashes: only call cancelDeviceConnection
    // if the library still thinks we're connected.
    const stillConnected = await manager.isDeviceConnected(current.id);

    if (!stillConnected) {
      appendLog(
        "ℹ️ Device already disconnected at native level; skipping cancelDeviceConnection."
      );
    } else {
      appendLog("🔌 Calling cancelDeviceConnection...");
      await manager.cancelDeviceConnection(current.id);
      appendLog("✅ cancelDeviceConnection resolved cleanly.");
    }
  } catch (e: any) {
    // We *only* log here; no rethrow, so JS won't crash
    appendLog(
      `❌ Disconnect error from BleManager (ignored): ${e?.message ?? String(e)}`
    );
  } finally {
    // Always reset JS state so UI stays consistent,
    // even if native throws or device was already gone.
    setConnectedDevice(null);
    connectedDeviceRef.current = null;
    setIsCrashDevice(false);
    setLatestStateValue(null);
    setBatteryPercent(null);

    appendLog("✅ Local state cleared after disconnect.");
  }
}, [appendLog]);


  const value: CrashContextValue = {
    isScanning,
    devices,
    connectedDevice,
    isCrashDevice,
    latestStateValue,
    batteryPercent,
    emergencyNumber,
    emergencyMessage,
    setEmergencyNumber,
    setEmergencyMessage,
    logLines,
    startScan,
    stopScan,
    connectTo,
    disconnect,
  };

  return (
    <CrashContext.Provider value={value}>{children}</CrashContext.Provider>
  );
};
