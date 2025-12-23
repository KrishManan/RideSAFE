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
  Subscription,
} from "react-native-ble-plx";
import RNImmediatePhoneCall from "react-native-immediate-phone-call";
import { SendDirectSms } from "react-native-send-direct-sms";

// Polyfill Buffer for React Native
(global as any).Buffer = (global as any).Buffer || Buffer;

// ==== BLE constants (must match your ESP32) ====
const SVC_UUID = "12345678-1234-1234-1234-1234567890ab";
const STATE_TX_UUID = "12345678-1234-1234-1234-1234567890ad";
const CRASH_TX_UUID = "12345678-1234-1234-1234-1234567890ae";
const BATT_TX_UUID= "12345678-1234-1234-1234-1234567890af";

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
  lastDeviceId: "ridesafe_last_device_id_v1",          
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
  isBatteryCharging: boolean;           // charge state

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
  const [batteryPercent, setBatteryPercent] = useState<number | null>(null);
  const [isBatteryCharging, setIsBatteryCharging] = useState(false);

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
  // Keep track of last paired device ID for auto-reconnect
  const lastDeviceIdRef = useRef<string | null>(null);

  // Auto-reconnect + disconnect handling
  const autoReconnectInProgressRef = useRef(false);
  const disconnectSubRef = useRef<Subscription | null>(null);
  const manualDisconnectRef = useRef(false);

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

  // Parse "VBAT=4.26 V, SOC=100 p, PG=USB, CHG=CHARGE_DONE" and update state
  const parseBatteryStatus = useCallback(
    (payload: string) => {
      const text = payload.trim();
      if (!text) return;

      appendLog(`🔋 Battery update raw: "${text}"`);

      // SOC: accept "SOC=98", "SOC=98p", "SOC=98 %"
      const socMatch = text.match(/SOC\s*=\s*(\d{1,3})\b/i);
      if (socMatch) {
        const pct = parseInt(socMatch[1], 10);
        if (!Number.isNaN(pct)) setBatteryPercent(pct);
      } else {
        appendLog("⚠️ Could not parse SOC from battery string");
      }

      // CHG: accept "CHG=CHARGING", "CHG=CHARGE_DONE", etc (if present)
      const chgMatch = text.match(/CHG\s*=\s*([A-Z_]+)\b/i);
      if (chgMatch) {
        const state = chgMatch[1].toUpperCase();
        setIsBatteryCharging(state === "CHARGING" || state === "CHARGE_DONE");
      } else {
        // If the message is truncated at ~20 bytes, CHG won't exist—this log is useful.
        appendLog("⚠️ Could not parse CHG from battery string (maybe truncated / MTU)");
      }
    },
    [appendLog]
  );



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

  const autoReconnectToLastDevice = useCallback(
    async (deviceId: string) => {
      if (!deviceId) return;
      if (autoReconnectInProgressRef.current) {
        appendLog("🔁 Auto-reconnect already in progress; skipping duplicate.");
        return;
      }

      autoReconnectInProgressRef.current = true;
      appendLog(`🔁 Auto-reconnect: scanning for last device ${deviceId}...`);

      const ok = await requestAndroidPermissions();
      if (!ok) {
        autoReconnectInProgressRef.current = false;
        return;
      }

      setIsScanning(true);

      manager.startDeviceScan([SVC_UUID], null, (error, device) => {
        if (error) {
          appendLog(`❌ Auto-reconnect scan error: ${error.message}`);
          manager.stopDeviceScan();
          setIsScanning(false);
          autoReconnectInProgressRef.current = false;
          return;
        }
        if (!device) return;

        if (device.id === deviceId) {
          appendLog(
            `✅ Found last paired device (${getDeviceName(device)}); connecting...`
          );
          manager.stopDeviceScan();
          setIsScanning(false);
          autoReconnectInProgressRef.current = false;

          void connectTo(device);
        }
      });
    },
    [appendLog, requestAndroidPermissions] // connectTo is declared below but okay as dependency
  );

  // Load last paired device ID from storage and try auto-reconnect once BLE is on
  useEffect(() => {
    let bleStateSub: Subscription | null = null;

    const init = async () => {
      try {
        const savedId = await AsyncStorage.getItem(STORAGE_KEYS.lastDeviceId);
        if (!savedId) return;

        lastDeviceIdRef.current = savedId;
        appendLog(`🔁 Last paired device ID loaded: ${savedId}`);

        const state = await manager.state();
        if (state === "PoweredOn") {
          void autoReconnectToLastDevice(savedId);
        } else {
          bleStateSub = manager.onStateChange((s) => {
            if (s === "PoweredOn" && lastDeviceIdRef.current) {
              appendLog("📶 BLE powered on; attempting auto-reconnect...");
              void autoReconnectToLastDevice(lastDeviceIdRef.current);
              if (bleStateSub) bleStateSub.remove();
            }
          }, true);
        }
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to load last device ID from storage: ${
            e?.message ?? String(e)
          }`
        );
      }
    };

    void init();

    return () => {
      if (bleStateSub) bleStateSub.remove();
    };
  }, [appendLog, autoReconnectToLastDevice]);

  // ==== Connect / disconnect ====
  const connectTo = useCallback(
    async (device: Device) => {
      try {
        stopScan();
        setLatestStateValue(null);
        setIsCrashDevice(false);
        setBatteryPercent(null);
        setIsBatteryCharging(false);

        appendLog(`🔗 Connecting to ${getDeviceName(device)}...`);

        const connected = await manager.connectToDevice(device.id, {
          autoConnect: true,
          requestMTU: 185, // <= matches your ESP32 NimBLEDevice::setMTU(185)
        });

        const discovered =
          await connected.discoverAllServicesAndCharacteristics();
        setConnectedDevice(discovered);
        connectedDeviceRef.current = discovered;

        // Save as "last paired device" for auto-reconnect
        try {
          await AsyncStorage.setItem(STORAGE_KEYS.lastDeviceId, discovered.id);
          lastDeviceIdRef.current = discovered.id;
          appendLog(`💾 Saved last paired device ID: ${discovered.id}`);
        } catch (e: any) {
          appendLog(
            `⚠️ Failed to save last device ID: ${e?.message ?? String(e)}`
          );
        }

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
        const battChar = chars.find(
          (c) => normalizeUuid(c.uuid) === normalizeUuid(BATT_TX_UUID)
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
        if (!battChar) {
          appendLog(
            "⚠️ BATT_TX_UUID characteristic not found on crash-detection service"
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

        // Subscribe to CRASH notifications (unchanged logic)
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

                if (crashTimeoutRef.current) {
                  clearTimeout(crashTimeoutRef.current);
                }

                const triggerEmergencyActions = () => {
                  if (!crashAlertVisibleRef.current) return;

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

        // Subscribe to BATT notifications
        if (battChar?.isNotifiable) {
          appendLog(
            `📡 Subscribing to BATT notifications: ${svc.uuid} / ${battChar.uuid}`
          );
          discovered.monitorCharacteristicForService(
            svc.uuid,
            battChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ BATT monitor error: ${error.message}`);
                return;
              }
              if (!characteristic?.value) return;

              const decoded = decodeValue(characteristic);
              parseBatteryStatus(decoded);
            }
          );
        }

        // Also try an immediate read of BATT so Home screen isn't stuck at "--" initially
        if (battChar) {
          appendLog(
            `📡 Subscribing to BATT notifications: ${svc.uuid} / ${battChar.uuid}`
          );
          discovered.monitorCharacteristicForService(
            svc.uuid,
            battChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ BATT monitor error: ${error.message}`);
                return;
              }
              if (!characteristic?.value) return;

              const decoded = decodeValue(characteristic);
              parseBatteryStatus(decoded);
            }
          );
        }


        // Handle unexpected disconnects → auto-reconnect
        if (disconnectSubRef.current) {
          disconnectSubRef.current.remove();
        }
        disconnectSubRef.current = manager.onDeviceDisconnected(
          discovered.id,
          (error, dev) => {
            if (error) {
              appendLog(
                `⚠️ onDeviceDisconnected error: ${error.message}`
              );
            } else {
              appendLog(
                `🔌 Device ${dev?.id ?? discovered.id} disconnected`
              );
            }

            setConnectedDevice(null);
            connectedDeviceRef.current = null;
            setIsCrashDevice(false);
            setLatestStateValue(null);
            setBatteryPercent(null);
            setIsBatteryCharging(false);

            if (!manualDisconnectRef.current &&
                lastDeviceIdRef.current === discovered.id) {
              appendLog(
                "🔁 Unexpected disconnect; attempting auto-reconnect..."
              );
              void autoReconnectToLastDevice(discovered.id);
            }

            manualDisconnectRef.current = false; // reset
          }
        );
      } catch (e: any) {
        appendLog(`❌ Connection error: ${e?.message ?? String(e)}`);
      }
    },
    [
      appendLog,
      dialCall,
      sendSms,
      stopScan,
      parseBatteryStatus,
      autoReconnectToLastDevice,
    ]
  );

  const disconnect = useCallback(async () => {
    const current = connectedDeviceRef.current;

    if (!current) {
      appendLog(
        "ℹ️ Disconnect requested, but no device is currently connected (ref is null)."
      );
      return;
    }

    manualDisconnectRef.current = true;

    try {
      appendLog(`🔌 Disconnect requested for ${current.id}...`);

      if (disconnectSubRef.current) {
        disconnectSubRef.current.remove();
        disconnectSubRef.current = null;
      }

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
      appendLog(
        `❌ Disconnect error from BleManager (ignored): ${
          e?.message ?? String(e)
        }`
      );
    } finally {
      setConnectedDevice(null);
      connectedDeviceRef.current = null;
      setIsCrashDevice(false);
      setLatestStateValue(null);
      setBatteryPercent(null);
      setIsBatteryCharging(false);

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
    isBatteryCharging,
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
