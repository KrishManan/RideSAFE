import React from "react";
import { ScrollView, Text, View } from "react-native";

import { useCrash } from "../providers/CrashProvider";

export default function DebugScreen() {
  const {
    logLines,
    connectedDevice,
    isCrashDevice,
    isScanning,
    devices,
    pilotModeEnabled,
    activeShift,
    completedShiftSummaries,
  } = useCrash();

  const deviceStatus = (() => {
    if (!connectedDevice) return "No device connected.";
    if (!isCrashDevice) {
      return `Connected to ${connectedDevice.name ?? "device"} (not a RideSAFE crash device).`;
    }
    return `Connected to ${connectedDevice.name ?? "RideSAFE crash device"}.`;
  })();

  return (
    <View className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-4">
        <Text className="text-2xl font-semibold text-white">Debug Console</Text>
        <Text className="mt-1 text-sm text-light-300">
          Internal logs from the RideSAFE crash engine and pilot-mode storage
          flow.
        </Text>
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-1 text-xs uppercase tracking-wide text-light-300">
          Status
        </Text>
        <Text className="mb-1 text-sm text-white">{deviceStatus}</Text>
        <Text className="text-xs text-light-300">
          Scanning: {isScanning ? "Yes" : "No"} · Known devices:{" "}
          {Object.keys(devices).length}
        </Text>
        <Text className="mt-2 text-xs text-light-300">
          Mode: {pilotModeEnabled ? "Pilot" : "Standard"}
        </Text>
        <Text className="text-xs text-light-300">
          Active shift: {activeShift?.shiftId ?? "None"}
        </Text>
        <Text className="text-xs text-light-300">
          Stored shift summaries: {completedShiftSummaries.length}
        </Text>
      </View>

      <Text className="mb-2 text-xs text-light-200">
        Logs (newest first) — total {logLines.length}
      </Text>

      <View className="flex-1 rounded-2xl border border-dark-100 bg-black">
        <ScrollView className="p-3">
          {logLines.length === 0 ? (
            <Text className="text-xs text-light-300">
              No logs yet. Interact with the app to see BLE, crash, and pilot-mode
              storage activity here.
            </Text>
          ) : (
            logLines.map((line, idx) => (
              <Text
                key={idx}
                className="mb-1 font-mono text-[11px] text-green-400"
              >
                {line}
              </Text>
            ))
          )}
        </ScrollView>
      </View>

      <View className="mt-2">
        <Text className="text-[10px] leading-4 text-light-300">
          Note: Logs are still kept only in memory, but pilot shift data is saved
          in AsyncStorage as it changes.
        </Text>
      </View>
    </View>
  );
}
