// providers/CrashProvider.tsx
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
  AppState,
  Linking,
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  Text,
  View,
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

import notifee, {
  AndroidCategory,
  AndroidImportance,
  EventType,
} from "@notifee/react-native";

import {
  setCrashActionHandler,
  crashActionFromNotification,
} from "./crashActionBridge";

// Polyfill Buffer for React Native
(global as any).Buffer = (global as any).Buffer || Buffer;

// ==== BLE constants (must match your ESP32) ====
const SVC_UUID = "12345678-1234-1234-1234-1234567890ab";
const STATE_TX_UUID = "12345678-1234-1234-1234-1234567890ad";
const CRASH_TX_UUID = "12345678-1234-1234-1234-1234567890ae";
const BATT_TX_UUID = "12345678-1234-1234-1234-1234567890af";

const NOTIF_CHANNEL_ID = "crash-alerts";
const NOTIF_ID = "crash-alert";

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
  isScanning: boolean;
  devices: DeviceMap;
  connectedDevice: Device | null;
  isCrashDevice: boolean;
  latestStateValue: string | null;
  batteryPercent: number | null;
  isBatteryCharging: boolean;

  emergencyNumber: string;
  emergencyMessage: string;
  setEmergencyNumber: (val: string) => void;
  setEmergencyMessage: (val: string) => void;

  logLines: string[];

  startScan: () => Promise<void>;
  stopScan: () => void;
  connectTo: (device: Device) => Promise<void>;
  disconnect: () => Promise<void>;
}

const CrashContext = createContext<CrashContextValue | undefined>(undefined);

export const useCrash = (): CrashContextValue => {
  const ctx = useContext(CrashContext);
  if (!ctx) throw new Error("useCrash must be used within a CrashProvider");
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

// ---------- Notifee helpers ----------

// We keep a resolver so we can gracefully end the foreground service task.
let fgServiceResolve: (() => void) | null = null;

// Register a foreground service task once (module scope).
// NOTE: This is required for foreground-service notifications. :contentReference[oaicite:2]{index=2}
notifee.registerForegroundService((_notification) => {
  return new Promise<void>((resolve) => {
    fgServiceResolve = resolve;
  });
});

async function ensureCrashChannel() {
  await notifee.createChannel({
    id: NOTIF_CHANNEL_ID,
    name: "Crash Alerts",
    importance: AndroidImportance.HIGH,
  });
}

async function showCrashNotification() {
  await ensureCrashChannel();

  await notifee.displayNotification({
    id: NOTIF_ID,
    title: "RideSAFE Crash Detected",
    body: "Are you OK? Tap an option within 10 seconds.",
    android: {
      channelId: NOTIF_CHANNEL_ID,
      category: AndroidCategory.CALL,
      importance: AndroidImportance.HIGH,
      ongoing: true,
      autoCancel: false,

      // ✅ Critical change: run as foreground service so the app can keep executing briefly
      // even when backgrounded (helps your 10s timer actually fire).
      asForegroundService: true,

      // Tap body opens app
      pressAction: { id: "default", launchActivity: "default" },

      // Action buttons
      actions: [
        { title: "✅ YES (I’m OK)", pressAction: { id: "OK" } },
        { title: "🚑 NO (Get Help)", pressAction: { id: "HELP" } },
      ],
    },
  });
}

async function stopCrashForegroundService() {
  try {
    // Resolve the registered foreground service promise first (clean shutdown)
    if (fgServiceResolve) {
      fgServiceResolve();
      fgServiceResolve = null;
    }
  } catch {
    // ignore
  }

  try {
    await notifee.stopForegroundService();
  } catch {
    // ignore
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

  // Always-current refs
  const emergencyNumberRef = useRef("");
  const emergencyMessageRef = useRef("");
  const crashAlertVisibleRef = useRef(false);
  const crashTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connectedDeviceRef = useRef<Device | null>(null);
  const lastDeviceIdRef = useRef<string | null>(null);

  // Auto-reconnect + disconnect handling
  const autoReconnectInProgressRef = useRef(false);
  const disconnectSubRef = useRef<Subscription | null>(null);
  const manualDisconnectRef = useRef(false);

  // Crash UI state
  const [crashPromptVisible, setCrashPromptVisible] = useState(false);
  const appStateRef = useRef(AppState.currentState);

  const appendLog = useCallback((line: string) => {
    setLogLines((prev) => [line, ...prev].slice(0, 300));
  }, []);

  useEffect(() => {
    emergencyNumberRef.current = emergencyNumber;
  }, [emergencyNumber]);

  useEffect(() => {
    emergencyMessageRef.current = emergencyMessage;
  }, [emergencyMessage]);

  // Init / cleanup BleManager
  useEffect(() => {
    manager.setLogLevel(LogLevel.Verbose);

    const sub = AppState.addEventListener("change", (next) => {
      appStateRef.current = next;
    });

    return () => {
      sub.remove();
      manager.destroy();
      if (crashTimeoutRef.current) clearTimeout(crashTimeoutRef.current);
    };
  }, []);

  // Load emergency contact info from AsyncStorage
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
          `⚠️ Failed to load stored emergency settings: ${e?.message ?? String(e)}`
        );
      }
    };

    void loadEmergencySettings();
  }, [appendLog]);

  // Parse "VBAT=4.26 V, SOC=100 p, PG=USB, CHG=CHARGE_DONE"
  const parseBatteryStatus = useCallback(
    (payload: string) => {
      const text = payload.trim();
      if (!text) return;

      appendLog(`🔋 Battery update raw: "${text}"`);

      const socMatch = text.match(/SOC\s*=\s*(\d{1,3})\b/i);
      if (socMatch) {
        const pct = parseInt(socMatch[1], 10);
        if (!Number.isNaN(pct)) setBatteryPercent(pct);
      } else {
        appendLog("⚠️ Could not parse SOC from battery string");
      }

      const chgMatch = text.match(/CHG\s*=\s*([A-Z_]+)\b/i);
      if (chgMatch) {
        const state = chgMatch[1].toUpperCase();
        setIsBatteryCharging(state === "CHARGING" || state === "CHARGE_DONE");
      } else {
        appendLog("⚠️ Could not parse CHG from battery string");
      }
    },
    [appendLog]
  );

  // Persist emergencyNumber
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
    void saveNumber();
  }, [emergencyNumber, appendLog]);

  // Persist emergencyMessage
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
    void saveMessage();
  }, [emergencyMessage, appendLog]);

  const dialCall = useCallback(
    async (rawNumber: string) => {
      const cleaned = rawNumber.replace(/[^\d+]/g, "");
      if (!cleaned) {
        appendLog("⚠️ No valid emergency number set; cannot place call.");
        return;
      }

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
          appendLog(`❌ Error starting direct call: ${e?.message ?? String(e)}`);
        }
      } else {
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

  const sendSms = useCallback(
    async (rawNumber: string, body: string) => {
      const cleaned = rawNumber.replace(/[^\d+]/g, "");
      const trimmedBody = body.trim();

      if (!cleaned || !trimmedBody) {
        appendLog("⚠️ Missing number or message; cannot send SMS.");
        return;
      }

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

          SendDirectSms(cleaned, trimmedBody).catch((err) => {
            appendLog(
              `❌ Error sending direct SMS: ${err?.message ?? String(err)}`
            );
          });

          appendLog(`✉️ Direct SMS sent to ${cleaned}`);
        } catch (e: any) {
          appendLog(`❌ Error sending direct SMS: ${e?.message ?? String(e)}`);
        }
      } else {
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

  const clearCrashTimeout = useCallback(() => {
    if (crashTimeoutRef.current) {
      clearTimeout(crashTimeoutRef.current);
      crashTimeoutRef.current = null;
    }
  }, []);

  const cancelCrashNotification = useCallback(async () => {
    try {
      await notifee.cancelNotification(NOTIF_ID);
    } catch {
      // ignore
    }
    await stopCrashForegroundService();
  }, []);

  // ✅ HOISTED: available to modal, notification actions, and timeout
  const triggerEmergencyActions = useCallback(() => {
    if (!crashAlertVisibleRef.current) {
      appendLog(
        "ℹ️ triggerEmergencyActions called but crash flow is not active; ignoring."
      );
      return;
    }

    appendLog("🚨 Triggering emergency actions now.");

    crashAlertVisibleRef.current = false;
    clearCrashTimeout();
    setCrashPromptVisible(false);
    void cancelCrashNotification();

    const numberToUse = emergencyNumberRef.current.trim();
    const msgToUse = emergencyMessageRef.current.trim();

    appendLog(
      `ℹ️ Emergency number at trigger: "${numberToUse}" (msg len=${msgToUse.length})`
    );

    if (numberToUse) {
      appendLog("📞 Initiating emergency dialer...");
      void dialCall(numberToUse);
    } else {
      appendLog("⚠️ Crash detected but no emergency number set; cannot call.");
    }

    if (numberToUse && msgToUse) {
      void sendSms(numberToUse, msgToUse);
    }
  }, [
    appendLog,
    cancelCrashNotification,
    clearCrashTimeout,
    dialCall,
    sendSms,
  ]);

  const userSaidOk = useCallback(() => {
    appendLog("✅ User reported OK (modal/notification)");
    crashAlertVisibleRef.current = false;
    clearCrashTimeout();
    setCrashPromptVisible(false);
    void cancelCrashNotification();
  }, [appendLog, cancelCrashNotification, clearCrashTimeout]);

  const userSaidNotOk = useCallback(() => {
    appendLog("🚑 User reported NOT OK (modal/notification)");
    setCrashPromptVisible(false);
    triggerEmergencyActions();
  }, [appendLog, triggerEmergencyActions]);

  const beginCrashFlow = useCallback(() => {
    if (crashAlertVisibleRef.current) return;

    crashAlertVisibleRef.current = true;

    // ✅ If backgrounded, start the foreground-service notification FIRST
    // to reduce the chance Android pauses JS timers.
    if (appStateRef.current !== "active") {
      void showCrashNotification();
    }

    clearCrashTimeout();
    crashTimeoutRef.current = setTimeout(() => {
      appendLog("⏰ Crash prompt timed out; triggering emergency actions.");
      triggerEmergencyActions();
    }, 10_000);

    if (appStateRef.current === "active") {
      setCrashPromptVisible(true);
    }
  }, [appendLog, clearCrashTimeout, triggerEmergencyActions]);

  // Foreground Notifee action presses -> bridge (your crashActionBridge handles routing)
  useEffect(() => {
    const unsub = notifee.onForegroundEvent(({ type, detail }) => {
      if (type === EventType.ACTION_PRESS) {
        crashActionFromNotification(detail.pressAction?.id);
      }
    });
    return () => unsub();
  }, []);

  // Bridge notification action IDs into this provider
  useEffect(() => {
    setCrashActionHandler((id) => {
      if (!crashAlertVisibleRef.current) return;

      if (id === "OK") userSaidOk();
      if (id === "HELP") userSaidNotOk();
    });

    return () => setCrashActionHandler(null);
  }, [userSaidOk, userSaidNotOk]);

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

    if (!allGranted) appendLog("❌ Bluetooth permissions not granted");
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
    [appendLog, requestAndroidPermissions] // connectTo is below; React handles closure at call-time
  );

  // Load last paired device ID and try auto-reconnect once BLE is on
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
              bleStateSub?.remove();
            }
          }, true);
        }
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to load last device ID from storage: ${e?.message ?? String(e)}`
        );
      }
    };

    void init();

    return () => {
      bleStateSub?.remove();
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
          requestMTU: 185,
        });

        const discovered =
          await connected.discoverAllServicesAndCharacteristics();
        setConnectedDevice(discovered);
        connectedDeviceRef.current = discovered;

        // Save last device ID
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

        // STATE notifications
        if (stateChar?.isNotifiable) {
          appendLog(`📡 Subscribing to STATE: ${svc.uuid} / ${stateChar.uuid}`);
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

        // CRASH notifications
        if (crashChar?.isNotifiable) {
          appendLog(`📡 Subscribing to CRASH: ${svc.uuid} / ${crashChar.uuid}`);
          discovered.monitorCharacteristicForService(
            svc.uuid,
            crashChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ CRASH monitor error: ${error.message}`);
                return;
              }
              if (!characteristic?.value) return;

              const decoded = decodeValue(characteristic);
              appendLog(`💥 Crash data received (len=${decoded.length})`);

              beginCrashFlow();
            }
          );
        }

        // BATT notifications
        if (battChar?.isNotifiable) {
          appendLog(`📡 Subscribing to BATT: ${svc.uuid} / ${battChar.uuid}`);
          discovered.monitorCharacteristicForService(
            svc.uuid,
            battChar.uuid,
            (error, characteristic) => {
              if (error) {
                appendLog(`⚠️ BATT monitor error: ${error.message}`);
                return;
              }
              if (!characteristic?.value) return;
              parseBatteryStatus(decodeValue(characteristic));
            }
          );
        }

        // Initial BATT read (one-time)
        if (battChar) {
          try {
            const initial = await discovered.readCharacteristicForService(
              svc.uuid,
              battChar.uuid
            );
            const decoded = decodeValue(initial);
            if (decoded) parseBatteryStatus(decoded);
          } catch (e: any) {
            appendLog(
              `⚠️ Failed initial battery read: ${e?.message ?? String(e)}`
            );
          }
        }

        // Disconnect handling
        disconnectSubRef.current?.remove();
        disconnectSubRef.current = manager.onDeviceDisconnected(
          discovered.id,
          (error, dev) => {
            if (error)
              appendLog(`⚠️ onDeviceDisconnected error: ${error.message}`);
            else
              appendLog(`🔌 Device ${dev?.id ?? discovered.id} disconnected`);

            setConnectedDevice(null);
            connectedDeviceRef.current = null;
            setIsCrashDevice(false);
            setLatestStateValue(null);
            setBatteryPercent(null);
            setIsBatteryCharging(false);

            if (
              !manualDisconnectRef.current &&
              lastDeviceIdRef.current === discovered.id
            ) {
              appendLog("🔁 Unexpected disconnect; attempting auto-reconnect...");
              void autoReconnectToLastDevice(discovered.id);
            }

            manualDisconnectRef.current = false;
          }
        );
      } catch (e: any) {
        appendLog(`❌ Connection error: ${e?.message ?? String(e)}`);
      }
    },
    [
      appendLog,
      beginCrashFlow,
      autoReconnectToLastDevice,
      parseBatteryStatus,
      stopScan,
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

      disconnectSubRef.current?.remove();
      disconnectSubRef.current = null;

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
        `❌ Disconnect error from BleManager (ignored): ${e?.message ?? String(e)}`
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
    <CrashContext.Provider value={value}>
      {children}

      {/* Big in-app modal (foreground only) */}
      <Modal visible={crashPromptVisible} transparent animationType="fade">
        <View className="flex-1 items-center justify-center rounded-2xl bg-black/70 px-6 pt-12">
          <View className="w-full rounded-3xl bg-dark-200 border border-dark-100 p-6">
            <Text className="text-white text-2xl font-extrabold text-center">
              CRASH DETECTED
            </Text>

            <Text className="text-light-200 text-base text-center mt-3">
              Are you OK? If you don’t respond, RideSAFE will contact your
              emergency number.
            </Text>

            <View className="flex-row gap-3 mt-6">
              <Pressable
                className="flex-1 rounded-2xl py-4 items-center justify-center bg-emerald-500"
                onPress={userSaidOk}
              >
                <Text className="text-white text-lg font-extrabold">
                  YES — I’M OK
                </Text>
              </Pressable>

              <Pressable
                className="flex-1 rounded-2xl py-4 items-center justify-center bg-red-600"
                onPress={userSaidNotOk}
              >
                <Text className="text-white text-lg font-extrabold">
                  NO — GET HELP
                </Text>
              </Pressable>
            </View>

            <Pressable
              className="mt-4 py-3 items-center justify-center"
              onPress={userSaidOk}
            >
              <Text className="text-light-300 underline">Dismiss (I’m OK)</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </CrashContext.Provider>
  );
};
