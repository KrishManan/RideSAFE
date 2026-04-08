// app/_layout.tsx
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import '../global.css';
import { getTabLabelStyle, uiTokens } from "../lib/uiTokens";
import { UILanguageProvider, useUiLanguage } from "../lib/uiLanguage";
import { CrashProvider } from "../providers/CrashProvider";
import "../providers/crashNotifeeRuntime";

function RootTabs() {
  const { t, uiLanguage } = useUiLanguage();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: "#a283f1ff", // primary-500
        tabBarInactiveTintColor: "#9CA3AF", // gray-400-ish
        tabBarLabelStyle: getTabLabelStyle(uiLanguage),
        tabBarItemStyle: {
          paddingTop: 6,
          paddingBottom: 4,
        },
        tabBarStyle: {
          backgroundColor: "#020617", // bg-background
          borderTopColor: "#1f2937", // dark border
          minHeight: uiTokens.tabBarMinHeight,
          height: uiTokens.tabBarMinHeight + 8,
          paddingTop: 4,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("tab.home"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="home-outline" color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="device"
        options={{
          title: t("tab.device"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="hardware-chip-outline" color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="emergency"
        options={{
          title: t("tab.emergency"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="call-outline" color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="debug"
        options={{
          title: t("tab.debug"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="terminal-outline" color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="pilot-review"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="pilot-shifts"
        options={{
          href: null,
        }}
      />
    </Tabs>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <UILanguageProvider>
        <CrashProvider>
          <RootTabs />
        </CrashProvider>
      </UILanguageProvider>
    </SafeAreaProvider>
  );
}
