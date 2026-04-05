import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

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
    <View className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-4">
        <Text className="text-2xl font-semibold text-white">{t("debug.title")}</Text>
        <Text className="mt-1 text-sm text-light-300">{t("debug.subtitle")}</Text>
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-2 text-xs uppercase tracking-wide text-light-300">
          {t("debug.language")}
        </Text>
        <Text className="mb-3 text-sm text-light-300">
          {t("debug.languageHelp")}
        </Text>
        <View className="flex-row gap-3">
          <Pressable
            className={`rounded-full px-4 py-2 ${
              uiLanguage === "en" ? "bg-accent" : "bg-dark-100"
            }`}
            onPress={() => void setUiLanguage("en")}
          >
            <Text className="font-medium text-white">{t("debug.english")}</Text>
          </Pressable>
          <Pressable
            className={`rounded-full px-4 py-2 ${
              uiLanguage === "zh" ? "bg-accent" : "bg-dark-100"
            }`}
            onPress={() => void setUiLanguage("zh")}
          >
            <Text className="font-medium text-white">{t("debug.chinese")}</Text>
          </Pressable>
        </View>
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-1 text-xs uppercase tracking-wide text-light-300">
          {t("debug.status")}
        </Text>
        <Text className="mb-1 text-sm text-white">{deviceStatus}</Text>
        <Text className="text-xs text-light-300">
          {t("debug.scanning")}: {isScanning ? t("debug.yes") : t("debug.no")} ·{" "}
          {t("debug.knownDevices")}: {Object.keys(devices).length}
        </Text>
        <Text className="mt-2 text-xs text-light-300">
          {t("debug.mode")}: {pilotModeEnabled ? t("debug.pilot") : t("debug.standard")}
        </Text>
        <Text className="text-xs text-light-300">
          {t("debug.activeShift")}: {activeShift?.shiftId ?? t("debug.none")}
        </Text>
        <Text className="text-xs text-light-300">
          {t("debug.storedSummaries")}: {completedShiftSummaries.length}
        </Text>
      </View>

      <Text className="mb-2 text-xs text-light-200">
        {t("debug.logs", { count: logLines.length })}
      </Text>

      <View className="flex-1 rounded-2xl border border-dark-100 bg-black">
        <ScrollView className="p-3">
          {logLines.length === 0 ? (
            <Text className="text-xs text-light-300">{t("debug.noLogs")}</Text>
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
          {t("debug.note")}
        </Text>
      </View>
    </View>
  );
}
