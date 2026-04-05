import React from "react";
import {
  Platform,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";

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
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">
          {t("emergency.title")}
        </Text>
        <Text className="mt-2 text-sm text-light-300">
          {t("emergency.subtitle")}
        </Text>
      </View>

      <View className="mb-6 rounded-2xl border border-dark-100 bg-dark-200 p-4">
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-4">
            <Text className="text-base font-semibold text-white">
              {t("emergency.pilotMode")}
            </Text>
            <Text className="mt-1 text-sm text-light-300">
              {t("emergency.pilotDescription")}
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
          {t("emergency.currentMode", {
            mode: pilotModeEnabled
              ? t("emergency.mode.pilot")
              : t("emergency.mode.standard"),
          })}
        </Text>

        {pilotModeEnabled && (
          <View className="mt-3 rounded-xl bg-emerald-500/10 p-3">
            <Text className="text-sm text-emerald-200">
              {t("emergency.pilotActive")}
            </Text>
          </View>
        )}

        {activeShift && (
          <Text className="mt-3 text-xs text-amber-200">
            {t("emergency.pilotLocked")}
          </Text>
        )}
      </View>

      <View className="mb-6 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-1 text-xs uppercase tracking-wide text-light-300">
          {t("emergency.deviceStatus")}
        </Text>
        <Text className="text-sm text-white">{deviceStatusText}</Text>
      </View>

      <View
        className={`mb-6 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <Text className="mb-2 text-base font-medium text-white">
          {t("emergency.phoneTitle")}
        </Text>
        <Text className="mb-2 text-xs text-light-300">
          {t("emergency.phoneHelp")}
        </Text>

        <TextInput
          className="rounded-xl border border-dark-100 bg-dark-200 px-3 py-2 text-white"
          placeholder={t("emergency.phonePlaceholder")}
          placeholderTextColor="#9CA4AB"
          keyboardType="phone-pad"
          value={emergencyNumber}
          onChangeText={setEmergencyNumber}
        />

        <Text className="mt-1 text-xs text-light-300">
          {t("emergency.phoneCountryCode")}
        </Text>
      </View>

      <View
        className={`mb-8 ${
          pilotModeEnabled ? "opacity-60" : "opacity-100"
        }`}
      >
        <Text className="mb-2 text-base font-medium text-white">
          {t("emergency.smsTitle")}
        </Text>
        <Text className="mb-2 text-xs text-light-300">
          {t("emergency.smsHelp")}
        </Text>

        <TextInput
          className="min-h-[120px] rounded-xl border border-dark-100 bg-dark-200 px-3 py-2 text-white"
          placeholder={t("emergency.smsPlaceholder")}
          placeholderTextColor="#9CA4AB"
          value={emergencyMessage}
          onChangeText={setEmergencyMessage}
          multiline
          textAlignVertical="top"
        />

        <Text className="mt-1 text-xs text-light-300">
          {t("emergency.smsLength", { count: emergencyMessage.length })}
        </Text>
      </View>

      <View className="mb-10">
        <Text className="text-[11px] leading-4 text-light-300">
          {t("emergency.footer")}
        </Text>
        {Platform.OS === "android" && (
          <Text className="mt-1 text-[11px] leading-4 text-light-300">
            {t("emergency.footerAndroid")}
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
