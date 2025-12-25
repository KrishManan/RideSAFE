// app/index.tsx
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useCrash } from "../providers/CrashProvider";
import { Ionicons } from "@expo/vector-icons";

import notifee, { EventType } from "@notifee/react-native";
import { crashActionFromNotification } from "../providers/crashActionBridge"; // you create this

notifee.onBackgroundEvent(async ({ type, detail }) => {
  if (type === EventType.ACTION_PRESS) {
    crashActionFromNotification(detail.pressAction?.id);
  }
});

export default function HomeScreen() {
  const router = useRouter();
  const {
    connectedDevice,
    isCrashDevice,
    latestStateValue,
    batteryPercent,
    emergencyNumber,
    isBatteryCharging,    // ⬅️ add
  } = useCrash();


  const deviceConnected = !!connectedDevice && isCrashDevice;
  const displayBattery =
    batteryPercent != null ? `${batteryPercent}%` : "—";

  const hasEmergencyNumber = emergencyNumber.trim().length > 0;

  const batteryDisplay =
  batteryPercent != null ? `${batteryPercent}%` : "—";

  const batteryIconName =
  batteryPercent == null
    ? ("battery-dead" as const)
    : batteryPercent >= 80
    ? ("battery-full" as const)
    : batteryPercent >= 40
    ? ("battery-half" as const)
    : ("battery-dead" as const);

  const batteryIcon =
  isBatteryCharging ? ("battery-charging" as const) : batteryIconName;

  const batteryIconColor = isBatteryCharging ? "#22c55e" : "#e5e7eb";

  return (
    <View className="flex-1 bg-dark-100 px-4 pt-12">
      {/* Title bar */}
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white text-center">
          RideSAFE Crash Detection
        </Text>
        <Text className="mt-1 text-xs text-white text-center">
          Monitor your helmet and auto-alert contacts in case of a crash.
        </Text>
      </View>

      {/* Device status card */}
      <View className="mb-4 rounded-2xl bg-card bg-dark-200 border border-slate-800 p-4">
        <View className="flex-row items-center justify-between mb-2">
          <Text className="text-base font-semibold text-white">
            Device Status
          </Text>
          <View
            className={`px-2 py-1 rounded-full ${
              deviceConnected ? "bg-emerald-500/10" : "bg-red-500/10"
            }`}
          >
            <Text
              className={`text-xs font-medium ${
                deviceConnected ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {deviceConnected ? "Connected" : "Not Connected"}
            </Text>
          </View>
        </View>

        <Text className="text-sm text-white mb-1">
          {deviceConnected
            ? `Connected to ${connectedDevice?.name ?? "RideSAFE Device"}`
            : "No RideSAFE device currently connected over Bluetooth."}
        </Text>

        <View className="flex-row items-center mb-3">
          <Text className="text-sm text-white mr-1">Battery:</Text>
          <Ionicons name={batteryIcon} size={18} color={batteryIconColor} />
          <Text className="ml-1 font-semibold text-white">
            {batteryDisplay}
          </Text>
        </View>
        <Pressable
          className="mt-1 self-start rounded-full bg-accent px-4 py-2 active:bg-blue-600"
          onPress={() => router.push("./device")}
        >
          <Text className="text-sm font-semibold text-white">
            {deviceConnected ? "Go to Device Page" : "Connect"}
          </Text>
        </Pressable>
      </View>

      {/* Emergency contact card */}
      <View className="mb-4 rounded-2xl bg-card bg-dark-200 border border-slate-800 p-4">
        <Text className="text-base font-semibold text-white mb-2">
          Emergency Contact
        </Text>

        {hasEmergencyNumber ? (
          <>
            <Text className="text-sm text-white mb-1">
              Current emergency number:
            </Text>
            <Text className="text-lg font-semibold text-white mb-3">
              {emergencyNumber}
            </Text>
            <Pressable
              className="self-start rounded-full border border-accent px-4 py-2 active:bg-accent/10"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white">
                Edit Emergency Contact
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text className="text-sm text-white mb-3">
              No emergency contact set. We’ll use this number if a crash is
              detected and you don’t respond.
            </Text>
            <Pressable
              className="self-start rounded-full bg-darkaccent px-4 py-2 active:bg-darkaccent/90"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white bg-darkaccent">
                Go Set Emergency Contact
              </Text>
            </Pressable>
          </>
        )}
      </View>

      {/* Live acceleration data */}
      <View className="mb-4 rounded-2xl bg-card bg-dark-200 border border-slate-800 p-4">
        <Text className="text-base font-semibold text-white mb-2">
          Live Acceleration Data
        </Text>
        <Text className="text-xs text-white mb-3">
          Showing the latest state payload from your RideSAFE helmet.
        </Text>

        <View className="rounded-xl border border-slate-800 px-3 py-2 bg-dark-200">
          {deviceConnected && latestStateValue ? (
            <ScrollView>
              <Text className="text-lg text-emerald-300 font-semibold text-center">
                {latestStateValue}
              </Text>
            </ScrollView>
          ) : (
            <View className="items-center justify-center">
              <Text className="text-sm text-white text-center">
                No live data available.
                {"\n"}
                Connect a RideSAFE device on the Device tab to see
                real-time acceleration values.
              </Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
