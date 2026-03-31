import AsyncStorage from "@react-native-async-storage/async-storage";

import { PilotSettings, ShiftSession, ShiftSummary } from "../types/pilot";

const PILOT_SETTINGS_KEY = "ridesafe_pilot_settings_v1";
const PILOT_ACTIVE_SHIFT_KEY = "ridesafe_pilot_active_shift_id_v1";
const PILOT_SHIFT_INDEX_KEY = "ridesafe_pilot_shift_index_v1";

export const defaultPilotSettings = (): PilotSettings => ({
  schemaVersion: "pilot_settings_v1",
  mode: "standard",
  exportFormat: "json",
  updatedAt: new Date(0).toISOString(),
});

function getShiftStorageKey(shiftId: string): string {
  return `ridesafe_pilot_shift_${shiftId}_v1`;
}

function sortSummaries(summaries: ShiftSummary[]): ShiftSummary[] {
  return [...summaries].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}

function toShiftSummary(shift: ShiftSession): ShiftSummary {
  return {
    shiftId: shift.shiftId,
    status: shift.status,
    startedAt: shift.startedAt,
    endedAt: shift.endedAt,
    eventCount: shift.eventCount,
    unlabeledEventCount: shift.unlabeledEventCount,
    exportedAt: shift.exportedAt,
    lastExportFileName: shift.lastExportFileName,
  };
}

export async function loadPilotSettings(): Promise<PilotSettings> {
  const raw = await AsyncStorage.getItem(PILOT_SETTINGS_KEY);
  if (!raw) return defaultPilotSettings();

  try {
    return {
      ...defaultPilotSettings(),
      ...(JSON.parse(raw) as Partial<PilotSettings>),
    };
  } catch {
    return defaultPilotSettings();
  }
}

export async function savePilotSettings(settings: PilotSettings): Promise<void> {
  await AsyncStorage.setItem(PILOT_SETTINGS_KEY, JSON.stringify(settings));
}

export async function loadActiveShiftId(): Promise<string | null> {
  return AsyncStorage.getItem(PILOT_ACTIVE_SHIFT_KEY);
}

export async function saveActiveShiftId(shiftId: string | null): Promise<void> {
  if (shiftId) {
    await AsyncStorage.setItem(PILOT_ACTIVE_SHIFT_KEY, shiftId);
    return;
  }

  await AsyncStorage.removeItem(PILOT_ACTIVE_SHIFT_KEY);
}

export async function loadShiftIndex(): Promise<ShiftSummary[]> {
  const raw = await AsyncStorage.getItem(PILOT_SHIFT_INDEX_KEY);
  if (!raw) return [];

  try {
    return sortSummaries(JSON.parse(raw) as ShiftSummary[]);
  } catch {
    return [];
  }
}

async function saveShiftIndex(summaries: ShiftSummary[]): Promise<void> {
  await AsyncStorage.setItem(
    PILOT_SHIFT_INDEX_KEY,
    JSON.stringify(sortSummaries(summaries))
  );
}

export async function loadShiftById(shiftId: string): Promise<ShiftSession | null> {
  const raw = await AsyncStorage.getItem(getShiftStorageKey(shiftId));
  if (!raw) return null;

  try {
    return JSON.parse(raw) as ShiftSession;
  } catch {
    return null;
  }
}

export async function saveShift(shift: ShiftSession): Promise<void> {
  await AsyncStorage.setItem(getShiftStorageKey(shift.shiftId), JSON.stringify(shift));

  const summaries = await loadShiftIndex();
  const nextSummary = toShiftSummary(shift);
  const nextSummaries = summaries.filter((item) => item.shiftId !== shift.shiftId);
  nextSummaries.push(nextSummary);

  await saveShiftIndex(nextSummaries);
}
