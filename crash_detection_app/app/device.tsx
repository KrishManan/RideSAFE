// app/device.tsx (or app/(tabs)/device.tsx – adjust path as needed)
import React from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useCrash } from "../providers/CrashProvider"; // <-- adjust relative path
import { Ionicons } from "@expo/vector-icons";

const getDeviceName = (device: any) =>
  device?.name || device?.localName || "Unnamed device";

export default function DeviceScreen() {
  const {
    isScanning,
    devices,
    connectedDevice,
    isCrashDevice,
    batteryPercent,
    isBatteryCharging, // ⬅️ from context
    startScan,
    stopScan,
    connectTo,
    disconnect,
  } = useCrash();

  // CrashProvider gives us a DeviceMap, so convert to an array for FlatList
  const deviceList = React.useMemo(
    () => Object.values(devices),
    [devices]
  );

  const handleConnect = (device: any) => {
    if (connectedDevice) return;
    void connectTo(device);
  };

  const handleDisconnect = () => {
    if (!connectedDevice) return;
    void disconnect();
  };

  const batteryDisplay =
    batteryPercent != null ? `${batteryPercent}%` : "--";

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
    <View className="flex-1 bg-dark-100 px-4 pt-10">
      {/* Title */}
      <Text className="text-white text-2xl font-semibold mb-4">
        Device Status
      </Text>

      {/* Scan controls */}
      <View className="flex-row items-center mb-3">
        <TouchableOpacity
          className={`px-4 py-2 rounded-xl ${
            isScanning || connectedDevice ? "bg-dark-100/50" : "bg-accent"
          }`}
          disabled={isScanning || !!connectedDevice}
          onPress={() => void startScan()}
        >
          <Text className="text-white font-medium">
            {isScanning ? "Scanning..." : "Start Scan"}
          </Text>
        </TouchableOpacity>

        <View className="w-3" />

        <TouchableOpacity
          className={`px-4 py-2 rounded-xl ${
            isScanning ? "bg-dark-100" : "bg-dark-100/40"
          }`}
          disabled={!isScanning}
          onPress={stopScan}
        >
          <Text className="text-white font-medium">Stop Scan</Text>
        </TouchableOpacity>

        {isScanning && (
          <View className="ml-3">
            <ActivityIndicator size="small" />
          </View>
        )}
      </View>

      {/* Connected device + battery */}
      <View className="mb-4 rounded-2xl bg-dark-200 px-4 py-3 border border-dark-100">
        <Text className="text-light-200 text-sm mb-1">
          Connected Device
        </Text>
        <Text className="text-white text-base font-semibold">
          {connectedDevice ? getDeviceName(connectedDevice) : "None"}
        </Text>

        {connectedDevice && (
          <>
            <Text className="text-light-300 text-xs mt-2">
              Type:{" "}
              {isCrashDevice
                ? "RideSAFE Crash Detection Device"
                : "Generic BLE Device"}
            </Text>
            <View className="flex-row items-center mt-1">
              <Text className="text-light-300 text-xs mr-1">Battery:</Text>
              <Ionicons
                name={batteryIcon}
                size={16}
                color={batteryIconColor}
              />
              <Text className="text-light-300 text-xs ml-1">
                {batteryDisplay}
              </Text>
            </View>

            <TouchableOpacity
              className="mt-3 self-start bg-red-600/80 px-4 py-2 rounded-xl"
              onPress={handleDisconnect}
            >
              <Text className="text-white font-medium">Disconnect</Text>
            </TouchableOpacity>
          </>
        )}

        {!connectedDevice && (
          <Text className="text-light-300 text-xs mt-2">
            No device connected. Start a scan and tap a device below to
            connect.
          </Text>
        )}
      </View>

      {/* Device list */}
      <Text className="text-light-100 text-sm mb-1">Nearby Devices</Text>
      <View className="flex-1 rounded-2xl bg-dark-200 border border-dark-100">
        <FlatList
          data={deviceList}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingVertical: 6 }}
          renderItem={({ item }) => {
            const isConnected = connectedDevice?.id === item.id;
            return (
              <TouchableOpacity
                className={`px-4 py-3 border-b border-dark-100 flex-row items-center justify-between ${
                  isConnected ? "bg-accent/20" : ""
                }`}
                disabled={!!connectedDevice && !isConnected}
                onPress={() => handleConnect(item)}
              >
                <View>
                  <Text className="text-white font-medium">
                    {getDeviceName(item)}
                  </Text>
                  <Text className="text-light-300 text-xs mt-1">
                    {item.id}
                  </Text>
                </View>
                <View className="items-end">
                  <Text
                    className={`text-xs ${
                      isConnected ? "text-accent" : "text-light-300"
                    }`}
                  >
                    {isConnected
                      ? "Connected"
                      : connectedDevice
                      ? "Unavailable"
                      : "Tap to connect"}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View className="flex-1 items-center justify-center py-6">
              <Text className="text-light-300 text-sm text-center px-6">
                {isScanning
                  ? "Scanning... move your helmet/device near the phone."
                  : "No devices found yet. Tap “Start Scan” to search."}
              </Text>
            </View>
          }
        />
      </View>
    </View>
  );
}
