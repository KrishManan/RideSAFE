import React from "react";
import {
  Platform,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";

import { useCrash } from "../providers/CrashProvider";

export default function EmergencyScreen() {
  const {
    emergencyNumber,
    emergencyMessage,
    setEmergencyNumber,
    setEmergencyMessage,
    connectedDevice,
    isCrashDevice,
    pilotModeEnabled,
    setPilotModeEnabled,
    activeShift,
  } = useCrash();

  const deviceStatusText = (() => {
    if (!connectedDevice) return "No RideSAFE device connected.";
    if (!isCrashDevice) {
      return `Connected to ${connectedDevice.name ?? "device"}, but it is not a RideSAFE crash device.`;
    }
    return `Connected to ${connectedDevice.name ?? "RideSAFE device"}.`;
  })();

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">
          Operating Mode
        </Text>
        <Text className="mt-2 text-sm text-light-300">
          Use standard mode for the current emergency-confirmation flow, or pilot
          mode for shift-based data collection and review.
        </Text>
      </View>

      <View className="mb-6 rounded-2xl border border-dark-100 bg-dark-200 p-4">
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-4">
            <Text className="text-base font-semibold text-white">Pilot Mode</Text>
            <Text className="mt-1 text-sm text-light-300">
              Disable emergency escalation and collect candidate events into
              labeled shift logs.
            </Text>
          </View>

          <Switch
            value={pilotModeEnabled}
            disabled={!!activeShift}
            onValueChange={(value) => void setPilotModeEnabled(value)}
            trackColor={{ false: "#475569", true: "#22c55e" }}
            thumbColor="#f8fafc"
          />
        </View>

        <Text className="mt-3 text-sm text-light-100">
          Current mode: {pilotModeEnabled ? "Pilot" : "Standard"}
        </Text>

        {pilotModeEnabled && (
          <View className="mt-3 rounded-xl bg-emerald-500/10 p-3">
            <Text className="text-sm text-emerald-200">
              Pilot mode is active. Incoming crash indications will be cataloged
              during an active shift and will not trigger SMS or calling.
            </Text>
          </View>
        )}

        {activeShift && (
          <Text className="mt-3 text-xs text-amber-200">
            Pilot mode stays locked while a shift is active.
          </Text>
        )}
      </View>

      <View className="mb-6 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-1 text-xs uppercase tracking-wide text-light-300">
          Device Status
        </Text>
        <Text className="text-sm text-white">{deviceStatusText}</Text>
      </View>

      <View
        className={`mb-6 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <Text className="mb-2 text-base font-medium text-white">
          Emergency Phone Number
        </Text>
        <Text className="mb-2 text-xs text-light-300">
          This number is used in standard mode if you do not respond to the crash
          alert in time.
        </Text>

        <TextInput
          className="rounded-xl border border-dark-100 bg-dark-200 px-3 py-2 text-white"
          placeholder="Enter emergency phone number"
          placeholderTextColor="#9CA4AB"
          keyboardType="phone-pad"
          value={emergencyNumber}
          onChangeText={setEmergencyNumber}
        />

        <Text className="mt-1 text-xs text-light-300">
          Include country code if needed (e.g. +86..., +1...).
        </Text>
      </View>

      <View
        className={`mb-8 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <Text className="mb-2 text-base font-medium text-white">
          Emergency SMS Message
        </Text>
        <Text className="mb-2 text-xs text-light-300">
          This text is pre-filled for emergency outreach in standard mode.
        </Text>

        <TextInput
          className="min-h-[120px] rounded-xl border border-dark-100 bg-dark-200 px-3 py-2 text-white"
          placeholder="Type the message to send in an emergency..."
          placeholderTextColor="#9CA4AB"
          value={emergencyMessage}
          onChangeText={setEmergencyMessage}
          multiline
          textAlignVertical="top"
        />

        <Text className="mt-1 text-xs text-light-300">
          {`Length: ${emergencyMessage.length} characters`}
        </Text>
      </View>

      <View className="mb-10">
        <Text className="text-[11px] leading-4 text-light-300">
          Standard mode keeps the current crash confirmation, SMS, and calling
          behavior. Pilot mode keeps everything local-first for later review and
          JSON export.
        </Text>
        {Platform.OS === "android" && (
          <Text className="mt-1 text-[11px] leading-4 text-light-300">
            Make sure this app has Bluetooth, phone, and SMS permissions in system
            settings when testing standard mode.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
