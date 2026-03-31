import { Ionicons } from "@expo/vector-icons";
import notifee, { EventType } from "@notifee/react-native";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { crashActionFromNotification } from "../providers/crashActionBridge";
import { useCrash } from "../providers/CrashProvider";

function formatNoCrashSubtype(subtype: string): string {
  switch (subtype) {
    case "regular_riding_activity":
      return "Regular Riding Activity";
    case "helmet_handling":
      return "Handling the Helmet";
    default:
      return subtype
        .replace(/_/g, " ")
        .replace(/\b\w/g, (char) => char.toUpperCase());
  }
}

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
    isBatteryCharging,
    pilotModeEnabled,
    activeShift,
    unlabeledEventCount,
    startShift,
    endShift,
  } = useCrash();

  const deviceConnected = !!connectedDevice && isCrashDevice;
  const hasEmergencyNumber = emergencyNumber.trim().length > 0;

  const batteryDisplay = batteryPercent != null ? `${batteryPercent}%` : "—";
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
  const recentCandidateEvents = activeShift
    ? [...activeShift.events]
        .sort(
          (a, b) =>
            new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
        )
        .slice(0, 3)
    : [];

  const handleStartShift = async () => {
    const shift = await startShift();
    if (shift) {
      router.push({
        pathname: "./pilot-review",
        params: { shiftId: shift.shiftId },
      });
    }
  };

  const handleEndShift = async () => {
    const shift = await endShift();
    if (shift) {
      router.push({
        pathname: "./pilot-review",
        params: { shiftId: shift.shiftId },
      });
    }
  };

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-12">
      <View className="mb-6">
        <Text className="text-center text-2xl font-semibold text-white">
          RideSAFE Crash Detection
        </Text>
        <Text className="mt-1 text-center text-xs text-white">
          {pilotModeEnabled
            ? "Pilot mode is active. Collect candidate events, review them, and export structured shift logs."
            : "Monitor your helmet and auto-alert contacts in case of a crash."}
        </Text>
      </View>

      {pilotModeEnabled && (
        <View className="mb-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <Text className="text-base font-semibold text-white">Pilot Mode</Text>
          <Text className="mt-2 text-sm text-light-200">
            Emergency escalation is disabled while pilot mode is enabled. Start a
            shift to record candidate events locally.
          </Text>
          <Text className="mt-3 text-sm text-light-100">
            Shift: {activeShift ? "Active" : "Not started"}
          </Text>
          <Text className="text-sm text-light-100">
            Unlabeled events: {activeShift ? unlabeledEventCount : 0}
          </Text>

          <View className="mt-4 flex-row flex-wrap gap-3">
            <Pressable
              className={`rounded-full px-4 py-3 ${
                activeShift || !deviceConnected ? "bg-dark-100/60" : "bg-accent"
              }`}
              disabled={!!activeShift || !deviceConnected}
              onPress={() => void handleStartShift()}
            >
              <Text className="text-sm font-semibold text-white">Start Shift</Text>
            </Pressable>

            <Pressable
              className={`rounded-full px-4 py-3 ${
                activeShift ? "bg-red-600/90" : "bg-dark-100/60"
              }`}
              disabled={!activeShift}
              onPress={() => void handleEndShift()}
            >
              <Text className="text-sm font-semibold text-white">End Shift</Text>
            </Pressable>

            <Pressable
              className="rounded-full border border-accent px-4 py-3"
              onPress={() =>
                activeShift
                  ? router.push({
                      pathname: "./pilot-review",
                      params: { shiftId: activeShift.shiftId },
                    })
                  : router.push("./pilot-shifts")
              }
            >
              <Text className="text-sm font-semibold text-white">
                {activeShift ? "Review Active Shift" : "Shift History"}
              </Text>
            </Pressable>
          </View>

          {!deviceConnected && (
            <Text className="mt-3 text-xs text-amber-200">
              Connect a RideSAFE crash device before starting a pilot shift.
            </Text>
          )}

          {activeShift && (
            <View className="mt-4 rounded-2xl border border-dark-100 bg-dark-200/60 p-4">
              <Text className="text-sm font-semibold text-white">
                Recent Candidate Events
              </Text>
              {recentCandidateEvents.length === 0 ? (
                <Text className="mt-2 text-sm text-light-300">
                  No candidate events captured yet for this shift.
                </Text>
              ) : (
                recentCandidateEvents.map((event) => (
                  <View
                    key={event.eventId}
                    className="mt-3 rounded-xl border border-dark-100 bg-black/20 p-3"
                  >
                    <Text className="text-sm font-semibold text-white">
                      {new Date(event.receivedAt).toLocaleString()}
                    </Text>
                    <Text className="mt-1 text-sm text-emerald-300">
                      Max acceleration:{" "}
                      {event.parsedTriggerInfo.maxG != null
                        ? `${event.parsedTriggerInfo.maxG.toFixed(2)} g`
                        : "Unavailable"}
                    </Text>
                    <Text className="mt-1 text-xs text-light-300">
                      {event.label
                        ? event.label.kind === "no_crash"
                          ? `No Crash - ${formatNoCrashSubtype(event.label.subtype)}`
                          : event.label.kind === "crash"
                          ? "Crash"
                          : "Unsure"
                        : "Unlabeled"}
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}
        </View>
      )}

      <View className="mb-4 rounded-2xl border border-slate-800 bg-dark-200 p-4">
        <View className="mb-2 flex-row items-center justify-between">
          <Text className="text-base font-semibold text-white">Device Status</Text>
          <View
            className={`rounded-full px-2 py-1 ${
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

        <Text className="mb-1 text-sm text-white">
          {deviceConnected
            ? `Connected to ${connectedDevice?.name ?? "RideSAFE Device"}`
            : "No RideSAFE device currently connected over Bluetooth."}
        </Text>

        <View className="mb-3 flex-row items-center">
          <Text className="mr-1 text-sm text-white">Battery:</Text>
          <Ionicons name={batteryIcon} size={18} color={batteryIconColor} />
          <Text className="ml-1 font-semibold text-white">{batteryDisplay}</Text>
        </View>

        <Pressable
          className="mt-1 self-start rounded-full bg-accent px-4 py-2"
          onPress={() => router.push("./device")}
        >
          <Text className="text-sm font-semibold text-white">
            {deviceConnected ? "Go to Device Page" : "Connect"}
          </Text>
        </Pressable>
      </View>

      <View className="mb-4 rounded-2xl border border-slate-800 bg-dark-200 p-4">
        <Text className="mb-2 text-base font-semibold text-white">
          Emergency Contact
        </Text>

        {hasEmergencyNumber ? (
          <>
            <Text className="mb-1 text-sm text-white">Current emergency number:</Text>
            <Text className="mb-3 text-lg font-semibold text-white">
              {emergencyNumber}
            </Text>
            <Pressable
              className="self-start rounded-full border border-accent px-4 py-2"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white">
                Edit Operating Mode / Emergency Settings
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text className="mb-3 text-sm text-white">
              No emergency contact set. Configure it on the Emergency tab for
              standard mode.
            </Text>
            <Pressable
              className="self-start rounded-full bg-darkaccent px-4 py-2"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white">
                Open Emergency Settings
              </Text>
            </Pressable>
          </>
        )}
      </View>

      <View className="mb-6 rounded-2xl border border-slate-800 bg-dark-200 p-4">
        <Text className="mb-2 text-base font-semibold text-white">
          Live Acceleration Data
        </Text>
        <Text className="mb-3 text-xs text-white">
          Showing the latest state payload from your RideSAFE helmet.
        </Text>

        <View className="rounded-xl border border-slate-800 bg-dark-200 px-3 py-2">
          {deviceConnected && latestStateValue ? (
            <Text className="text-center text-lg font-semibold text-emerald-300">
              {latestStateValue}
            </Text>
          ) : (
            <View className="items-center justify-center">
              <Text className="text-center text-sm text-white">
                No live data available.
                {"\n"}
                Connect a RideSAFE device on the Device tab to see real-time
                acceleration values.
              </Text>
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}
