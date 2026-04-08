import { Ionicons } from "@expo/vector-icons";
import React from "react";
import {
  ActivityIndicator,
  FlatList,
  TouchableOpacity,
  View,
} from "react-native";

import { AppText } from "../components/ui/AppText";
import { Screen } from "../components/ui/Screen";
import { uiTokens } from "../lib/uiTokens";
import { useUiLanguage } from "../lib/uiLanguage";
import { useCrash } from "../providers/CrashProvider";

const getDeviceName = (device: any, fallbackName: string) =>
  device?.name || device?.localName || fallbackName;

export default function DeviceScreen() {
  const { t } = useUiLanguage();
  const {
    isScanning,
    devices,
    connectedDevice,
    isCrashDevice,
    batteryPercent,
    isBatteryCharging,
    startScan,
    stopScan,
    connectTo,
    disconnect,
  } = useCrash();

  const deviceList = React.useMemo(() => Object.values(devices), [devices]);

  const handleConnect = (device: any) => {
    if (connectedDevice) return;
    void connectTo(device);
  };

  const handleDisconnect = () => {
    if (!connectedDevice) return;
    void disconnect();
  };

  const batteryDisplay = batteryPercent != null ? `${batteryPercent}%` : "--";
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
  const unnamedDevice = t("device.unnamed");

  return (
    <Screen>
      <AppText variant="screenTitle" className="mb-4 text-white">
        {t("device.title")}
      </AppText>

      <View className="mb-3 flex-row items-center">
        <TouchableOpacity
          className={`justify-center rounded-xl px-4 ${
            isScanning || connectedDevice ? "bg-dark-100/50" : "bg-accent"
          }`}
          style={{ minHeight: uiTokens.controlMinHeight }}
          disabled={isScanning || !!connectedDevice}
          onPress={() => void startScan()}
        >
          <AppText variant="button" className="text-white">
            {isScanning ? t("device.scanning") : t("device.startScan")}
          </AppText>
        </TouchableOpacity>

        <View className="w-3" />

        <TouchableOpacity
          className={`justify-center rounded-xl px-4 ${
            isScanning ? "bg-dark-100" : "bg-dark-100/40"
          }`}
          style={{ minHeight: uiTokens.controlMinHeight }}
          disabled={!isScanning}
          onPress={stopScan}
        >
          <AppText variant="button" className="text-white">
            {t("device.stopScan")}
          </AppText>
        </TouchableOpacity>

        {isScanning && (
          <View className="ml-3">
            <ActivityIndicator size="small" />
          </View>
        )}
      </View>

      <View
        className="mb-4 rounded-2xl border border-dark-100 bg-dark-200"
        style={{ paddingHorizontal: uiTokens.cardPadding, paddingVertical: 14 }}
      >
        <AppText variant="body" className="mb-1 text-light-200">
          {t("device.connectedDevice")}
        </AppText>
        <AppText variant="sectionTitle" className="text-white">
          {connectedDevice
            ? getDeviceName(connectedDevice, unnamedDevice)
            : t("device.none")}
        </AppText>

        {connectedDevice && (
          <>
            <AppText variant="caption" className="mt-2 text-light-300">
              {t("device.type")}:{" "}
              {isCrashDevice ? t("device.crashDevice") : t("device.genericDevice")}
            </AppText>
            <View className="mt-1 flex-row items-center">
              <AppText variant="caption" className="mr-1 text-light-300">
                {t("device.battery")}:
              </AppText>
              <Ionicons name={batteryIcon} size={16} color={batteryIconColor} />
              <AppText variant="caption" className="ml-1 text-light-300">
                {batteryDisplay}
              </AppText>
            </View>

            <TouchableOpacity
              className="mt-3 self-start justify-center rounded-xl bg-red-600/80 px-4"
              style={{ minHeight: uiTokens.controlMinHeight }}
              onPress={handleDisconnect}
            >
              <AppText variant="button" className="text-white">
                {t("device.disconnect")}
              </AppText>
            </TouchableOpacity>
          </>
        )}

        {!connectedDevice && (
          <AppText variant="caption" className="mt-2 text-light-300">
            {t("device.noConnectedDevice")}
          </AppText>
        )}
      </View>

      <AppText variant="bodyStrong" className="mb-2 text-light-100">
        {t("device.nearbyDevices")}
      </AppText>
      <View className="flex-1 rounded-2xl border border-dark-100 bg-dark-200">
        <FlatList
          data={deviceList}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingVertical: 6 }}
          renderItem={({ item }) => {
            const isConnected = connectedDevice?.id === item.id;
            return (
              <TouchableOpacity
                className={`flex-row items-center justify-between border-b border-dark-100 px-4 py-3 ${
                  isConnected ? "bg-accent/20" : ""
                }`}
                disabled={!!connectedDevice && !isConnected}
                onPress={() => handleConnect(item)}
              >
                <View>
                  <AppText variant="bodyStrong" className="text-white">
                    {getDeviceName(item, unnamedDevice)}
                  </AppText>
                  <AppText variant="caption" className="mt-1 text-light-300">
                    {item.id}
                  </AppText>
                </View>
                <View className="items-end">
                  <AppText
                    variant="caption"
                    className={`text-xs ${
                      isConnected ? "text-accent" : "text-light-300"
                    }`}
                  >
                    {isConnected
                      ? t("device.connected")
                      : connectedDevice
                      ? t("device.unavailable")
                      : t("device.tapToConnect")}
                  </AppText>
                </View>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View className="flex-1 items-center justify-center py-6">
              <AppText variant="body" className="px-6 text-center text-light-300">
                {isScanning ? t("device.scanningHint") : t("device.noDevices")}
              </AppText>
            </View>
          }
        />
      </View>
    </Screen>
  );
}
