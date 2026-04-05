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

const DEFAULT_WINDOW_SAMPLES = 128;
const DEFAULT_WINDOW_FEATURES = 6;
const DEFAULT_WINDOW_ENCODING = "i16_le_hex_ax_ay_az_gx_gy_gz";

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
      bytes: number | null;
      chunks: number | null;
      rawPayload: string;
    }
  | {
      kind: "window_chunk";
      seq: number | null;
      index: number | null;
      total: number | null;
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

function firstValue(
  keyValues: Record<string, string>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = keyValues[key];
    if (value != null && value !== "") return value;
  }
  return undefined;
}

function parseStructuredPayload(rawPayload: string): StructuredPayload | null {
  if (!rawPayload.startsWith("CANDIDATE_EVENT|")) return null;

  const keyValues = parseStructuredKeyValues(rawPayload);
  if (!keyValues) return null;

  return {
    version: parseNullableNumber(firstValue(keyValues, ["v"])),
    seq: parseNullableNumber(firstValue(keyValues, ["seq", "s"])),
    uptimeMs: parseNullableNumber(firstValue(keyValues, ["uptime_ms", "u"])),
    maxG: parseNullableNumber(firstValue(keyValues, ["max_g", "g"])),
    triggerAccelG: parseNullableNumber(
      firstValue(keyValues, ["trigger_accel_g", "ta"])
    ),
    triggerGyroDps: parseNullableNumber(
      firstValue(keyValues, ["trigger_gyro_dps", "tg"])
    ),
    pCrash: parseNullableNumber(firstValue(keyValues, ["p_crash", "pc"])),
    pNonCrash: parseNullableNumber(firstValue(keyValues, ["p_non_crash", "pn"])),
    accelThreshold: parseNullableNumber(
      firstValue(keyValues, ["accel_threshold", "at"])
    ),
    gyroThreshold: parseNullableNumber(
      firstValue(keyValues, ["gyro_threshold", "gt"])
    ),
    accelConsecutive: parseNullableNumber(
      firstValue(keyValues, ["accel_consec", "ac"])
    ),
    gyroConsecutive: parseNullableNumber(
      firstValue(keyValues, ["gyro_consec", "gc"])
    ),
    gyroGate: parseBooleanFlag(firstValue(keyValues, ["gyro_gate", "gg"])),
    batterySoc: parseNullableNumber(firstValue(keyValues, ["battery_soc", "bs"])),
    batteryCharging: parseBooleanFlag(
      firstValue(keyValues, ["battery_charging", "bc"])
    ),
    deviceName: firstValue(keyValues, ["device_name", "dn"]) || null,
    firmwareVersion: firstValue(keyValues, ["firmware_version", "fw"]) || null,
    modelVersion: firstValue(keyValues, ["model_version", "mv"]) || null,
    schemaVersion: firstValue(keyValues, ["schema_version", "sv"]) || null,
    windowSamples: parseNullableNumber(
      firstValue(keyValues, ["window_samples", "ws"])
    ),
    windowFeatures: parseNullableNumber(
      firstValue(keyValues, ["window_features", "wf"])
    ),
    windowEncoding: firstValue(keyValues, ["window_encoding", "we"]) || null,
  };
}

function parseCandidateMetaPayload(rawPayload: string): CandidateMetaPayload | null {
  if (!rawPayload.startsWith("CANDIDATE_META|")) return null;

  const keyValues = parseStructuredKeyValues(rawPayload);
  if (!keyValues) return null;

  return {
    seq: parseNullableNumber(firstValue(keyValues, ["seq", "s"])),
    batterySoc: parseNullableNumber(firstValue(keyValues, ["battery_soc", "bs"])),
    batteryCharging: parseBooleanFlag(
      firstValue(keyValues, ["battery_charging", "bc"])
    ),
    firmwareVersion: firstValue(keyValues, ["firmware_version", "fw"]) || null,
    modelVersion: firstValue(keyValues, ["model_version", "mv"]) || null,
    schemaVersion: firstValue(keyValues, ["schema_version", "sv"]) || null,
    windowSamples: parseNullableNumber(
      firstValue(keyValues, ["window_samples", "ws"])
    ),
    windowFeatures: parseNullableNumber(
      firstValue(keyValues, ["window_features", "wf"])
    ),
    windowEncoding: firstValue(keyValues, ["window_encoding", "we"]) || null,
  };
}
export function parseCandidateStreamMessage(
  rawPayload: string
): CandidateStreamMessage {
  const normalizedPayload = rawPayload.trim();

  if (normalizedPayload.startsWith("CANDIDATE_EVENT|")) {
    const payload = parseStructuredPayload(normalizedPayload);
    if (payload) {
      return { kind: "event", payload, rawPayload: normalizedPayload };
    }
    return { kind: "unknown", rawPayload };
  }

  if (normalizedPayload.startsWith("CANDIDATE_META|")) {
    const payload = parseCandidateMetaPayload(normalizedPayload);
    if (payload) {
      return { kind: "event_meta", payload, rawPayload: normalizedPayload };
    }
    return { kind: "unknown", rawPayload };
  }

  if (normalizedPayload.startsWith("WB|")) {
    const parts = normalizedPayload.split("|");
    return {
      kind: "window_begin",
      seq: parseNullableNumber(parts[1]),
      samples: null,
      features: null,
      encoding: null,
      bytes: null,
      chunks: null,
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("WE|")) {
    const parts = normalizedPayload.split("|");
    return {
      kind: "window_end",
      seq: parseNullableNumber(parts[1]),
      chunks: parseNullableNumber(parts[2]),
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("CRASH_BEGIN")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    return {
      kind: "window_begin",
      seq: keyValues ? parseNullableNumber(firstValue(keyValues, ["seq", "s"])) : null,
      samples: DEFAULT_WINDOW_SAMPLES,
      features: DEFAULT_WINDOW_FEATURES,
      encoding: DEFAULT_WINDOW_ENCODING,
      bytes: null,
      chunks: null,
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("CRASH_END")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    return {
      kind: "window_end",
      seq: keyValues ? parseNullableNumber(firstValue(keyValues, ["seq", "s"])) : null,
      chunks: null,
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("WINDOW_BEGIN|")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_begin",
      seq: parseNullableNumber(keyValues.seq),
      samples: parseNullableNumber(keyValues.samples),
      features: parseNullableNumber(keyValues.features),
      encoding: keyValues.encoding || null,
      bytes: parseNullableNumber(keyValues.bytes),
      chunks: parseNullableNumber(keyValues.chunks),
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("WINDOW_CHUNK|")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_chunk",
      seq: parseNullableNumber(keyValues.seq),
      index: parseNullableNumber(keyValues.index),
      total: parseNullableNumber(keyValues.total),
      data: keyValues.data || "",
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("WINDOW_END|")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "window_end",
      seq: parseNullableNumber(keyValues.seq),
      chunks: parseNullableNumber(keyValues.chunks),
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("CANDIDATE_WINDOW|")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "legacy_window_chunk",
      seq: parseNullableNumber(keyValues.seq),
      chunk: parseNullableNumber(keyValues.chunk),
      totalChunks: parseNullableNumber(keyValues.total_chunks),
      encoding: keyValues.encoding || null,
      data: keyValues.data || "",
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("CANDIDATE_WINDOW_END|")) {
    const keyValues = parseStructuredKeyValues(normalizedPayload);
    if (!keyValues) return { kind: "unknown", rawPayload };

    return {
      kind: "legacy_window_end",
      seq: parseNullableNumber(keyValues.seq),
      samples: parseNullableNumber(keyValues.samples),
      features: parseNullableNumber(keyValues.features),
      encoding: keyValues.encoding || null,
      rawPayload: normalizedPayload,
    };
  }

  if (normalizedPayload.startsWith("CRASH DETECTED")) {
    return { kind: "legacy_event", rawPayload: normalizedPayload };
  }

  return { kind: "unknown", rawPayload };
}

export function decodeWindowDumpToSamples(params: {
  dump: string;
  expectedSamples: number | null;
  expectedFeatures: number | null;
}): number[][] | null {
  if (!params.dump) return null;

  const expectedSamples = params.expectedSamples ?? DEFAULT_WINDOW_SAMPLES;
  const expectedFeatures = params.expectedFeatures ?? DEFAULT_WINDOW_FEATURES;
  const lines = params.dump.split(/\r?\n/);
  const sampleMap = new Map<number, number[]>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const match = trimmed.match(
      /^(\d+)\.\,\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),?$/
    );
    if (!match) continue;

    const index = Number(match[1]);
    const values = match.slice(2).map((value) => Number(value));
    if (!Number.isInteger(index) || values.length !== expectedFeatures) {
      continue;
    }

    sampleMap.set(index, values);
  }

  if (sampleMap.size !== expectedSamples) {
    return null;
  }

  const samples: number[][] = [];
  for (let index = 0; index < expectedSamples; index += 1) {
    const row = sampleMap.get(index);
    if (!row || row.length !== expectedFeatures) {
      return null;
    }
    samples.push(row);
  }

  return samples;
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
    imuWindowEncoding: structured?.windowEncoding ?? DEFAULT_WINDOW_ENCODING,
    imuWindowSamples: structured?.windowSamples ?? DEFAULT_WINDOW_SAMPLES,
    imuWindowFeatures: structured?.windowFeatures ?? DEFAULT_WINDOW_FEATURES,
    imuWindowComplete: false,
    imuWindowChunkCount: null,
    imuWindowExpectedChunks: null,
    duplicateSuspected,
    duplicateGroupKey,
    label: null,
    labelUpdatedAt: null,
  };
}




