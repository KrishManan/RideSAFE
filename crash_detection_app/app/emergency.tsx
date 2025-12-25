// app/(tabs)/emergency.tsx
import React from "react";
import {
    Platform,
    ScrollView,
    Text,
    TextInput,
    View,
} from "react-native";
import { useCrash } from "../providers/CrashProvider";

export default function EmergencyScreen() {
  const {
    emergencyNumber,
    emergencyMessage,
    setEmergencyNumber,
    setEmergencyMessage,
    connectedDevice,
    isCrashDevice,
  } = useCrash();

  const deviceStatusText = (() => {
    if (!connectedDevice) return "No RideSAFE device connected.";
    if (!isCrashDevice)
      return `Connected to ${connectedDevice.name ?? "device"}, but it is not a RideSAFE crash device.`;
    return `Connected to ${connectedDevice.name ?? "RideSAFE device"}.`;
  })();

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      {/* Header */}
      <View className="mb-6">
        <Text className="text-white text-2xl font-semibold">
          Emergency Contacts
        </Text>
        <Text className="text-light-300 mt-2 text-sm">
          When a crash is detected, RideSAFE will use these details to start an
          emergency call and compose an SMS on your phone.
        </Text>
      </View>

      {/* Device status blurb */}
      <View className="mb-6 rounded-2xl bg-dark-200 px-4 py-3 border border-dark-100">
        <Text className="text-xs text-light-300 uppercase tracking-wide mb-1">
          Device Status
        </Text>
        <Text className="text-white text-sm">{deviceStatusText}</Text>
      </View>

      {/* Emergency number */}
      <View className="mb-6">
        <Text className="text-white text-base font-medium mb-2">
          Emergency Phone Number
        </Text>
        <Text className="text-light-300 text-xs mb-2">
          This number will be dialed automatically if you don’t respond to the
          crash alert in time.
        </Text>

        <TextInput
          className="border border-dark-100 rounded-xl px-3 py-2 text-white bg-dark-200"
          placeholder="Enter emergency phone number"
          placeholderTextColor="#9CA4AB"
          keyboardType="phone-pad"
          value={emergencyNumber}
          onChangeText={setEmergencyNumber}
        />

        <Text className="text-xs text-light-300 mt-1">
          Include country code if needed (e.g. +86..., +1...).
        </Text>
      </View>

      {/* Emergency message */}
      <View className="mb-8">
        <Text className="text-white text-base font-medium mb-2">
          Emergency SMS Message
        </Text>
        <Text className="text-light-300 text-xs mb-2">
          This text will be pre-filled in an SMS to your contact when a crash is
          detected.
        </Text>

        <TextInput
          className="border border-dark-100 rounded-xl px-3 py-2 text-white bg-dark-200 min-h-[120px]"
          placeholder="Type the message to send in an emergency..."
          placeholderTextColor="#9CA4AB"
          value={emergencyMessage}
          onChangeText={setEmergencyMessage}
          multiline
          textAlignVertical="top"
        />

        <Text className="text-xs text-light-300 mt-1">
          {`Length: ${emergencyMessage.length} characters`}
        </Text>
      </View>

      {/* Info footer */}
      <View className="mb-10">
        <Text className="text-[11px] text-light-300 leading-4">
          Note: During development, RideSAFE opens your phone&apos;s dialer/SMS
          apps so you can review and confirm calls or messages. In production,
          this may be changed to use direct calling where allowed by platform
          policies.
        </Text>
        {Platform.OS === "android" && (
          <Text className="text-[11px] text-light-300 leading-4 mt-1">
            Make sure this app has phone and SMS permissions in system settings.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
