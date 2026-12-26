// providers/CrashProvider.tsx
import AsyncStorage from "@react-native-async-storage/async-storage";
import Geolocation from "@react-native-community/geolocation";
import Constants from "expo-constants";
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
  ScrollView,
  Text,
  View,
} from "react-native";
import { useUiLanguage } from "../lib/uiLanguage";
import {
  BleManager,
  Characteristic,
  Device,
  LogLevel,
  Subscription,
} from "react-native-ble-plx";
import RNImmediatePhoneCall from "react-native-immediate-phone-call";
import { SendDirectSms } from "react-native-send-direct-sms";
import notifee, { EventType } from "@notifee/react-native";

import {
  createCandidateEvent,
  decodeWindowDumpToSamples,
  decodeWindowHexToSamples,
  parseCandidateStreamMessage,
} from "../lib/pilotEventAdapter";
import { exportShiftAsJson } from "../lib/pilotExport";
import { createLocalId } from "../lib/pilotIds";
import {
  defaultPilotSettings,
  loadActiveShiftId,
  loadPilotSettings,
  loadShiftById as loadStoredShiftById,
  loadShiftIndex,
  saveActiveShiftId,
  savePilotSettings,
  saveShift,
} from "../lib/pilotStorage";
import { EventLabel, ShiftSession, ShiftSummary } from "../types/pilot";
import {
  setCrashActionHandler,
  crashActionFromNotification,
} from "./crashActionBridge";

import {
  startBackgroundCrashUX,
  stopCrashNotificationAndService,
  setCrashInactive,
} from "./crashNotifeeRuntime";

// Polyfill Buffer for React Native
(global as any).Buffer = (global as any).Buffer || Buffer;

// ==== BLE constants (must match your ESP32) ====
const SVC_UUID = "12345678-1234-1234-1234-1234567890ab";
const STATE_TX_UUID = "12345678-1234-1234-1234-1234567890ad";
const CRASH_TX_UUID = "12345678-1234-1234-1234-1234567890ae";
const BATT_TX_UUID = "12345678-1234-1234-1234-1234567890af";

type DeviceMap = Record<string, Device>;

const STORAGE_KEYS = {
  emergencyNumber: "ridesafe_emergency_number_v1",
  emergencyMessage: "ridesafe_emergency_message_v1",
  lastDeviceId: "ridesafe_last_device_id_v1",
  crashActive: "ridesafe_crash_active_v1",
  crashStartedAt: "ridesafe_crash_started_at_v1",
  pendingCall: "ridesafe_pending_call_v1",
  lastKnownLocation: "ridesafe_last_known_location_v1",
};

const normalizeUuid = (uuid: string | null | undefined) =>
  (uuid || "").toLowerCase();

const getDeviceName = (device: Device) =>
  device.name || (device as any).localName || "Unnamed device";

const APP_VERSION = Constants.expoConfig?.version ?? null;

// Single global BleManager instance
const manager = new BleManager();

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

  pilotModeEnabled: boolean;
  setPilotModeEnabled: (enabled: boolean) => Promise<boolean>;
  activeShift: ShiftSession | null;
  completedShiftSummaries: ShiftSummary[];
  unlabeledEventCount: number;
  startShift: () => Promise<ShiftSession | null>;
  endShift: () => Promise<ShiftSession | null>;
  finalizeShiftReview: (
    shiftId: string,
    options?: { allowIncomplete?: boolean }
  ) => Promise<ShiftSession | null>;
  labelEvent: (
    shiftId: string,
    eventId: string,
    label: EventLabel | null
  ) => Promise<ShiftSession | null>;
  getShiftById: (shiftId: string) => Promise<ShiftSession | null>;
  exportShift: (
    shiftId: string
  ) => Promise<{ exportedAt: string; fileUri: string; fileName: string } | null>;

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

type SavedLocation = {
  lat: number;
  lon: number;
  accuracy?: number;
  timestamp: number; // ms
};

type PendingWindowAssembly = {
  shiftId: string;
  deviceId: string | null;
  firmwareEventSeq: number;
  eventId: string | null;
  encoding: string | null;
  expectedSamples: number | null;
  expectedFeatures: number | null;
  expectedBytes: number | null;
  expectedChunks: number | null;
  receivedChunks: Map<number, string>;
  endReceived: boolean;
  finalizing: boolean;
};

function recountShift(shift: ShiftSession): ShiftSession {
  return {
    ...shift,
    eventCount: shift.events.length,
    unlabeledEventCount: shift.events.filter((event) => !event.label).length,
  };
}

const SMS_MAX_LEN = 100;

/**
 * Try to keep SMS content in “safe” characters (avoid fancy quotes/bullets/etc).
 * This reduces unexpected UCS-2 flips and weird carrier behavior.
 */
function sanitizeForSms(s: string): string {
  return (
    s
      // common “smart punctuation” -> ASCII
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\u2026/g, "...")
      .replace(/\u2013|\u2014/g, "-")
      // bullets / dots
      .replace(/\u2022/g, "-")
      // NBSP -> space
      .replace(/\u00A0/g, " ")
  );
}

/**
 * Smart-split into <= maxLen chunks.
 * Preference order: blank lines -> lines -> sentences -> words -> hard split.
 */
function smartSplitSms(text: string, maxLen: number): string[] {
  const cleaned = sanitizeForSms(text)
    .replace(/\r\n/g, "\n")
    .trim();

  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const out: string[] = [];

  const pushChunk = (chunk: string) => {
    const c = chunk.trim();
    if (c) out.push(c);
  };

  const splitHard = (s: string) => {
    for (let i = 0; i < s.length; i += maxLen) {
      pushChunk(s.slice(i, i + maxLen));
    }
  };

  const packTokens = (tokens: string[]) => {
    let cur = "";

    const flush = () => {
      if (cur.trim()) pushChunk(cur);
      cur = "";
    };

    for (const t0 of tokens) {
      const t = t0.trim();
      if (!t) continue;

      if (t.length > maxLen) {
        // flush existing, then split the oversized token
        flush();
        // try word-split first
        const words = t.split(/\s+/).filter(Boolean);
        if (words.some((w) => w.length > maxLen)) {
          splitHard(t);
        } else {
          let line = "";
          for (const w of words) {
            const candidate = line ? `${line} ${w}` : w;
            if (candidate.length <= maxLen) {
              line = candidate;
            } else {
              pushChunk(line);
              line = w;
            }
          }
          if (line) pushChunk(line);
        }
        continue;
      }

      const candidate = cur ? `${cur} ${t}` : t;
      if (candidate.length <= maxLen) {
        cur = candidate;
      } else {
        flush();
        cur = t;
      }
    }
    flush();
  };

  // 1) Paragraphs (blank lines)
  const paras = cleaned.split(/\n\s*\n/g);

  for (const para of paras) {
    const p = para.trim();
    if (!p) continue;

    // 2) Lines
    const lines = p.split("\n").map((x) => x.trim()).filter(Boolean);

    for (const line of lines) {
      if (line.length <= maxLen) {
        out.push(line);
        continue;
      }

      // 3) Sentences (rough heuristic)
      const sentences = line
        .split(/(?<=[.!?])\s+/)
        .map((x) => x.trim())
        .filter(Boolean);

      // If sentence split didn’t help, fallback to word packing
      if (sentences.length <= 1) {
        packTokens([line]);
      } else {
        packTokens(sentences);
      }
    }
  }

  // Final safeguard: ensure every piece <= maxLen
  const finalOut: string[] = [];
  for (const piece of out) {
    if (piece.length <= maxLen) finalOut.push(piece);
    else splitHard(piece); // no-op (splitHard already pushes)
  }

  return finalOut;
}

function buildGpsSmsParts(loc: SavedLocation | null): { locMsg: string; mapsMsg: string } {
  if (!loc) {
    return {
      locMsg: "Last Known Location: unavailable",
      mapsMsg: "Baidu Maps: unavailable",
    };
  }

  const lat = loc.lat.toFixed(6);
  const lon = loc.lon.toFixed(6);
  const acc = loc.accuracy != null ? `${Math.round(loc.accuracy)}m` : "?";
  //const maps = `https://maps.google.com/?q=${lat},${lon}`; //Google Maps
  const maps = `http://api.map.baidu.com/marker?location=${lat},${lon}&output=html`;

  return {
    locMsg: `Last Known Location: ${lat},${lon} acc=${acc}`,
    mapsMsg: `Baidu Maps: ${maps}`,
  };
}

// ====== Provider ======
export const CrashProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { t } = useUiLanguage();
  const [isScanning, setIsScanning] = useState(false);
  const [devices, setDevices] = useState<DeviceMap>({});
  const [connectedDevice, setConnectedDevice] = useState<Device | null>(null);
  const [isCrashDevice, setIsCrashDevice] = useState(false);
  const [latestStateValue, setLatestStateValue] = useState<string | null>(null);
  const [batteryPercent, setBatteryPercent] = useState<number | null>(null);
  const [isBatteryCharging, setIsBatteryCharging] = useState(false);

  const locationWatchIdRef = useRef<number | null>(null);
  const lastLocationRef = useRef<SavedLocation | null>(null);
  const lastLocWriteAtRef = useRef<number>(0);

  const [logLines, setLogLines] = useState<string[]>([]);
  const [emergencyNumber, setEmergencyNumber] = useState("");
  const [emergencyMessage, setEmergencyMessage] = useState(
    "Hi, this is an automated message from RideSAFE. A crash was detected; please check on me."
  );
  const [pilotModeEnabled, setPilotModeEnabledState] = useState(false);
  const [activeShift, setActiveShiftState] = useState<ShiftSession | null>(null);
  const [completedShiftSummaries, setCompletedShiftSummaries] = useState<
    ShiftSummary[]
  >([]);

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
  const pilotModeEnabledRef = useRef(false);
  const activeShiftRef = useRef<ShiftSession | null>(null);
  const pendingWindowAssembliesRef = useRef<Record<string, PendingWindowAssembly>>(
    {}
  );
  const currentWindowAssemblyKeyRef = useRef<string | null>(null);
  const crashPayloadChainRef = useRef<Promise<void>>(Promise.resolve());

  const appendLog = useCallback((line: string) => {
    setLogLines((prev) => [line, ...prev].slice(0, 300));
  }, []);

  const applyActiveShift = useCallback((shift: ShiftSession | null) => {
    activeShiftRef.current = shift;
    setActiveShiftState(shift);
  }, []);

  const refreshShiftIndex = useCallback(async () => {
    const summaries = await loadShiftIndex();
    setCompletedShiftSummaries(
      summaries.filter((summary) => summary.status !== "active")
    );
  }, []);

  const persistShiftAndSync = useCallback(
    async (shift: ShiftSession) => {
      const normalized = recountShift(shift);
      await saveShift(normalized);

      if (normalized.status === "active") {
        await saveActiveShiftId(normalized.shiftId);
        applyActiveShift(normalized);
      } else if (activeShiftRef.current?.shiftId === normalized.shiftId) {
        await saveActiveShiftId(null);
        applyActiveShift(null);
      }

      await refreshShiftIndex();
      return normalized;
    },
    [applyActiveShift, refreshShiftIndex]
  );

  useEffect(() => {
    emergencyNumberRef.current = emergencyNumber;
  }, [emergencyNumber]);

  useEffect(() => {
    emergencyMessageRef.current = emergencyMessage;
  }, [emergencyMessage]);

  useEffect(() => {
    pilotModeEnabledRef.current = pilotModeEnabled;
  }, [pilotModeEnabled]);

  const clearCrashTimeout = useCallback(() => {
    if (crashTimeoutRef.current) {
      clearTimeout(crashTimeoutRef.current);
      crashTimeoutRef.current = null;
    }
  }, []);

  // Load last known location from storage
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEYS.lastKnownLocation);
        if (!raw) return;
        const parsed = JSON.parse(raw) as SavedLocation;
        if (parsed?.lat && parsed?.lon) {
          lastLocationRef.current = parsed;
          appendLog("📍 Loaded last known location from storage.");
        }
      } catch {
        // ignore
      }
    })();
  }, [appendLog]);

  // Load persisted settings and pilot state
  useEffect(() => {
    const loadPersistedState = async () => {
      try {
        const [savedNumber, savedMessage, pilotSettings, activeShiftId] =
          await Promise.all([
            AsyncStorage.getItem(STORAGE_KEYS.emergencyNumber),
            AsyncStorage.getItem(STORAGE_KEYS.emergencyMessage),
            loadPilotSettings(),
            loadActiveShiftId(),
          ]);

        if (savedNumber) {
          setEmergencyNumber(savedNumber);
          emergencyNumberRef.current = savedNumber;
        }
        if (savedMessage) {
          setEmergencyMessage(savedMessage);
          emergencyMessageRef.current = savedMessage;
        }

        const resolvedPilotSettings = pilotSettings ?? defaultPilotSettings();
        const isPilot = resolvedPilotSettings.mode === "pilot";
        setPilotModeEnabledState(isPilot);
        pilotModeEnabledRef.current = isPilot;

        await refreshShiftIndex();

        if (activeShiftId) {
          const storedShift = await loadStoredShiftById(activeShiftId);
          if (storedShift?.status === "active") {
            applyActiveShift(recountShift(storedShift));
            appendLog(`Pilot shift resumed after relaunch: ${storedShift.shiftId}`);
          } else {
            await saveActiveShiftId(null);
          }
        }

        appendLog("Loaded app settings from storage.");
      } catch (e: any) {
        appendLog(
          `⚠️ Failed to load stored app settings: ${e?.message ?? String(e)}`
        );
      }
    };

    void loadPersistedState();
  }, [appendLog, applyActiveShift, refreshShiftIndex]);

  // Persist emergencyNumber
  useEffect(() => {
    const saveNumber = async () => {
      try {
        await AsyncStorage.setItem(STORAGE_KEYS.emergencyNumber, emergencyNumber);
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

  const getShiftById = useCallback(async (shiftId: string) => {
    if (activeShiftRef.current?.shiftId === shiftId) {
      return activeShiftRef.current;
    }

    return loadStoredShiftById(shiftId);
  }, []);

  const setPilotModeEnabled = useCallback(
    async (enabled: boolean) => {
      if (!enabled && activeShiftRef.current) {
        appendLog("Pilot mode cannot be disabled while a shift is active.");
        return false;
      }

      await savePilotSettings({
        schemaVersion: "pilot_settings_v1",
        mode: enabled ? "pilot" : "standard",
        exportFormat: "json",
        updatedAt: new Date().toISOString(),
      });

      setPilotModeEnabledState(enabled);
      pilotModeEnabledRef.current = enabled;
      appendLog(`Operating mode set to ${enabled ? "pilot" : "standard"}.`);
      return true;
    },
    [appendLog]
  );

  const startShift = useCallback(async () => {
    if (!pilotModeEnabledRef.current) {
      appendLog("Start shift ignored because pilot mode is disabled.");
      return null;
    }

    if (activeShiftRef.current) {
      appendLog(`Shift already active: ${activeShiftRef.current.shiftId}`);
      return activeShiftRef.current;
    }

    const now = new Date().toISOString();
    const device = connectedDeviceRef.current;
    const shift: ShiftSession = {
      schemaVersion: "shift_session_v1",
      shiftId: createLocalId("shift"),
      status: "active",
      startedAt: now,
      endedAt: null,
      reviewedAt: null,
      exportedAt: null,
      lastExportFileName: null,
      riderId: null,
      deviceIdAtStart: device?.id ?? null,
      deviceNameAtStart: device ? getDeviceName(device) : null,
      appVersion: APP_VERSION,
      firmwareVersionAtStart: null,
      eventCount: 0,
      unlabeledEventCount: 0,
      events: [],
    };

    const savedShift = await persistShiftAndSync(shift);
    appendLog(`Pilot shift started: ${savedShift.shiftId}`);
    return savedShift;
  }, [appendLog, persistShiftAndSync]);

  const endShift = useCallback(async () => {
    const currentShift = activeShiftRef.current;
    if (!currentShift) {
      appendLog("End shift ignored because no pilot shift is active.");
      return null;
    }

    const updated = await persistShiftAndSync({
      ...currentShift,
      status: "ended_pending_review",
      endedAt: new Date().toISOString(),
    });

    appendLog(`Pilot shift ended: ${updated.shiftId}`);
    return updated;
  }, [appendLog, persistShiftAndSync]);

  const labelEvent = useCallback(
    async (shiftId: string, eventId: string, label: EventLabel | null) => {
      const shift = await getShiftById(shiftId);
      if (!shift) return null;

      const nextEvents = shift.events.map((event) =>
        event.eventId === eventId
          ? {
              ...event,
              label,
              labelUpdatedAt: label ? new Date().toISOString() : null,
            }
          : event
      );

      const updatedShift = await persistShiftAndSync({
        ...shift,
        events: nextEvents,
      });

      appendLog(`Pilot event labeled: ${eventId}`);
      return updatedShift;
    },
    [appendLog, getShiftById, persistShiftAndSync]
  );

  const finalizeShiftReview = useCallback(
    async (
      shiftId: string,
      options?: {
        allowIncomplete?: boolean;
      }
    ) => {
      const shift = await getShiftById(shiftId);
      if (!shift) return null;

      const normalized = recountShift(shift);
      if (normalized.unlabeledEventCount > 0 && !options?.allowIncomplete) {
        appendLog(
          `Shift ${shiftId} still has ${normalized.unlabeledEventCount} unlabeled events.`
        );
        return null;
      }

      const updated = await persistShiftAndSync({
        ...normalized,
        status: "completed",
        reviewedAt: new Date().toISOString(),
      });

      appendLog(`Pilot shift review finalized: ${updated.shiftId}`);
      return updated;
    },
    [appendLog, getShiftById, persistShiftAndSync]
  );

  const exportShift = useCallback(
    async (shiftId: string) => {
      const shift = await getShiftById(shiftId);
      if (!shift || shift.status === "active") {
        appendLog(`Export skipped for shift ${shiftId}.`);
        return null;
      }

      const result = await exportShiftAsJson({
        shift: recountShift(shift),
        appVersion: APP_VERSION,
      });

      await persistShiftAndSync({
        ...shift,
        exportedAt: result.exportedAt,
        lastExportFileName: result.fileName,
      });

      appendLog(`Pilot shift exported: ${result.fileName}`);
      return result;
    },
    [appendLog, getShiftById, persistShiftAndSync]
  );

  const buildWindowAssemblyKey = useCallback(
    (shiftId: string, deviceId: string | null, firmwareEventSeq: number) =>
      `${shiftId}|${deviceId ?? "unknown_device"}|${firmwareEventSeq}`,
    []
  );

  const findLatestPendingWindowEvent = useCallback((shift: ShiftSession) => {
    const incompleteEvents = shift.events.filter(
      (event) => event.firmwareEventSeq != null && !event.imuWindowComplete
    );
    const candidates = incompleteEvents.length > 0 ? incompleteEvents : shift.events;
    return [...candidates].sort((left, right) => {
      const leftSeq = left.firmwareEventSeq ?? 0;
      const rightSeq = right.firmwareEventSeq ?? 0;
      return rightSeq - leftSeq;
    })[0] ?? null;
  }, []);

  const finalizeWindowAssembly = useCallback(
    async (assemblyKey: string) => {
      const assembly = pendingWindowAssembliesRef.current[assemblyKey];
      if (!assembly || assembly.finalizing || !assembly.eventId || !assembly.endReceived) {
        return null;
      }

      if (assembly.expectedChunks != null) {
        if (assembly.receivedChunks.size !== assembly.expectedChunks) {
          return null;
        }

        for (let index = 0; index < assembly.expectedChunks; index += 1) {
          if (!assembly.receivedChunks.has(index)) {
            appendLog(
              `Pilot IMU window missing chunk ${index} for seq ${assembly.firmwareEventSeq}.`
            );
            return null;
          }
        }
      }

      if (assembly.receivedChunks.size === 0) {
        return null;
      }

      const orderedChunks = [...assembly.receivedChunks.entries()].sort(
        ([left], [right]) => left - right
      );
      const joinedPayload = orderedChunks.map(([, chunk]) => chunk).join("");
      if (!joinedPayload) {
        appendLog(
          `Pilot IMU window end reached with no snapshot payload for seq ${assembly.firmwareEventSeq}.`
        );
        return null;
      }

      if (
        assembly.encoding === "i16_le_hex_ax_ay_az_gx_gy_gz" &&
        assembly.expectedBytes != null &&
        joinedPayload.length !== assembly.expectedBytes * 2
      ) {
        appendLog(
          `Pilot IMU window hex length mismatch for seq ${assembly.firmwareEventSeq} ` +
            `(expected=${assembly.expectedBytes * 2}, got=${joinedPayload.length}).`
        );
        return null;
      }

      assembly.finalizing = true;
      const imuWindow =
        assembly.encoding === "text_lines_ax_ay_az_gx_gy_gz"
          ? decodeWindowDumpToSamples({
              dump: joinedPayload,
              expectedSamples: assembly.expectedSamples,
              expectedFeatures: assembly.expectedFeatures,
            })
          : decodeWindowHexToSamples({
              hex: joinedPayload,
              expectedSamples: assembly.expectedSamples,
              expectedFeatures: assembly.expectedFeatures,
            });

      if (!imuWindow) {
        appendLog(
          `Failed to decode pilot IMU window for seq ${assembly.firmwareEventSeq} ` +
            `(chunks=${assembly.receivedChunks.size}, payloadLen=${joinedPayload.length}, ` +
            `samples=${assembly.expectedSamples ?? "?"}, features=${assembly.expectedFeatures ?? "?"}).`
        );
        delete pendingWindowAssembliesRef.current[assemblyKey];
        return null;
      }

      const shift = await getShiftById(assembly.shiftId);
      if (!shift) {
        delete pendingWindowAssembliesRef.current[assemblyKey];
        return null;
      }

      const updatedShift = await persistShiftAndSync({
        ...shift,
        events: shift.events.map((event) =>
          event.eventId === assembly.eventId
            ? {
                ...event,
                imuWindow,
                imuWindowEncoding: assembly.encoding ?? event.imuWindowEncoding,
                imuWindowSamples: assembly.expectedSamples ?? imuWindow.length,
                imuWindowFeatures:
                  assembly.expectedFeatures ?? imuWindow[0]?.length ?? null,
                imuWindowComplete: true,
                imuWindowChunkCount: assembly.receivedChunks.size,
                imuWindowExpectedChunks:
                  assembly.expectedChunks ?? assembly.receivedChunks.size,
              }
            : event
        ),
      });

      appendLog(
        `Pilot IMU window saved for event ${assembly.eventId} (${imuWindow.length} samples).`
      );
      delete pendingWindowAssembliesRef.current[assemblyKey];
      if (currentWindowAssemblyKeyRef.current === assemblyKey) {
        currentWindowAssemblyKeyRef.current = null;
      }
      return updatedShift;
    },
    [appendLog, getShiftById, persistShiftAndSync]
  );

  const recordPilotEvent = useCallback(
    async (rawPayload: string) => {
      const shift = activeShiftRef.current;
      if (!shift) {
        appendLog("Candidate event received outside an active shift; not saved.");
        return null;
      }

      const nextEvent = createCandidateEvent(
        {
          shiftId: shift.shiftId,
          rawPayload,
          deviceId: connectedDeviceRef.current?.id ?? null,
          deviceName: connectedDeviceRef.current
            ? getDeviceName(connectedDeviceRef.current)
            : null,
          latestStateSnapshot: latestStateValue,
          batteryPercentSnapshot: batteryPercent,
          batteryChargingSnapshot: isBatteryCharging,
          appVersion: APP_VERSION,
          firmwareVersion: null,
        },
        shift.events
      );

      const existingEvent = shift.events.find(
        (event) => event.duplicateGroupKey === nextEvent.duplicateGroupKey
      );

      if (nextEvent.firmwareEventSeq != null) {
        const assemblyKey = buildWindowAssemblyKey(
          shift.shiftId,
          connectedDeviceRef.current?.id ?? null,
          nextEvent.firmwareEventSeq
        );
        const previousAssembly = pendingWindowAssembliesRef.current[assemblyKey];
        pendingWindowAssembliesRef.current[assemblyKey] = {
          shiftId: shift.shiftId,
          deviceId: connectedDeviceRef.current?.id ?? null,
          firmwareEventSeq: nextEvent.firmwareEventSeq,
          eventId: existingEvent?.eventId ?? nextEvent.eventId,
          encoding: nextEvent.imuWindowEncoding ?? previousAssembly?.encoding ?? null,
          expectedSamples:
            nextEvent.imuWindowSamples ?? previousAssembly?.expectedSamples ?? null,
          expectedFeatures:
            nextEvent.imuWindowFeatures ?? previousAssembly?.expectedFeatures ?? null,
          expectedBytes: previousAssembly?.expectedBytes ?? null,
          expectedChunks: previousAssembly?.expectedChunks ?? null,
          receivedChunks: previousAssembly?.receivedChunks ?? new Map<number, string>(),
          endReceived: previousAssembly?.endReceived ?? false,
          finalizing: false,
        };
      }

      if (existingEvent) {
        appendLog(`Pilot candidate event already exists: ${existingEvent.eventId}`);
        if (nextEvent.firmwareEventSeq != null) {
          const assemblyKey = buildWindowAssemblyKey(
            shift.shiftId,
            connectedDeviceRef.current?.id ?? null,
            nextEvent.firmwareEventSeq
          );
          await finalizeWindowAssembly(assemblyKey);
        }
        return shift;
      }

      const updatedShift = await persistShiftAndSync({
        ...shift,
        events: [...shift.events, nextEvent],
      });

      appendLog(
        `Pilot candidate event saved: ${nextEvent.eventId}${
          nextEvent.duplicateSuspected ? " (duplicate suspected)" : ""
        }`
      );

      if (nextEvent.firmwareEventSeq != null) {
        const assemblyKey = buildWindowAssemblyKey(
          shift.shiftId,
          connectedDeviceRef.current?.id ?? null,
          nextEvent.firmwareEventSeq
        );
        await finalizeWindowAssembly(assemblyKey);
      }

      return updatedShift;
    },
    [
      appendLog,
      batteryPercent,
      buildWindowAssemblyKey,
      finalizeWindowAssembly,
      isBatteryCharging,
      latestStateValue,
      persistShiftAndSync,
    ]
  );

  const patchPilotEventMetadata = useCallback(
    async (rawPayload: string) => {
      const shift = activeShiftRef.current;
      if (!shift) {
        return null;
      }

      const message = parseCandidateStreamMessage(rawPayload);
      if (message.kind !== "event_meta" || message.payload.seq == null) {
        return null;
      }

      const deviceId = connectedDeviceRef.current?.id ?? null;
      const targetEvent = shift.events.find(
        (event) => event.firmwareEventSeq === message.payload.seq && event.deviceId === deviceId
      ) ?? shift.events.find((event) => event.firmwareEventSeq === message.payload.seq);

      if (!targetEvent) {
        appendLog(`Pilot candidate metadata received before event save: seq=${message.payload.seq}`);
        return null;
      }

      const updatedShift = await persistShiftAndSync({
        ...shift,
        events: shift.events.map((event) =>
          event.eventId === targetEvent.eventId
            ? {
                ...event,
                batteryPercentSnapshot:
                  message.payload.batterySoc ?? event.batteryPercentSnapshot,
                batteryChargingSnapshot:
                  message.payload.batteryCharging ?? event.batteryChargingSnapshot,
                firmwareVersion:
                  message.payload.firmwareVersion ?? event.firmwareVersion,
                firmwareModelVersion:
                  message.payload.modelVersion ?? event.firmwareModelVersion,
                firmwareSchemaVersion:
                  message.payload.schemaVersion ?? event.firmwareSchemaVersion,
                imuWindowEncoding:
                  message.payload.windowEncoding ?? event.imuWindowEncoding,
                imuWindowSamples:
                  message.payload.windowSamples ?? event.imuWindowSamples,
                imuWindowFeatures:
                  message.payload.windowFeatures ?? event.imuWindowFeatures,
                imuWindowExpectedChunks: event.imuWindowExpectedChunks,
                imuWindowChunkCount: event.imuWindowChunkCount,
              }
            : event
        ),
      });

      const assemblyKey = buildWindowAssemblyKey(
        shift.shiftId,
        deviceId,
        message.payload.seq
      );
      const previousAssembly = pendingWindowAssembliesRef.current[assemblyKey];
      pendingWindowAssembliesRef.current[assemblyKey] = {
        shiftId: previousAssembly?.shiftId ?? shift.shiftId,
        deviceId,
        firmwareEventSeq: message.payload.seq,
        eventId: targetEvent.eventId,
        encoding: message.payload.windowEncoding ?? previousAssembly?.encoding ?? null,
        expectedSamples:
          message.payload.windowSamples ?? previousAssembly?.expectedSamples ?? null,
        expectedFeatures:
          message.payload.windowFeatures ?? previousAssembly?.expectedFeatures ?? null,
        expectedBytes: previousAssembly?.expectedBytes ?? null,
        expectedChunks: previousAssembly?.expectedChunks ?? null,
        receivedChunks: previousAssembly?.receivedChunks ?? new Map<number, string>(),
        endReceived: previousAssembly?.endReceived ?? false,
        finalizing: previousAssembly?.finalizing ?? false,
      };

      await finalizeWindowAssembly(assemblyKey);
      return updatedShift;
    },
    [appendLog, buildWindowAssemblyKey, finalizeWindowAssembly, persistShiftAndSync]
  );
  const beginPilotWindow = useCallback(
    async (rawPayload: string) => {
      const shift = activeShiftRef.current;
      if (!shift) {
        return null;
      }

      const message = parseCandidateStreamMessage(rawPayload);
      if (message.kind !== "window_begin") {
        return null;
      }

      const targetEvent =
        (message.seq != null
          ? shift.events.find((event) => event.firmwareEventSeq === message.seq) ?? null
          : null) ?? findLatestPendingWindowEvent(shift);
      const targetSeq = message.seq ?? targetEvent?.firmwareEventSeq ?? null;
      if (targetSeq == null) {
        appendLog("Pilot window begin received without a matching candidate event.");
        return null;
      }

      const assemblyKey = buildWindowAssemblyKey(
        shift.shiftId,
        connectedDeviceRef.current?.id ?? null,
        targetSeq
      );
      const previousAssembly = pendingWindowAssembliesRef.current[assemblyKey];

      pendingWindowAssembliesRef.current[assemblyKey] = {
        shiftId: previousAssembly?.shiftId ?? shift.shiftId,
        deviceId: connectedDeviceRef.current?.id ?? null,
        firmwareEventSeq: targetSeq,
        eventId: previousAssembly?.eventId ?? targetEvent?.eventId ?? null,
        encoding:
          message.encoding ??
          previousAssembly?.encoding ??
          "i16_le_hex_ax_ay_az_gx_gy_gz",
        expectedSamples: message.samples ?? previousAssembly?.expectedSamples ?? 128,
        expectedFeatures: message.features ?? previousAssembly?.expectedFeatures ?? 6,
        expectedBytes: message.bytes ?? previousAssembly?.expectedBytes ?? null,
        expectedChunks: message.chunks ?? previousAssembly?.expectedChunks ?? null,
        receivedChunks: new Map<number, string>(),
        endReceived: false,
        finalizing: false,
      };
      currentWindowAssemblyKeyRef.current = assemblyKey;
      appendLog(`Pilot window assembly started for seq ${targetSeq}.`);

      return null;
    },
    [appendLog, buildWindowAssemblyKey, findLatestPendingWindowEvent]
  );

  const recordPilotWindowChunk = useCallback(
    async (rawPayload: string) => {
      const shift = activeShiftRef.current;
      if (!shift) {
        return null;
      }

      const message = parseCandidateStreamMessage(rawPayload);
      const isNewChunk = message.kind === "window_chunk";
      const isLegacyChunk = message.kind === "legacy_window_chunk";
      const isStreamChunk =
        message.kind === "unknown" &&
        currentWindowAssemblyKeyRef.current != null;

      if (
        (!isNewChunk && !isLegacyChunk && !isStreamChunk) ||
        (!isStreamChunk && message.seq == null) ||
        (isNewChunk
          ? message.index == null
          : isLegacyChunk
          ? message.chunk == null
          : true)
      ) {
        return null;
      }

      const assemblyKey = isStreamChunk
        ? currentWindowAssemblyKeyRef.current!
        : buildWindowAssemblyKey(
            shift.shiftId,
            connectedDeviceRef.current?.id ?? null,
            message.seq
          );
      const previousAssembly = pendingWindowAssembliesRef.current[assemblyKey];
      const receivedChunks = previousAssembly?.receivedChunks ?? new Map<number, string>();
      const chunkIndex = isStreamChunk
        ? receivedChunks.size + 1
        : isNewChunk
        ? message.index!
        : message.chunk!;
      const chunkData = isStreamChunk ? rawPayload : message.data;
      receivedChunks.set(chunkIndex, chunkData);

      pendingWindowAssembliesRef.current[assemblyKey] = {
        shiftId: previousAssembly?.shiftId ?? shift.shiftId,
        deviceId: connectedDeviceRef.current?.id ?? null,
        firmwareEventSeq: previousAssembly?.firmwareEventSeq ?? message.seq!,
        eventId: previousAssembly?.eventId ?? null,
        encoding: isLegacyChunk
          ? message.encoding ?? previousAssembly?.encoding ?? null
          : previousAssembly?.encoding ?? null,
        expectedSamples: previousAssembly?.expectedSamples ?? null,
        expectedFeatures: previousAssembly?.expectedFeatures ?? null,
        expectedBytes: previousAssembly?.expectedBytes ?? null,
        expectedChunks: isNewChunk
          ? message.total ?? previousAssembly?.expectedChunks ?? null
          : isLegacyChunk
          ? message.totalChunks ?? previousAssembly?.expectedChunks ?? null
          : previousAssembly?.expectedChunks ?? null,
        receivedChunks,
        endReceived: previousAssembly?.endReceived ?? false,
        finalizing: previousAssembly?.finalizing ?? false,
      };
      appendLog(
        `Pilot window chunk appended for seq ${
          pendingWindowAssembliesRef.current[assemblyKey].firmwareEventSeq
        } (${receivedChunks.size} chunks).`
      );

      return finalizeWindowAssembly(assemblyKey);
    },
    [appendLog, buildWindowAssemblyKey, finalizeWindowAssembly]
  );

  const completePilotWindow = useCallback(
    async (rawPayload: string) => {
      const shift = activeShiftRef.current;
      if (!shift) {
        return null;
      }

      const message = parseCandidateStreamMessage(rawPayload);
      const isNewEnd = message.kind === "window_end";
      const isLegacyEnd = message.kind === "legacy_window_end";

      if (!isNewEnd && !isLegacyEnd) {
        return null;
      }

      const assemblyKey =
        message.seq != null
          ? buildWindowAssemblyKey(
              shift.shiftId,
              connectedDeviceRef.current?.id ?? null,
              message.seq
            )
          : currentWindowAssemblyKeyRef.current;
      if (!assemblyKey) {
        appendLog("Pilot window end received without an active assembly.");
        return null;
      }
      const previousAssembly = pendingWindowAssembliesRef.current[assemblyKey];
      if (!previousAssembly) {
        appendLog("Pilot window end received for an unknown assembly.");
        return null;
      }
      pendingWindowAssembliesRef.current[assemblyKey] = {
        shiftId: previousAssembly.shiftId ?? shift.shiftId,
        deviceId: connectedDeviceRef.current?.id ?? null,
        firmwareEventSeq: previousAssembly.firmwareEventSeq,
        eventId: previousAssembly.eventId ?? null,
        encoding: isLegacyEnd
          ? message.encoding ?? previousAssembly.encoding ?? null
          : previousAssembly.encoding ?? null,
        expectedSamples: isLegacyEnd
          ? message.samples ?? previousAssembly.expectedSamples ?? null
          : previousAssembly.expectedSamples ?? null,
        expectedFeatures: isLegacyEnd
          ? message.features ?? previousAssembly.expectedFeatures ?? null
          : previousAssembly.expectedFeatures ?? null,
        expectedBytes: previousAssembly.expectedBytes ?? null,
        expectedChunks: isNewEnd
          ? message.chunks ?? previousAssembly.expectedChunks ?? null
          : previousAssembly.expectedChunks ?? null,
        receivedChunks: previousAssembly.receivedChunks ?? new Map<number, string>(),
        endReceived: true,
        finalizing: previousAssembly.finalizing ?? false,
      };
      appendLog(
        `Pilot window assembly ending for seq ${previousAssembly.firmwareEventSeq} ` +
          `(${previousAssembly.receivedChunks.size} chunks received).`
      );

      return finalizeWindowAssembly(assemblyKey);
    },
    [appendLog, buildWindowAssemblyKey, finalizeWindowAssembly]
  );

  const requestLocationPermission = useCallback(async () => {
    if (Platform.OS !== "android") return true;

    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      {
        title: "Location Permission",
        message:
          "RideSAFE uses your location to include coordinates in emergency messages after a crash.",
        buttonPositive: "OK",
      }
    );

    return granted === PermissionsAndroid.RESULTS.GRANTED;
  }, []);

  const persistLastLocation = useCallback(async (loc: SavedLocation) => {
    lastLocationRef.current = loc;

    // throttle writes to AsyncStorage (e.g. once every 5 seconds)
    const now = Date.now();
    if (now - lastLocWriteAtRef.current < 5000) return;
    lastLocWriteAtRef.current = now;

    try {
      await AsyncStorage.setItem(
        STORAGE_KEYS.lastKnownLocation,
        JSON.stringify(loc)
      );
    } catch {
      // ignore
    }
  }, []);

  const startForegroundLocationWatch = useCallback(async () => {
    const ok = await requestLocationPermission();
    if (!ok) {
      appendLog("📍 Location permission not granted; no GPS in crash SMS.");
      return;
    }
    if (locationWatchIdRef.current != null) return;

    appendLog("📍 Starting location watch (foreground).");

    const watchId = Geolocation.watchPosition(
      (pos) => {
        const loc: SavedLocation = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? undefined,
          timestamp: pos.timestamp ? Number(pos.timestamp) : Date.now(),
        };
        void persistLastLocation(loc);
      },
      (err) => {
        appendLog(`📍 Location watch error: ${err?.message ?? String(err)}`);
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 10000,
        distanceFilter: 10, // meters
      }
    );

    locationWatchIdRef.current = watchId as unknown as number;
  }, [appendLog, persistLastLocation, requestLocationPermission]);

  const stopForegroundLocationWatch = useCallback(() => {
    if (locationWatchIdRef.current == null) return;

    appendLog("📍 Stopping location watch.");
    Geolocation.clearWatch(locationWatchIdRef.current);
    locationWatchIdRef.current = null;
  }, [appendLog]);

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

  /**
   * Send ONE SMS body (Android direct send; iOS opens composer).
   * On Android, if the body is > SMS_MAX_LEN, we smart-split it.
   */
  const sendSms = useCallback(
    async (rawNumber: string, body: string) => {
      const cleaned = rawNumber.replace(/[^\d+]/g, "");
      const trimmedBody = sanitizeForSms(body).trim();

      if (!cleaned || !trimmedBody) {
        appendLog("⚠️ Missing number or message; cannot send SMS.");
        return;
      }

      appendLog(`📨 Preparing SMS -> ${cleaned} (len=${trimmedBody.length})`);

      if (Platform.OS !== "android") {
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
        return;
      }

      // ANDROID direct send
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

        const parts =
          trimmedBody.length <= SMS_MAX_LEN
            ? [trimmedBody]
            : smartSplitSms(trimmedBody, SMS_MAX_LEN);

        appendLog(`📨 SMS parts=${parts.length} (maxLen=${SMS_MAX_LEN})`);

        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];

          try {
            const res = await SendDirectSms(cleaned, part);
            appendLog(
              `✅ SMS part ${i + 1}/${parts.length} dispatched (res=${String(res)})`
            );
          } catch (err: any) {
            appendLog(
              `❌ SMS part ${i + 1}/${parts.length} failed: ${
                err?.message ?? String(err)
              }`
            );
            return;
          }

          // small delay to reduce OEM throttling issues
          await new Promise((r) => setTimeout(r, 250));
        }

        appendLog(`✉️ SMS completed to ${cleaned}`);
      } catch (e: any) {
        appendLog(`❌ Error sending SMS: ${e?.message ?? String(e)}`);
      }
    },
    [appendLog]
  );

  /**
   * Send a sequence of SMS messages in order.
   * On iOS we can only open one composer, so we join them.
   */
  const sendSmsSequence = useCallback(
    async (rawNumber: string, messages: string[]) => {
      const cleanedMsgs = messages
        .map((m) => sanitizeForSms(m).trim())
        .filter(Boolean);

      if (!cleanedMsgs.length) return;

      if (Platform.OS !== "android") {
        // Single composer with separation
        const joined = cleanedMsgs.join("\n\n");
        await sendSms(rawNumber, joined);
        return;
      }

      // Android: send each as its own SMS (and each one may smart-split if needed)
      for (let i = 0; i < cleanedMsgs.length; i++) {
        appendLog(`➡️ Sending SMS message ${i + 1}/${cleanedMsgs.length}`);
        await sendSms(rawNumber, cleanedMsgs[i]);
        await new Promise((r) => setTimeout(r, 350));
      }
    },
    [appendLog, sendSms]
  );

  /**
   * Foreground-only emergency actions.
   */
  const triggerEmergencyActions = useCallback(async () => {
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

    await setCrashInactive();
    await stopCrashNotificationAndService();

    const numberToUse = emergencyNumberRef.current.trim();
    const userMsgRaw = emergencyMessageRef.current.trim();

    // 1) Build user message parts FIRST
    const userParts =
      userMsgRaw.length <= SMS_MAX_LEN
        ? [sanitizeForSms(userMsgRaw).trim()].filter(Boolean)
        : smartSplitSms(userMsgRaw, SMS_MAX_LEN);

    // 2) Build GPS parts (two separate messages)
    let loc: SavedLocation | null = lastLocationRef.current;
    try {
      if (!loc) {
        const raw = await AsyncStorage.getItem(STORAGE_KEYS.lastKnownLocation);
        if (raw) loc = JSON.parse(raw) as SavedLocation;
      }
    } catch {
      // ignore
    }

    const { locMsg, mapsMsg } = buildGpsSmsParts(loc ?? null);

    const messagesToSend = [...userParts, locMsg, mapsMsg];

    appendLog(
      `✉️ Emergency SMS plan: userParts=${userParts.length}, then GPS(2) => total=${messagesToSend.length}`
    );

    if (numberToUse && messagesToSend.length) {
      await sendSmsSequence(numberToUse, messagesToSend);
      await new Promise((r) => setTimeout(r, 600));
    }

    if (numberToUse) {
      appendLog("📞 Initiating emergency call...");
      await dialCall(numberToUse);
    } else {
      appendLog("⚠️ Crash detected but no emergency number set; cannot call.");
    }
  }, [appendLog, clearCrashTimeout, dialCall, sendSmsSequence]);

  const userSaidOk = useCallback(async () => {
    appendLog("✅ User reported OK");
    crashAlertVisibleRef.current = false;
    clearCrashTimeout();
    setCrashPromptVisible(false);

    await AsyncStorage.setItem(STORAGE_KEYS.pendingCall, "0");
    await setCrashInactive();
    await stopCrashNotificationAndService();
  }, [appendLog, clearCrashTimeout]);

  const userSaidNotOk = useCallback(async () => {
    appendLog("🚑 User reported NOT OK");
    setCrashPromptVisible(false);

    await AsyncStorage.setItem(STORAGE_KEYS.pendingCall, "0");
    await setCrashInactive();
    await stopCrashNotificationAndService();

    // User explicitly asked for help → do it now (foreground)
    crashAlertVisibleRef.current = true;
    await triggerEmergencyActions();
  }, [appendLog, triggerEmergencyActions]);

  const armForegroundModalWithRemainingTime = useCallback(
    async (startedAtMs: number) => {
      const elapsed = Date.now() - startedAtMs;
      const remaining = Math.max(0, 10_000 - elapsed);

      crashAlertVisibleRef.current = true;
      setCrashPromptVisible(true);

      clearCrashTimeout();
      crashTimeoutRef.current = setTimeout(() => {
        appendLog("⏰ Crash prompt timed out (resumed); triggering emergency actions.");
        void triggerEmergencyActions();
      }, remaining);
    },
    [appendLog, clearCrashTimeout, triggerEmergencyActions]
  );

  /**
   * Start crash flow.
   */
  const beginCrashFlow = useCallback(() => {
    if (crashAlertVisibleRef.current) return;
    crashAlertVisibleRef.current = true;

    void AsyncStorage.multiSet([
      [STORAGE_KEYS.crashActive, "1"],
      [STORAGE_KEYS.crashStartedAt, String(Date.now())],
      [STORAGE_KEYS.pendingCall, "0"],
    ]);

    if (appStateRef.current !== "active") {
      appendLog(
        "💥 Crash received while backgrounded → showing notification + scheduling escalation."
      );
      void startBackgroundCrashUX();
      return;
    }

    appendLog("💥 Crash received in foreground → showing in-app modal.");
    clearCrashTimeout();
    crashTimeoutRef.current = setTimeout(() => {
      appendLog("⏰ Crash prompt timed out; triggering emergency actions.");
      void triggerEmergencyActions();
    }, 10_000);

    setCrashPromptVisible(true);
  }, [appendLog, clearCrashTimeout, triggerEmergencyActions]);

  const handleIncomingCrashPayload = useCallback(
    async (decodedPayload: string) => {
      if (pilotModeEnabledRef.current) {
        const message = parseCandidateStreamMessage(decodedPayload);

        if (!activeShiftRef.current) {
          appendLog(
            "Pilot mode is enabled but no shift is active; candidate event captured in logs only."
          );
          return;
        }

        switch (message.kind) {
          case "event":
            appendLog(`Pilot candidate event received: seq=${message.payload.seq ?? "unknown"}`);
            await recordPilotEvent(decodedPayload);
            return;
          case "event_meta":
            await patchPilotEventMetadata(decodedPayload);
            return;
          case "window_begin":
            await beginPilotWindow(decodedPayload);
            return;
          case "window_chunk":
          case "legacy_window_chunk":
            await recordPilotWindowChunk(decodedPayload);
            return;
          case "window_end":
          case "legacy_window_end":
            await completePilotWindow(decodedPayload);
            return;
          case "legacy_event":
            appendLog(`Pilot legacy event received: "${decodedPayload}"`);
            await recordPilotEvent(decodedPayload);
            return;
          case "unknown":
            if (currentWindowAssemblyKeyRef.current != null) {
              await recordPilotWindowChunk(decodedPayload);
              return;
            }
            appendLog(`Ignoring unknown pilot CRASH payload: "${decodedPayload}"`);
            return;
        }
      }

      appendLog(`💥 crash detected: "${decodedPayload}"`);
      beginCrashFlow();
    },
    [
      appendLog,
      beginPilotWindow,
      beginCrashFlow,
      completePilotWindow,
      patchPilotEventMetadata,
      recordPilotEvent,
      recordPilotWindowChunk,
    ]
  );

  // Init / cleanup BleManager + AppState resume logic
  useEffect(() => {
    manager.setLogLevel(LogLevel.Verbose);

    const sub = AppState.addEventListener("change", (next) => {
      appStateRef.current = next;

      if (next === "active") {
        void startForegroundLocationWatch();
      } else {
        stopForegroundLocationWatch();
      }

      if (next === "active" && !pilotModeEnabledRef.current) {
        (async () => {
          try {
            // 1) If headless timeout requested a call, do it now (foreground)
            const pending = await AsyncStorage.getItem(STORAGE_KEYS.pendingCall);
            if (pending === "1") {
              await AsyncStorage.setItem(STORAGE_KEYS.pendingCall, "0");
              crashAlertVisibleRef.current = true;
              await triggerEmergencyActions();
              return;
            }

            // 2) If crash is still active, show modal & continue countdown
            const active = await AsyncStorage.getItem(STORAGE_KEYS.crashActive);
            if (active === "1") {
              const startedAtStr = await AsyncStorage.getItem(
                STORAGE_KEYS.crashStartedAt
              );
              const startedAt = Number(startedAtStr ?? "0");
              if (startedAt > 0) {
                await armForegroundModalWithRemainingTime(startedAt);
              }
            }
          } catch {
            // ignore
          }
        })();
      }
    });

    return () => {
      sub.remove();
      manager.destroy();
      stopForegroundLocationWatch();
      if (crashTimeoutRef.current) clearTimeout(crashTimeoutRef.current);
    };
  }, [
    armForegroundModalWithRemainingTime,
    startForegroundLocationWatch,
    stopForegroundLocationWatch,
    triggerEmergencyActions,
  ]);

  // Foreground Notifee action presses -> bridge
  useEffect(() => {
    const unsub = notifee.onForegroundEvent(({ type, detail }) => {
      if (type === EventType.ACTION_PRESS) {
        crashActionFromNotification(detail.pressAction?.id);
      }
    });
    return () => unsub();
  }, []);

  // Bridge notification action IDs into this provider (foreground only)
  useEffect(() => {
    setCrashActionHandler((id) => {
      if (!crashAlertVisibleRef.current) return;

      if (id === "OK") void userSaidOk();
      if (id === "HELP") void userSaidNotOk();
    });

    return () => setCrashActionHandler(null);
  }, [userSaidOk, userSaidNotOk]);

  // Parse battery string (unchanged behavior)
  const parseBatteryStatus = useCallback(
    (payload: string) => {
      const text = payload.trim();
      if (!text) return;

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
    [appendLog, requestAndroidPermissions]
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

        const discovered = await connected.discoverAllServicesAndCharacteristics();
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
        const crashMode =
          crashChar?.isIndicatable
            ? "INDICATE"
            : crashChar?.isNotifiable
            ? "NOTIFY"
            : "NONE";

        if (crashMode === "NONE" || !crashChar) {
          appendLog("⚠️ CRASH characteristic not subscribable (no notify/indicate).");
        } else {
          appendLog(
            `📡 Subscribing to CRASH (${crashMode}): ${svc.uuid} / ${crashChar.uuid}`
          );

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
              crashPayloadChainRef.current = crashPayloadChainRef.current
                .catch(() => undefined)
                .then(async () => {
                  await handleIncomingCrashPayload(decoded);
                })
                .catch((queueError) => {
                  appendLog(
                    `⚠️ Pilot CRASH payload handling failed: ${
                      queueError instanceof Error
                        ? queueError.message
                        : String(queueError)
                    }`
                  );
                });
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

        // Initial BATT read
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
            if (error) appendLog(`⚠️ onDeviceDisconnected error: ${error.message}`);
            else appendLog(`🔌 Device ${dev?.id ?? discovered.id} disconnected`);

            setConnectedDevice(null);
            connectedDeviceRef.current = null;
            setIsCrashDevice(false);
            setLatestStateValue(null);
            setBatteryPercent(null);
            setIsBatteryCharging(false);

            if (!manualDisconnectRef.current && lastDeviceIdRef.current === discovered.id) {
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
      autoReconnectToLastDevice,
      handleIncomingCrashPayload,
      parseBatteryStatus,
      stopScan,
    ]
  );

  const disconnect = useCallback(async () => {
    const current = connectedDeviceRef.current;

    if (!current) {
      appendLog("ℹ️ Disconnect requested, but no device is currently connected.");
      return;
    }

    manualDisconnectRef.current = true;

    try {
      appendLog(`🔌 Disconnect requested for ${current.id}...`);

      disconnectSubRef.current?.remove();
      disconnectSubRef.current = null;

      const stillConnected = await manager.isDeviceConnected(current.id);

      if (!stillConnected) {
        appendLog("ℹ️ Device already disconnected; skipping cancelDeviceConnection.");
      } else {
        appendLog("🔌 Calling cancelDeviceConnection...");
        await manager.cancelDeviceConnection(current.id);
        appendLog("✅ cancelDeviceConnection resolved cleanly.");
      }
    } catch (e: any) {
      appendLog(`❌ Disconnect error (ignored): ${e?.message ?? String(e)}`);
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
    pilotModeEnabled,
    setPilotModeEnabled,
    activeShift,
    completedShiftSummaries,
    unlabeledEventCount: activeShift?.unlabeledEventCount ?? 0,
    startShift,
    endShift,
    finalizeShiftReview,
    labelEvent,
    getShiftById,
    exportShift,
    logLines,
    startScan,
    stopScan,
    connectTo,
    disconnect,
  };

  return (
    <CrashContext.Provider value={value}>
      {children}

      <Modal visible={crashPromptVisible} transparent animationType="fade">
        <ScrollView
          className="flex-1 bg-black/70"
          contentContainerStyle={{
            flexGrow: 1,
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <View className="w-full max-w-[420px] rounded-3xl bg-dark-200 border border-dark-100 p-5">
            <Text className="text-white text-2xl font-extrabold text-center">
              {t("crash.title")}
            </Text>

            <Text className="text-light-200 text-base text-center mt-3">
              {t("crash.message")}
            </Text>

            <View className="gap-3 mt-6">
              <Pressable
                className="w-full min-h-[56px] rounded-2xl px-3 py-3 justify-center bg-emerald-500"
                onPress={() => void userSaidOk()}
              >
                <Text className="text-white text-lg font-extrabold text-center">
                  {t("crash.ok")}
                </Text>
              </Pressable>

              <Pressable
                className="w-full min-h-[56px] rounded-2xl px-3 py-3 justify-center bg-red-600"
                onPress={() => void userSaidNotOk()}
              >
                <Text className="text-white text-lg font-extrabold text-center">
                  {t("crash.help")}
                </Text>
              </Pressable>
            </View>

            <Pressable
              className="mt-4 py-3 items-center justify-center"
              onPress={() => void userSaidOk()}
            >
              <Text className="text-light-300 underline text-center">{t("crash.dismiss")}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </Modal>
    </CrashContext.Provider>
  );
};



