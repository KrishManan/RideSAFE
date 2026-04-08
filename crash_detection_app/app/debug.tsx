import React from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText } from "../components/ui/AppText";
import { Screen } from "../components/ui/Screen";
import { uiTokens } from "../lib/uiTokens";
import { useUiLanguage } from "../lib/uiLanguage";
import { useCrash } from "../providers/CrashProvider";

export default function DebugScreen() {
  const { uiLanguage, setUiLanguage, t } = useUiLanguage();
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
    if (!connectedDevice) return t("debug.noDevice");
    if (!isCrashDevice) {
      return t("debug.notCrashDevice", {
        name: connectedDevice.name ?? "device",
      });
    }
    return t("debug.connected", {
      name: connectedDevice.name ?? "RideSAFE crash device",
    });
  })();

  return (
    <Screen>
      <View className="mb-4">
        <AppText variant="screenTitle" className="text-white">
          {t("debug.title")}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-300">
          {t("debug.subtitle")}
        </AppText>
      </View>

      <View
        className="mb-4 rounded-2xl border border-dark-100 bg-dark-200"
        style={{ paddingHorizontal: uiTokens.cardPadding, paddingVertical: 14 }}
      >
        <AppText variant="meta" className="mb-2 text-light-300">
          {t("debug.language")}
        </AppText>
        <AppText variant="body" className="mb-3 text-light-300">
          {t("debug.languageHelp")}
        </AppText>
        <View className="flex-row gap-3">
          <Pressable
            className={`justify-center rounded-full px-4 ${
              uiLanguage === "en" ? "bg-accent" : "bg-dark-100"
            }`}
            style={{ minHeight: uiTokens.compactControlMinHeight }}
            onPress={() => void setUiLanguage("en")}
          >
            <AppText variant="button" className="text-white">
              {t("debug.english")}
            </AppText>
          </Pressable>
          <Pressable
            className={`justify-center rounded-full px-4 ${
              uiLanguage === "zh" ? "bg-accent" : "bg-dark-100"
            }`}
            style={{ minHeight: uiTokens.compactControlMinHeight }}
            onPress={() => void setUiLanguage("zh")}
          >
            <AppText variant="button" className="text-white">
              {t("debug.chinese")}
            </AppText>
          </Pressable>
        </View>
      </View>

      <View
        className="mb-4 rounded-2xl border border-dark-100 bg-dark-200"
        style={{ paddingHorizontal: uiTokens.cardPadding, paddingVertical: 14 }}
      >
        <AppText variant="meta" className="mb-1 text-light-300">
          {t("debug.status")}
        </AppText>
        <AppText variant="body" className="mb-1 text-white">
          {deviceStatus}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("debug.scanning")}: {isScanning ? t("debug.yes") : t("debug.no")} ·{" "}
          {t("debug.knownDevices")}: {Object.keys(devices).length}
        </AppText>
        <AppText variant="caption" className="mt-2 text-light-300">
          {t("debug.mode")}: {pilotModeEnabled ? t("debug.pilot") : t("debug.standard")}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("debug.activeShift")}: {activeShift?.shiftId ?? t("debug.none")}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("debug.storedSummaries")}: {completedShiftSummaries.length}
        </AppText>
      </View>

      <AppText variant="caption" className="mb-2 text-light-200">
        {t("debug.logs", { count: logLines.length })}
      </AppText>

      <View className="flex-1 rounded-2xl border border-dark-100 bg-black">
        <ScrollView className="p-3">
          {logLines.length === 0 ? (
            <AppText variant="caption" className="text-light-300">
              {t("debug.noLogs")}
            </AppText>
          ) : (
            logLines.map((line, idx) => (
              <AppText
                key={idx}
                variant="mono"
                className="mb-1 text-green-400"
              >
                {line}
              </AppText>
            ))
          )}
        </ScrollView>
      </View>

      <View className="mt-2">
        <AppText variant="caption" className="text-light-300">
          {t("debug.note")}
        </AppText>
      </View>
    </Screen>
  );
}
