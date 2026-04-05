export type PilotMode = "standard" | "pilot";

export type ShiftStatus = "active" | "ended_pending_review" | "completed";

export type NoCrashSubtype =
  | "hard_brake"
  | "pothole_bump"
  | "curb_hit"
  | "regular_riding_activity"
  | "helmet_handling"
  | "unknown";

export type EventLabel =
  | { kind: "crash" }
  | { kind: "no_crash"; subtype: NoCrashSubtype }
  | { kind: "unsure" };

export type ParsedTriggerInfo = {
  reason: string | null;
  maxG: number | null;
  pCrash: number | null;
  pNonCrash: number | null;
  accelThreshold: number | null;
  gyroThreshold: number | null;
  accelConsecutive: number | null;
  gyroConsecutive: number | null;
  gyroGate: boolean | null;
  triggerAccelG: number | null;
  triggerGyroDps: number | null;
};

export type CandidateEvent = {
  schemaVersion: "candidate_event_v1";
  eventId: string;
  shiftId: string;
  receivedAt: string;
  source: "ble_crash_characteristic";
  rawPayload: string;
  parsedTriggerInfo: ParsedTriggerInfo;
  deviceId: string | null;
  deviceName: string | null;
  latestStateSnapshot: string | null;
  batteryPercentSnapshot: number | null;
  batteryChargingSnapshot: boolean | null;
  appVersion: string | null;
  firmwareVersion: string | null;
  capturedAtUptimeMs: number | null;
  firmwareEventSeq: number | null;
  firmwareModelVersion: string | null;
  firmwareSchemaVersion: string | null;
  triggerAccelG: number | null;
  triggerGyroDps: number | null;
  imuWindow: number[][] | null;
  imuWindowEncoding: string | null;
  imuWindowSamples: number | null;
  imuWindowFeatures: number | null;
  imuWindowComplete: boolean;
  imuWindowChunkCount: number | null;
  imuWindowExpectedChunks: number | null;
  duplicateSuspected: boolean;
  duplicateGroupKey: string | null;
  label: EventLabel | null;
  labelUpdatedAt: string | null;
};

export type ShiftSession = {
  schemaVersion: "shift_session_v1";
  shiftId: string;
  status: ShiftStatus;
  startedAt: string;
  endedAt: string | null;
  reviewedAt: string | null;
  exportedAt: string | null;
  lastExportFileName: string | null;
  riderId: string | null;
  deviceIdAtStart: string | null;
  deviceNameAtStart: string | null;
  appVersion: string | null;
  firmwareVersionAtStart: string | null;
  eventCount: number;
  unlabeledEventCount: number;
  events: CandidateEvent[];
};

export type ShiftSummary = {
  shiftId: string;
  status: ShiftStatus;
  startedAt: string;
  endedAt: string | null;
  eventCount: number;
  unlabeledEventCount: number;
  exportedAt: string | null;
  lastExportFileName: string | null;
};

export type PilotSettings = {
  schemaVersion: "pilot_settings_v1";
  mode: PilotMode;
  exportFormat: "json";
  updatedAt: string;
};

export type ShiftExportPayload = {
  schemaVersion: "pilot_shift_log_v1";
  exportedAt: string;
  app: {
    name: "RideSAFE";
    version: string | null;
  };
  settings: {
    mode: "pilot";
  };
  shift: ShiftSession;
};

export type EventCaptureContext = {
  shiftId: string;
  rawPayload: string;
  receivedAt?: string;
  deviceId: string | null;
  deviceName: string | null;
  latestStateSnapshot: string | null;
  batteryPercentSnapshot: number | null;
  batteryChargingSnapshot: boolean | null;
  appVersion: string | null;
  firmwareVersion: string | null;
};
