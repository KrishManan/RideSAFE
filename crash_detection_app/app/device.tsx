import { Ionicons } from "@expo/vector-icons";
import React from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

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
    <View className="flex-1 bg-dark-100 px-4 pt-10">
      <Text className="mb-4 text-2xl font-semibold text-white">
        {t("device.title")}
      </Text>

      <View className="mb-3 flex-row items-center">
        <TouchableOpacity
          className={`rounded-xl px-4 py-2 ${
            isScanning || connectedDevice ? "bg-dark-100/50" : "bg-accent"
          }`}
          disabled={isScanning || !!connectedDevice}
          onPress={() => void startScan()}
        >
          <Text className="font-medium text-white">
            {isScanning ? t("device.scanning") : t("device.startScan")}
          </Text>
        </TouchableOpacity>

        <View className="w-3" />

        <TouchableOpacity
          className={`rounded-xl px-4 py-2 ${
            isScanning ? "bg-dark-100" : "bg-dark-100/40"
          }`}
          disabled={!isScanning}
          onPress={stopScan}
        >
          <Text className="font-medium text-white">{t("device.stopScan")}</Text>
        </TouchableOpacity>

        {isScanning && (
          <View className="ml-3">
            <ActivityIndicator size="small" />
          </View>
        )}
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 px-4 py-3">
        <Text className="mb-1 text-sm text-light-200">
          {t("device.connectedDevice")}
        </Text>
        <Text className="text-base font-semibold text-white">
          {connectedDevice
            ? getDeviceName(connectedDevice, unnamedDevice)
            : t("device.none")}
        </Text>

        {connectedDevice && (
          <>
            <Text className="mt-2 text-xs text-light-300">
              {t("device.type")}:{" "}
              {isCrashDevice ? t("device.crashDevice") : t("device.genericDevice")}
            </Text>
            <View className="mt-1 flex-row items-center">
              <Text className="mr-1 text-xs text-light-300">{t("device.battery")}:</Text>
              <Ionicons name={batteryIcon} size={16} color={batteryIconColor} />
              <Text className="ml-1 text-xs text-light-300">{batteryDisplay}</Text>
            </View>

            <TouchableOpacity
              className="mt-3 self-start rounded-xl bg-red-600/80 px-4 py-2"
              onPress={handleDisconnect}
            >
              <Text className="font-medium text-white">{t("device.disconnect")}</Text>
            </TouchableOpacity>
          </>
        )}

        {!connectedDevice && (
          <Text className="mt-2 text-xs text-light-300">
            {t("device.noConnectedDevice")}
          </Text>
        )}
      </View>

      <Text className="mb-1 text-sm text-light-100">{t("device.nearbyDevices")}</Text>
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
                  <Text className="font-medium text-white">
                    {getDeviceName(item, unnamedDevice)}
                  </Text>
                  <Text className="mt-1 text-xs text-light-300">{item.id}</Text>
                </View>
                <View className="items-end">
                  <Text
                    className={`text-xs ${
                      isConnected ? "text-accent" : "text-light-300"
                    }`}
                  >
                    {isConnected
                      ? t("device.connected")
                      : connectedDevice
                      ? t("device.unavailable")
                      : t("device.tapToConnect")}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View className="flex-1 items-center justify-center py-6">
              <Text className="px-6 text-center text-sm text-light-300">
                {isScanning ? t("device.scanningHint") : t("device.noDevices")}
              </Text>
            </View>
          }
        />
      </View>
    </View>
  );
}
