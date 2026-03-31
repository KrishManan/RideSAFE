export function createLocalId(prefix: string): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${timestamp}_${random}`;
}

function normalizeForKey(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, " ");
}

function simpleHash(input: string): string {
  let hash = 0;

  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }

  return hash.toString(16);
}

export function buildDuplicateGroupKey(params: {
  shiftId: string;
  rawPayload: string;
  deviceId: string | null;
  receivedAtIso: string;
  firmwareEventSeq?: number | null;
}): string {
  if (params.firmwareEventSeq != null) {
    const base = [
      params.shiftId,
      params.deviceId ?? "unknown_device",
      String(params.firmwareEventSeq),
    ].join("|");

    return `dup_${simpleHash(base)}`;
  }

  const bucketMs = 5_000;
  const bucket = Math.floor(new Date(params.receivedAtIso).getTime() / bucketMs);
  const base = [
    params.shiftId,
    params.deviceId ?? "unknown_device",
    normalizeForKey(params.rawPayload),
    String(bucket),
  ].join("|");

  return `dup_${simpleHash(base)}`;
}
