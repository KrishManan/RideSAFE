import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { ShiftExportPayload, ShiftSession } from "../types/pilot";

type ExportResult = {
  exportedAt: string;
  fileUri: string;
  fileName: string;
};

function sanitizeTimestamp(value: string): string {
  return value.replace(/[:.]/g, "-");
}

export function buildShiftExportPayload(params: {
  shift: ShiftSession;
  appVersion: string | null;
}): ShiftExportPayload {
  return {
    schemaVersion: "pilot_shift_log_v1",
    exportedAt: new Date().toISOString(),
    app: {
      name: "RideSAFE",
      version: params.appVersion,
    },
    settings: {
      mode: "pilot",
    },
    shift: params.shift,
  };
}

export async function exportShiftAsJson(params: {
  shift: ShiftSession;
  appVersion: string | null;
}): Promise<ExportResult> {
  const payload = buildShiftExportPayload(params);
  const baseDir = FileSystem.documentDirectory;

  if (!baseDir) {
    throw new Error("File export is unavailable on this device.");
  }

  const exportsDir = `${baseDir}pilot-exports/`;
  await FileSystem.makeDirectoryAsync(exportsDir, { intermediates: true });

  const safeStartedAt = sanitizeTimestamp(params.shift.startedAt);
  const fileName = `ridesafe_shift_${safeStartedAt}_${params.shift.shiftId}.json`;
  const fileUri = `${exportsDir}${fileName}`;
  const json = JSON.stringify(payload, null, 2);

  await FileSystem.writeAsStringAsync(fileUri, json, {
    encoding: FileSystem.EncodingType.UTF8,
  });

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(fileUri, {
      mimeType: "application/json",
      dialogTitle: "Export RideSAFE shift log",
      UTI: "public.json",
    });
  }

  return {
    exportedAt: payload.exportedAt,
    fileUri,
    fileName,
  };
}
