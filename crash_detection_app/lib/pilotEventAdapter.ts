import { Buffer } from "buffer";

import { CandidateEvent, EventCaptureContext, ParsedTriggerInfo } from "../types/pilot";
import { buildDuplicateGroupKey, createLocalId } from "./pilotIds";

type StructuredPayload = {
  version: number | null;
  seq: number | null;
  uptimeMs: number | null;
  maxG: number | null;
  triggerAccelG: number | null;
  triggerGyroDps: number | null;
  pCrash: number | null;
  pNonCrash: number | null;
  accelThreshold: number | null;
  gyroThreshold: number | null;
  accelConsecutive: number | null;
  gyroConsecutive: number | null;
  gyroGate: boolean | null;
  batterySoc: number | null;
  batteryCharging: boolean | null;
  deviceName: string | null;
  firmwareVersion: string | null;
  modelVersion: string | null;
  schemaVersion: string | null;
  windowSamples: number | null;
  windowFeatures: number | null;
  windowEncoding: string | null;
};

export type CandidateMetaPayload = {
  seq: number | null;
  batterySoc: number | null;
  batteryCharging: boolean | null;
  firmwareVersion: string | null;
  modelVersion: string | null;
  schemaVersion: string | null;
  windowSamples: number | null;
  windowFeatures: number | null;
  windowEncoding: string | null;
};

export type CandidateStreamMessage =
  | {
      kind: "event";
      payload: StructuredPayload;
      rawPayload: string;
    }
  | {
      kind: "event_meta";
      payload: CandidateMetaPayload;
      rawPayload: string;
    }
  | {
      kind: "window_begin";
      seq: number | null;
      samples: number | null;
      features: number | null;
      encoding: string | null;
      rawPayload: string;
    }
  | {
      kind: "window_chunk";
      seq: number | null;
      index: number | null;
      data: string;
      rawPayload: string;
    }
  | {
      kind: "window_end";
      seq: number | null;
      chunks: number | null;
      rawPayload: string;
    }
  | {
      kind: "legacy_window_chunk";
      seq: number | null;
      chunk: number | null;
      totalChunks: number | null;
      encoding: string | null;
      data: string;
      rawPayload: string;
    }
  | {
      kind: "legacy_window_end";
      seq: number | null;
      samples: number | null;
      features: number | null;
      encoding: string | null;
      rawPayload: string;
    }
  | {
      kind: "legacy_event";
      rawPayload: string;
    }
  | {
      kind: "unknown";
      rawPayload: string;
    };

function parseNumber(pattern: RegExp, rawPayload: string): number | null {
  const match = rawPayload.match(pattern);
  if (!match?.[1]) return null;

  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseStructuredKeyValues(rawPayload: string): Record<string, string> | null {
  const prefixIndex = rawPayload.indexOf("|");
  if (prefixIndex === -1) return null;

  const parts = rawPayload.split("|").slice(1);
  const entries = parts
    .map((part) => {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex === -1) return null;

      return [
        part.slice(0, separatorIndex).trim(),
        part.slice(separatorIndex + 1).trim(),
      ] as const;
    })
    .filter((entry): entry is readonly [string, string] => !!entry);

  return Object.fromEntries(entries);
}

function parseNullableNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBooleanFlag(value: string | undefined): boolean | null {
  if (value == null || value === "") return null;
  if (value === "1") return true;
  if (value === "0") return false;
  return null;
}

function parseStructuredPayload(rawPayload: string): StructuredPayload | null {
  if (!rawPayload.startsWith("CANDIDATE_EVENT|")) return null;

  const keyValues = parseStructuredKeyValues(rawPayload);
  if (!keyValues) return null;

  return {
    version: parseNullableNumber(keyValues.v),
    seq: parseNullableNumber(keyValues.seq),
    uptimeMs: parseNullableNumber(keyValues.uptime_ms),
    maxG: parseNullableNumber(keyValues.max_g),
    triggerAccelG: parseNullableNumber(keyValues.trigger_accel_g),
    triggerGyroDps: parseNullableNumber(keyValues.trigger_gyro_dps),
    pCrash: parseNullableNumber(keyValues.p_crash),
    pNonCrash: parseNullableNumber(keyValues.p_non_crash),
    accelThreshold: parseNullableNumber(keyValues.accel_threshold),
    gyroThreshold: parseNullableNumber(keyValues.gyro_threshold),
    accelConsecutive: parseNullableNumber(keyValues.accel_consec),
    gyroConsecutive: parseNullableNumber(keyValues.gyro_consec),
    gyroGate: parseBooleanFlag(keyValues.gyro_gate),
    batterySoc: parseNullableNumber(keyValues.battery_soc),
    batteryCharging: parseBooleanFlag(keyValues.battery_charging),
    deviceName: keyValues.device_name || null,
    firmwareVersion: keyValues.firmware_version || null,
    modelVersion: keyValues.model_version || null,
    schemaVersion: keyValues.schema_version || null,
    windowSamples: parseNullableNumber(keyValues.window_samples),
    windowFeatures: parseNullableNumber(keyValues.window_features),
    windowEncoding: keyValues.window_encoding || null,
  };
}

function parseCandidateMetaPayload(rawPayload: string): CandidateMetaPayload | null {
  if (!rawPayload.startsWith("CANDIDATE_META|")) return null;

  const keyValues = parseStructuredKeyValues(rawPayload);
  if (!keyValues) return null;

  return {
    seq: parseNullableNumber(keyValues.seq),
    batterySoc: parseNullableNumber(keyValues.battery_soc),
    batteryCharging: parseBooleanFlag(keyValues.battery_charging),
    firmwareVersion: keyValues.firmware_version || null,
    modelVersion: keyValues.model_version || null,
    schemaVersion: keyValues.schema_version || null,
    windowSamples: parseNullableNumber(keyValues.window_samples),
    windowFeatures: parseNullableNumber(keyValues.window_features),
    windowEncoding: keyValues.window_encoding || null,
  };
}
export function parseCandidateStreamMessage(
  rawPayload: string
): CandidateStreamMessage {
  if (rawPayload.startsWith("CANDIDATE_EVENT|")) {
    const payload = parseStructuredPayload(rawPayload);
    if (payload) {
      return { kind: "event", payload, rawPayload };
    }
    return { kind: "unknown", rawPayload };
  }

  if (rawPayload.startsWith("CANDIDATE_META|")) {
    const payload = parseCandidateMetaPayload(rawPayload);
    if (payload) {
      return { kind: "event_meta", payload, rawPayload };
    }
    return { kind: "unknown", rawPayload };
  }

  if (rawPayload.startsWith("WB|")) {
    const parts = rawPayload.split("|");
    return {
      kind: "window_begin",
      seq: parseNullableNumber(parts[1]),
      samples: null,
      features: null,
      encoding: null,
      rawPayload,
    };
  }

  if (rawPayload.startsWith("WE|")) {
    const parts = rawPayload.split("|");
    return {
      kind: "window_end",
      seq: parseNullableNumber(parts[1]),
      chunks: parseNullableNumber(parts[2]),
      rawPayload,
    };
  }

  if (rawPayload.startsWith("WINDOW_BEGIN|")) {
    const keyValues = parseStructuredKeyValues(rawPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_begin",
      seq: parseNullableNumber(keyValues.seq),
      samples: parseNullableNumber(keyValues.samples),
      features: parseNullableNumber(keyValues.features),
      encoding: keyValues.encoding || null,
      rawPayload,
    };
  }

  if (rawPayload.startsWith("WINDOW_CHUNK|")) {
    const keyValues = parseStructuredKeyValues(rawPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_chunk",
      seq: parseNullableNumber(keyValues.seq),
      index: parseNullableNumber(keyValues.index),
      data: keyValues.data || "",
      rawPayload,
    };
  }

  if (rawPayload.startsWith("WINDOW_END|")) {
    const keyValues = parseStructuredKeyValues(rawPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_end",
      seq: parseNullableNumber(keyValues.seq),
      chunks: parseNullableNumber(keyValues.chunks),
      rawPayload,
    };
  }

  if (rawPayload.startsWith("CANDIDATE_WINDOW|")) {
    const keyValues = parseStructuredKeyValues(rawPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "legacy_window_chunk",
      seq: parseNullableNumber(keyValues.seq),
      chunk: parseNullableNumber(keyValues.chunk),
      totalChunks: parseNullableNumber(keyValues.total_chunks),
      encoding: keyValues.encoding || null,
      data: keyValues.data || "",
      rawPayload,
    };
  }

  if (rawPayload.startsWith("CANDIDATE_WINDOW_END|")) {
    const keyValues = parseStructuredKeyValues(rawPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "legacy_window_end",
      seq: parseNullableNumber(keyValues.seq),
      samples: parseNullableNumber(keyValues.samples),
      features: parseNullableNumber(keyValues.features),
      encoding: keyValues.encoding || null,
      rawPayload,
    };
  }

  if (rawPayload.startsWith("CRASH DETECTED")) {
    return { kind: "legacy_event", rawPayload };
  }

  return { kind: "unknown", rawPayload };
}

export function decodeWindowHexToSamples(params: {
  hex: string;
  expectedSamples: number | null;
  expectedFeatures: number | null;
}): number[][] | null {
  if (!params.hex || params.hex.length % 2 !== 0) return null;

  try {
    const buffer = Buffer.from(params.hex, "hex");
    if (buffer.length % 2 !== 0) return null;

    const values: number[] = [];
    for (let offset = 0; offset < buffer.length; offset += 2) {
      values.push(buffer.readInt16LE(offset));
    }

    const featureCount = params.expectedFeatures ?? 6;
    if (featureCount <= 0 || values.length % featureCount !== 0) {
      return null;
    }

    const samples: number[][] = [];
    for (let index = 0; index < values.length; index += featureCount) {
      samples.push(values.slice(index, index + featureCount));
    }

    if (params.expectedSamples != null && samples.length != params.expectedSamples) {
      return null;
    }

    return samples;
  } catch {
    return null;
  }
}

export function parseTriggerInfo(rawPayload: string): ParsedTriggerInfo {
  const structured = parseStructuredPayload(rawPayload);
  if (structured) {
    return {
      reason: "candidate_event",
      maxG: structured.maxG,
      pCrash: structured.pCrash,
      pNonCrash: structured.pNonCrash,
      accelThreshold: structured.accelThreshold,
      gyroThreshold: structured.gyroThreshold,
      accelConsecutive: structured.accelConsecutive,
      gyroConsecutive: structured.gyroConsecutive,
      gyroGate: structured.gyroGate,
      triggerAccelG: structured.triggerAccelG,
      triggerGyroDps: structured.triggerGyroDps,
    };
  }

  const reasonMatch = rawPayload.match(/REASON:\s*([^:]+?)(?:\s+INFO:|$)/i);
  const gyroGateMatch = rawPayload.match(/GATE\s*=\s*([01])/i);

  return {
    reason: reasonMatch?.[1]?.trim() ?? null,
    maxG: parseNumber(/MAX_G:\s*([0-9.]+)/i, rawPayload),
    pCrash: parseNumber(/P\(C\)\s*=\s*([0-9.]+)/i, rawPayload),
    pNonCrash: parseNumber(/P\(NC\)\s*=\s*([0-9.]+)/i, rawPayload),
    accelThreshold: parseNumber(/AT\s*=\s*([0-9.]+)/i, rawPayload),
    gyroThreshold: parseNumber(/GT\s*=\s*([0-9.]+)/i, rawPayload),
    accelConsecutive: parseNumber(/AN\s*=\s*([0-9.]+)/i, rawPayload),
    gyroConsecutive: parseNumber(/GN\s*=\s*([0-9.]+)/i, rawPayload),
    gyroGate:
      gyroGateMatch?.[1] != null ? gyroGateMatch[1] === "1" : null,
    triggerAccelG: null,
    triggerGyroDps: null,
  };
}

export function createCandidateEvent(
  context: EventCaptureContext,
  existingEvents: CandidateEvent[]
): CandidateEvent {
  const receivedAt = context.receivedAt ?? new Date().toISOString();
  const structured = parseStructuredPayload(context.rawPayload);
  const parsedTriggerInfo = parseTriggerInfo(context.rawPayload);
  const firmwareVersion = structured?.firmwareVersion ?? context.firmwareVersion;
  const deviceName = structured?.deviceName ?? context.deviceName;
  const duplicateGroupKey = buildDuplicateGroupKey({
    shiftId: context.shiftId,
    rawPayload: context.rawPayload,
    deviceId: context.deviceId,
    receivedAtIso: receivedAt,
    firmwareEventSeq: structured?.seq,
  });

  const duplicateSuspected = existingEvents.some(
    (event) => event.duplicateGroupKey === duplicateGroupKey
  );

  return {
    schemaVersion: "candidate_event_v1",
    eventId: createLocalId("event"),
    shiftId: context.shiftId,
    receivedAt,
    source: "ble_crash_characteristic",
    rawPayload: context.rawPayload,
    parsedTriggerInfo,
    deviceId: context.deviceId,
    deviceName,
    latestStateSnapshot: context.latestStateSnapshot,
    batteryPercentSnapshot: structured?.batterySoc ?? context.batteryPercentSnapshot,
    batteryChargingSnapshot:
      structured?.batteryCharging ?? context.batteryChargingSnapshot,
    appVersion: context.appVersion,
    firmwareVersion,
    capturedAtUptimeMs: structured?.uptimeMs ?? null,
    firmwareEventSeq: structured?.seq ?? null,
    firmwareModelVersion: structured?.modelVersion ?? null,
    firmwareSchemaVersion: structured?.schemaVersion ?? null,
    triggerAccelG: parsedTriggerInfo.triggerAccelG,
    triggerGyroDps: parsedTriggerInfo.triggerGyroDps,
    imuWindow: null,
    imuWindowEncoding: structured?.windowEncoding ?? null,
    imuWindowSamples: structured?.windowSamples ?? null,
    imuWindowFeatures: structured?.windowFeatures ?? null,
    imuWindowComplete: false,
    duplicateSuspected,
    duplicateGroupKey,
    label: null,
    labelUpdatedAt: null,
  };
}




