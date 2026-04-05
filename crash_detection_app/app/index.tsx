import { Ionicons } from "@expo/vector-icons";
import notifee, { EventType } from "@notifee/react-native";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useUiLanguage } from "../lib/uiLanguage";
import { crashActionFromNotification } from "../providers/crashActionBridge";
import { useCrash } from "../providers/CrashProvider";

function formatNoCrashSubtype(subtype: string, t: (key: string) => string): string {
  switch (subtype) {
    case "regular_riding_activity":
      return t("label.regularRiding");
    case "helmet_handling":
      return t("label.helmetHandling");
    case "hard_brake":
      return t("label.hardBrake");
    case "pothole_bump":
      return t("label.potholeBump");
    case "curb_hit":
      return t("label.curbHit");
    default:
      return t("label.unknown");
  }
}

notifee.onBackgroundEvent(async ({ type, detail }) => {
  if (type === EventType.ACTION_PRESS) {
    crashActionFromNotification(detail.pressAction?.id);
  }
});

export default function HomeScreen() {
  const router = useRouter();
  const { t } = useUiLanguage();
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
          {t("home.title")}
        </Text>
        <Text className="mt-1 text-center text-xs text-white">
          {pilotModeEnabled ? t("home.subtitle.pilot") : t("home.subtitle.standard")}
        </Text>
      </View>

      {pilotModeEnabled && (
        <View className="mb-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <Text className="text-base font-semibold text-white">
            {t("home.pilotMode")}
          </Text>
          <Text className="mt-2 text-sm text-light-200">
            {t("home.pilotDescription")}
          </Text>
          <Text className="mt-3 text-sm text-light-100">
            {t("home.shift")}:{" "}
            {activeShift ? t("home.shift.active") : t("home.shift.notStarted")}
          </Text>
          <Text className="text-sm text-light-100">
            {t("home.unlabeledEvents")}: {activeShift ? unlabeledEventCount : 0}
          </Text>

          <View className="mt-4 flex-row flex-wrap gap-3">
            <Pressable
              className={`rounded-full px-4 py-3 ${
                activeShift || !deviceConnected ? "bg-dark-100/60" : "bg-accent"
              }`}
              disabled={!!activeShift || !deviceConnected}
              onPress={() => void handleStartShift()}
            >
              <Text className="text-sm font-semibold text-white">
                {t("home.startShift")}
              </Text>
            </Pressable>

            <Pressable
              className={`rounded-full px-4 py-3 ${
                activeShift ? "bg-red-600/90" : "bg-dark-100/60"
              }`}
              disabled={!activeShift}
              onPress={() => void handleEndShift()}
            >
              <Text className="text-sm font-semibold text-white">
                {t("home.endShift")}
              </Text>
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
                {activeShift ? t("home.reviewActiveShift") : t("home.shiftHistory")}
              </Text>
            </Pressable>
          </View>

          {!deviceConnected && (
            <Text className="mt-3 text-xs text-amber-200">
              {t("home.connectDeviceBeforeShift")}
            </Text>
          )}

          {activeShift && (
            <View className="mt-4 rounded-2xl border border-dark-100 bg-dark-200/60 p-4">
              <Text className="text-sm font-semibold text-white">
                {t("home.recentCandidateEvents")}
              </Text>
              {recentCandidateEvents.length === 0 ? (
                <Text className="mt-2 text-sm text-light-300">
                  {t("home.noCandidateEvents")}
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
                      {t("home.maxAcceleration")}:{" "}
                      {event.parsedTriggerInfo.maxG != null
                        ? `${event.parsedTriggerInfo.maxG.toFixed(2)} g`
                        : t("home.unavailable")}
                    </Text>
                    <Text className="mt-1 text-xs text-light-300">
                      {event.label
                        ? event.label.kind === "no_crash"
                          ? t("event.label.noCrash", {
                              subtype: formatNoCrashSubtype(event.label.subtype, t),
                            })
                          : event.label.kind === "crash"
                          ? t("event.label.crash")
                          : t("event.label.unsure")
                        : t("event.label.unlabeled")}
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
          <Text className="text-base font-semibold text-white">
            {t("home.deviceStatus")}
          </Text>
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
              {deviceConnected ? t("home.connected") : t("home.notConnected")}
            </Text>
          </View>
        </View>

        <Text className="mb-1 text-sm text-white">
          {deviceConnected
            ? t("home.connectedTo", {
                name: connectedDevice?.name ?? t("home.ridesafeDevice"),
              })
            : t("home.noDevice")}
        </Text>

        <View className="mb-3 flex-row items-center">
          <Text className="mr-1 text-sm text-white">{t("home.battery")}:</Text>
          <Ionicons name={batteryIcon} size={18} color={batteryIconColor} />
          <Text className="ml-1 font-semibold text-white">{batteryDisplay}</Text>
        </View>

        <Pressable
          className="mt-1 self-start rounded-full bg-accent px-4 py-2"
          onPress={() => router.push("./device")}
        >
          <Text className="text-sm font-semibold text-white">
            {deviceConnected ? t("home.goToDevicePage") : t("home.connect")}
          </Text>
        </Pressable>
      </View>

      <View className="mb-4 rounded-2xl border border-slate-800 bg-dark-200 p-4">
        <Text className="mb-2 text-base font-semibold text-white">
          {t("home.emergencyContact")}
        </Text>

        {hasEmergencyNumber ? (
          <>
            <Text className="mb-1 text-sm text-white">
              {t("home.currentEmergencyNumber")}
            </Text>
            <Text className="mb-3 text-lg font-semibold text-white">
              {emergencyNumber}
            </Text>
            <Pressable
              className="self-start rounded-full border border-accent px-4 py-2"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white">
                {t("home.editEmergencySettings")}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text className="mb-3 text-sm text-white">
              {t("home.noEmergencyContact")}
            </Text>
            <Pressable
              className="self-start rounded-full bg-darkaccent px-4 py-2"
              onPress={() => router.push("./emergency")}
            >
              <Text className="text-sm font-semibold text-white">
                {t("home.openEmergencySettings")}
              </Text>
            </Pressable>
          </>
        )}
      </View>

      <View className="mb-6 rounded-2xl border border-slate-800 bg-dark-200 p-4">
        <Text className="mb-2 text-base font-semibold text-white">
          {t("home.liveAccelerationData")}
        </Text>
        <Text className="mb-3 text-xs text-white">
          {t("home.liveAccelerationSubtitle")}
        </Text>

        <View className="rounded-xl border border-slate-800 bg-dark-200 px-3 py-2">
          {deviceConnected && latestStateValue ? (
            <Text className="text-center text-lg font-semibold text-emerald-300">
              {latestStateValue}
            </Text>
          ) : (
            <View className="items-center justify-center">
              <Text className="text-center text-sm text-white">
                {t("home.noLiveData")}
              </Text>
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}
