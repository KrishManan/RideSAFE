import { Ionicons } from "@expo/vector-icons";
import notifee, { EventType } from "@notifee/react-native";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../components/ui/AppText";
import { ScrollScreen } from "../components/ui/Screen";
import { uiTokens } from "../lib/uiTokens";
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
    <ScrollScreen>
      <View className="mb-6">
        <AppText variant="screenTitle" className="text-center text-white">
          {t("home.title")}
        </AppText>
        <AppText variant="caption" className="mt-2 text-center text-white">
          {pilotModeEnabled ? t("home.subtitle.pilot") : t("home.subtitle.standard")}
        </AppText>
      </View>

      {pilotModeEnabled && (
        <View
          className="mb-4 border border-emerald-500/30 bg-emerald-500/10"
          style={{
            borderRadius: uiTokens.radius.card,
            padding: uiTokens.spacing.cardPadding,
          }}
        >
          <AppText variant="sectionTitle" className="text-white">
            {t("home.pilotMode")}
          </AppText>
          <AppText variant="body" className="mt-2 text-light-200">
            {t("home.pilotDescription")}
          </AppText>
          <AppText variant="body" className="mt-3 text-light-100">
            {t("home.shift")}:{" "}
            {activeShift ? t("home.shift.active") : t("home.shift.notStarted")}
          </AppText>
          <AppText variant="body" className="text-light-100">
            {t("home.unlabeledEvents")}: {activeShift ? unlabeledEventCount : 0}
          </AppText>

          <View className="mt-4 flex-row flex-wrap gap-3">
            <Pressable
              className={`justify-center ${activeShift || !deviceConnected ? "bg-dark-100/60" : "bg-accent"}`}
              style={{
                minHeight: uiTokens.controlMinHeight,
                paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                paddingVertical: uiTokens.spacing.buttonVertical,
                borderRadius: uiTokens.radius.pill,
              }}
              disabled={!!activeShift || !deviceConnected}
              onPress={() => void handleStartShift()}
            >
              <AppText variant="button" className="text-center text-white">
                {t("home.startShift")}
              </AppText>
            </Pressable>

            <Pressable
              className={`justify-center ${activeShift ? "bg-red-600/90" : "bg-dark-100/60"}`}
              style={{
                minHeight: uiTokens.controlMinHeight,
                paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                paddingVertical: uiTokens.spacing.buttonVertical,
                borderRadius: uiTokens.radius.pill,
              }}
              disabled={!activeShift}
              onPress={() => void handleEndShift()}
            >
              <AppText variant="button" className="text-center text-white">
                {t("home.endShift")}
              </AppText>
            </Pressable>

            <Pressable
              className="justify-center border border-accent"
              style={{
                minHeight: uiTokens.controlMinHeight,
                paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                paddingVertical: uiTokens.spacing.buttonVertical,
                borderRadius: uiTokens.radius.pill,
              }}
              onPress={() =>
                activeShift
                  ? router.push({
                      pathname: "./pilot-review",
                      params: { shiftId: activeShift.shiftId },
                    })
                  : router.push("./pilot-shifts")
              }
            >
              <AppText variant="button" className="text-center text-white">
                {activeShift ? t("home.reviewActiveShift") : t("home.shiftHistory")}
              </AppText>
            </Pressable>
          </View>

          {!deviceConnected && (
            <AppText variant="caption" className="mt-3 text-amber-200">
              {t("home.connectDeviceBeforeShift")}
            </AppText>
          )}

          {activeShift && (
            <View
              className="mt-4 border border-dark-100 bg-dark-200/60"
              style={{
                borderRadius: uiTokens.radius.card,
                padding: uiTokens.spacing.cardPadding,
              }}
            >
              <AppText variant="sectionTitle" className="text-white">
                {t("home.recentCandidateEvents")}
              </AppText>
              {recentCandidateEvents.length === 0 ? (
                <AppText variant="body" className="mt-2 text-light-300">
                  {t("home.noCandidateEvents")}
                </AppText>
              ) : (
                recentCandidateEvents.map((event) => (
                  <View
                    key={event.eventId}
                    className="mt-3 border border-dark-100 bg-black/20"
                    style={{
                      borderRadius: uiTokens.radius.innerCard,
                      padding: uiTokens.spacing.innerCardPadding,
                    }}
                  >
                    <AppText variant="bodyStrong" className="text-white">
                      {new Date(event.receivedAt).toLocaleString()}
                    </AppText>
                    <AppText variant="body" className="mt-1 text-emerald-300">
                      {t("home.maxAcceleration")}:{" "}
                      {event.parsedTriggerInfo.maxG != null
                        ? `${event.parsedTriggerInfo.maxG.toFixed(2)} g`
                        : t("home.unavailable")}
                    </AppText>
                    <AppText variant="caption" className="mt-1 text-light-300">
                      {event.label
                        ? event.label.kind === "no_crash"
                          ? t("event.label.noCrash", {
                              subtype: formatNoCrashSubtype(event.label.subtype, t),
                            })
                          : event.label.kind === "crash"
                            ? t("event.label.crash")
                            : t("event.label.unsure")
                        : t("event.label.unlabeled")}
                    </AppText>
                  </View>
                ))
              )}
            </View>
          )}
        </View>
      )}

      <View
        className="mb-4 border border-slate-800 bg-dark-200"
        style={{
          borderRadius: uiTokens.radius.card,
          padding: uiTokens.spacing.cardPadding,
        }}
      >
        <View className="mb-2 flex-row items-center justify-between">
          <AppText variant="sectionTitle" className="text-white">
            {t("home.deviceStatus")}
          </AppText>
          <View
            className={`${deviceConnected ? "bg-emerald-500/10" : "bg-red-500/10"}`}
            style={{
              borderRadius: uiTokens.radius.pill,
              paddingHorizontal: uiTokens.spacing.chipHorizontal,
              paddingVertical: uiTokens.spacing.chipVertical,
            }}
          >
            <AppText
              variant="chip"
              className={deviceConnected ? "text-emerald-400" : "text-red-400"}
            >
              {deviceConnected ? t("home.connected") : t("home.notConnected")}
            </AppText>
          </View>
        </View>

        <AppText variant="body" className="mb-1 text-white">
          {deviceConnected
            ? t("home.connectedTo", {
                name: connectedDevice?.name ?? t("home.ridesafeDevice"),
              })
            : t("home.noDevice")}
        </AppText>

        <View className="mb-3 flex-row items-center">
          <AppText variant="body" className="mr-1 text-white">
            {t("home.battery")}:
          </AppText>
          <Ionicons name={batteryIcon} size={18} color={batteryIconColor} />
          <AppText variant="bodyStrong" className="ml-1 text-white">
            {batteryDisplay}
          </AppText>
        </View>

        <Pressable
          className="mt-1 self-start justify-center bg-accent"
          style={{
            minHeight: uiTokens.controlMinHeight,
            paddingHorizontal: uiTokens.spacing.buttonHorizontal,
            paddingVertical: uiTokens.spacing.buttonVertical,
            borderRadius: uiTokens.radius.pill,
          }}
          onPress={() => router.push("./device")}
        >
          <AppText variant="button" className="text-center text-white">
            {deviceConnected ? t("home.goToDevicePage") : t("home.connect")}
          </AppText>
        </Pressable>
      </View>

      <View
        className="mb-4 border border-slate-800 bg-dark-200"
        style={{
          borderRadius: uiTokens.radius.card,
          padding: uiTokens.spacing.cardPadding,
        }}
      >
        <AppText variant="sectionTitle" className="mb-2 text-white">
          {t("home.emergencyContact")}
        </AppText>

        {hasEmergencyNumber ? (
          <>
            <AppText variant="body" className="mb-1 text-white">
              {t("home.currentEmergencyNumber")}
            </AppText>
            <AppText variant="bodyStrong" className="mb-3 text-white">
              {emergencyNumber}
            </AppText>
            <Pressable
              className="self-start justify-center border border-accent"
              style={{
                minHeight: uiTokens.controlMinHeight,
                paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                paddingVertical: uiTokens.spacing.buttonVertical,
                borderRadius: uiTokens.radius.pill,
              }}
              onPress={() => router.push("./emergency")}
            >
              <AppText variant="button" className="text-center text-white">
                {t("home.editEmergencySettings")}
              </AppText>
            </Pressable>
          </>
        ) : (
          <>
            <AppText variant="body" className="mb-3 text-white">
              {t("home.noEmergencyContact")}
            </AppText>
            <Pressable
              className="self-start justify-center bg-darkaccent"
              style={{
                minHeight: uiTokens.controlMinHeight,
                paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                paddingVertical: uiTokens.spacing.buttonVertical,
                borderRadius: uiTokens.radius.pill,
              }}
              onPress={() => router.push("./emergency")}
            >
              <AppText variant="button" className="text-center text-white">
                {t("home.openEmergencySettings")}
              </AppText>
            </Pressable>
          </>
        )}
      </View>

      <View
        className="mb-6 border border-slate-800 bg-dark-200"
        style={{
          borderRadius: uiTokens.radius.card,
          padding: uiTokens.spacing.cardPadding,
        }}
      >
        <AppText variant="sectionTitle" className="mb-2 text-white">
          {t("home.liveAccelerationData")}
        </AppText>
        <AppText variant="caption" className="mb-3 text-white">
          {t("home.liveAccelerationSubtitle")}
        </AppText>

        <View
          className="border border-slate-800 bg-dark-200"
          style={{
            borderRadius: uiTokens.radius.innerCard,
            paddingHorizontal: uiTokens.spacing.innerCardPadding,
            paddingVertical: 12,
          }}
        >
          {deviceConnected && latestStateValue ? (
            <AppText variant="screenTitle" className="text-center text-emerald-300">
              {latestStateValue}
            </AppText>
          ) : (
            <View className="items-center justify-center">
              <AppText variant="body" className="text-center text-white">
                {t("home.noLiveData")}
              </AppText>
            </View>
          )}
        </View>
      </View>
    </ScrollScreen>
  );
}
