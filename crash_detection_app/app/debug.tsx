// app/(tabs)/debug.tsx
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
  } = useCrash();

  const deviceStatus = (() => {
    if (!connectedDevice) return "No device connected.";
    if (!isCrashDevice)
      return `Connected to ${connectedDevice.name ?? "device"} (not a RideSAFE crash device).`;
    return `Connected to ${connectedDevice.name ?? "RideSAFE crash device"}.`;
  })();

  return (
    <View className="flex-1 bg-dark-100 pt-10 px-4">
      {/* Header */}
      <View className="mb-4">
        <Text className="text-white text-2xl font-semibold">
          Debug Console
        </Text>
        <Text className="text-light-300 text-sm mt-1">
          Internal logs from the RideSAFE crash detection engine. This page is
          for development and troubleshooting only.
        </Text>
      </View>

      {/* Status summary */}
      <View className="mb-4 rounded-2xl bg-dark-200 px-4 py-3 border border-dark-100">
        <Text className="text-xs text-light-300 uppercase tracking-wide mb-1">
          Status
        </Text>
        <Text className="text-white text-sm mb-1">{deviceStatus}</Text>
        <Text className="text-light-300 text-xs">
          Scanning: {isScanning ? "Yes" : "No"} · Known devices:{" "}
          {Object.keys(devices).length}
        </Text>
      </View>

      {/* Logs */}
      <Text className="text-light-200 text-xs mb-2">
        Logs (newest first) — total {logLines.length}
      </Text>

      <View className="flex-1 rounded-2xl bg-black border border-dark-100">
        <ScrollView className="p-3">
          {logLines.length === 0 ? (
            <Text className="text-light-300 text-xs">
              No logs yet. Interact with the app (scan, connect, trigger a
              crash event) to see debug output here.
            </Text>
          ) : (
            logLines.map((line, idx) => (
              <Text
                key={idx}
                className="text-[11px] text-green-400 mb-1 font-mono"
              >
                {line}
              </Text>
            ))
          )}
        </ScrollView>
      </View>

      {/* Tiny footer note */}
      <View className="mt-2">
        <Text className="text-[10px] text-light-300 leading-4">
          Note: Logs are kept only in memory and reset when the app reloads or
          the provider unmounts.
        </Text>
      </View>
    </View>
  );
}
