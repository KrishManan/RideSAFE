// app/_layout.tsx
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import '../global.css';
import { CrashProvider } from "../providers/CrashProvider";
import "../providers/crashNotifeeRuntime";

export default function RootLayout() {
  return (
    <CrashProvider>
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
            title: "Home",
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="home-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="device"
          options={{
            title: "Device",
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="hardware-chip-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="emergency"
          options={{
            title: "Emergency",
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="call-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="debug"
          options={{
            title: "Debug",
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
    </CrashProvider>
  );
}
