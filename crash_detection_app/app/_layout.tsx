// app/_layout.tsx
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import '../global.css';
import { UILanguageProvider, useUiLanguage } from "../lib/uiLanguage";
import { CrashProvider } from "../providers/CrashProvider";
import "../providers/crashNotifeeRuntime";

function RootTabs() {
  const { t } = useUiLanguage();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: "#a283f1ff", // primary-500
        tabBarInactiveTintColor: "#9CA3AF", // gray-400-ish
        tabBarStyle: {
          backgroundColor: "#020617", // bg-background
          borderTopColor: "#1f2937", // dark border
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
    <UILanguageProvider>
      <CrashProvider>
        <RootTabs />
      </CrashProvider>
    </UILanguageProvider>
  );
}
