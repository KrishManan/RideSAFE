import React from "react";
import {
  Platform,
  Switch,
  TextInput,
  View,
} from "react-native";

import { AppText } from "../components/ui/AppText";
import { ScrollScreen } from "../components/ui/Screen";
import { uiTokens } from "../lib/uiTokens";
import { useUiLanguage } from "../lib/uiLanguage";
import { useCrash } from "../providers/CrashProvider";

export default function EmergencyScreen() {
  const { t } = useUiLanguage();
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
    if (!connectedDevice) return t("emergency.noDevice");
    if (!isCrashDevice) {
      return t("emergency.notCrashDevice", {
        name: connectedDevice.name ?? "device",
      });
    }
    return t("emergency.connectedTo", {
      name: connectedDevice.name ?? "RideSAFE device",
    });
  })();

  return (
    <ScrollScreen>
      <View className="mb-6">
        <AppText variant="screenTitle" className="text-white">
          {t("emergency.title")}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-300">
          {t("emergency.subtitle")}
        </AppText>
      </View>

      <View
        className="mb-6 rounded-2xl border border-dark-100 bg-dark-200"
        style={{ padding: uiTokens.cardPadding }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-4">
            <AppText variant="sectionTitle" className="text-white">
              {t("emergency.pilotMode")}
            </AppText>
            <AppText variant="body" className="mt-1 text-light-300">
              {t("emergency.pilotDescription")}
            </AppText>
          </View>

          <Switch
            value={pilotModeEnabled}
            disabled={!!activeShift}
            onValueChange={(value) => void setPilotModeEnabled(value)}
            trackColor={{ false: "#475569", true: "#22c55e" }}
            thumbColor="#f8fafc"
          />
        </View>

        <AppText variant="body" className="mt-3 text-light-100">
          {t("emergency.currentMode", {
            mode: pilotModeEnabled
              ? t("emergency.mode.pilot")
              : t("emergency.mode.standard"),
          })}
        </AppText>

        {pilotModeEnabled && (
          <View className="mt-3 rounded-xl bg-emerald-500/10 p-3">
            <AppText variant="body" className="text-emerald-200">
              {t("emergency.pilotActive")}
            </AppText>
          </View>
        )}

        {activeShift && (
          <AppText variant="caption" className="mt-3 text-amber-200">
            {t("emergency.pilotLocked")}
          </AppText>
        )}
      </View>

      <View
        className="mb-6 rounded-2xl border border-dark-100 bg-dark-200"
        style={{ paddingHorizontal: uiTokens.cardPadding, paddingVertical: 14 }}
      >
        <AppText variant="meta" className="mb-1 text-light-300">
          {t("emergency.deviceStatus")}
        </AppText>
        <AppText variant="body" className="text-white">
          {deviceStatusText}
        </AppText>
      </View>

      <View
        className={`mb-6 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <AppText variant="sectionTitle" className="mb-2 text-white">
          {t("emergency.phoneTitle")}
        </AppText>
        <AppText variant="caption" className="mb-2 text-light-300">
          {t("emergency.phoneHelp")}
        </AppText>

        <TextInput
          className="rounded-xl border border-dark-100 bg-dark-200 px-4 text-white"
          style={{ minHeight: uiTokens.controlMinHeight }}
          placeholder={t("emergency.phonePlaceholder")}
          placeholderTextColor="#9CA4AB"
          keyboardType="phone-pad"
          value={emergencyNumber}
          onChangeText={setEmergencyNumber}
        />

        <AppText variant="caption" className="mt-1 text-light-300">
          {t("emergency.phoneCountryCode")}
        </AppText>
      </View>

      <View
        className={`mb-8 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <AppText variant="sectionTitle" className="mb-2 text-white">
          {t("emergency.smsTitle")}
        </AppText>
        <AppText variant="caption" className="mb-2 text-light-300">
          {t("emergency.smsHelp")}
        </AppText>

        <TextInput
          className="rounded-xl border border-dark-100 bg-dark-200 px-4 py-3 text-white"
          style={{ minHeight: 128 }}
          placeholder={t("emergency.smsPlaceholder")}
          placeholderTextColor="#9CA4AB"
          value={emergencyMessage}
          onChangeText={setEmergencyMessage}
          multiline
          textAlignVertical="top"
        />

        <AppText variant="caption" className="mt-1 text-light-300">
          {t("emergency.smsLength", { count: emergencyMessage.length })}
        </AppText>
      </View>

      <View className="mb-10">
        <AppText variant="caption" className="text-light-300">
          {t("emergency.footer")}
        </AppText>
        {Platform.OS === "android" && (
          <AppText variant="caption" className="mt-1 text-light-300">
            {t("emergency.footerAndroid")}
          </AppText>
        )}
      </View>
    </ScrollScreen>
  );
}
