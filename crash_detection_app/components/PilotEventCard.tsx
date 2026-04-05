import React from "react";
import { Text, View } from "react-native";

import { CandidateEvent, EventLabel } from "../types/pilot";
import { PilotLabelPicker } from "./PilotLabelPicker";

type Props = {
  event: CandidateEvent;
  onChangeLabel: (label: EventLabel | null) => void;
};

function formatNoCrashSubtype(subtype: string): string {
  switch (subtype) {
    case "regular_riding_activity":
      return "Regular Riding Activity";
    case "helmet_handling":
      return "Handling the Helmet";
    default:
      return subtype
        .replace(/_/g, " ")
        .replace(/\b\w/g, (char) => char.toUpperCase());
  }
}

function formatLabel(label: EventLabel | null): string {
  if (!label) return "Unlabeled";
  if (label.kind === "crash") return "Crash";
  if (label.kind === "unsure") return "Unsure";

  return `No Crash - ${formatNoCrashSubtype(label.subtype)}`;
}

export function PilotEventCard({ event, onChangeLabel }: Props) {
  const parsed = event.parsedTriggerInfo;
  const maxGText =
    parsed.maxG != null ? `${parsed.maxG.toFixed(2)} g` : "Unavailable";
  const uptimeText =
    event.capturedAtUptimeMs != null
      ? `${(event.capturedAtUptimeMs / 1000).toFixed(1)} s uptime`
      : "Unavailable";

  return (
    <View
      className={`mb-4 rounded-2xl border p-4 ${
        event.label ? "border-dark-100 bg-dark-200" : "border-amber-400 bg-amber-500/10"
      }`}
    >
      <View className="mb-2 flex-row items-start justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-xs font-semibold uppercase tracking-wide text-light-300">
            Candidate Event
          </Text>
          <Text className="text-sm font-semibold text-white">
            {new Date(event.receivedAt).toLocaleString()}
          </Text>
          <Text className="mt-1 text-xs text-light-300">{formatLabel(event.label)}</Text>
        </View>

        {event.duplicateSuspected && (
          <View className="rounded-full bg-red-500/15 px-2 py-1">
            <Text className="text-[11px] font-semibold uppercase tracking-wide text-red-300">
              Duplicate?
            </Text>
          </View>
        )}
      </View>

      <View className="mb-3 rounded-xl bg-black/20 p-3">
        <Text className="text-xs text-light-300">Captured</Text>
        <Text className="text-sm font-semibold text-white">
          {new Date(event.receivedAt).toLocaleString()}
        </Text>
        <Text className="mt-2 text-xs text-light-300">Maximum Acceleration</Text>
        <Text className="text-lg font-semibold text-emerald-300">{maxGText}</Text>
        <Text className="mt-2 text-xs text-light-300">Firmware Capture Time</Text>
        <Text className="text-sm text-light-100">{uptimeText}</Text>
      </View>

      <View className="mt-3 rounded-xl bg-black/20 p-3">
        <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
          Candidate Event Data
        </Text>
        <Text className="text-xs text-light-200">
          Reason: {parsed.reason ?? "Unavailable"}
        </Text>
        <Text className="text-xs text-light-200">
          Trigger accel: {event.triggerAccelG != null ? event.triggerAccelG.toFixed(2) : "Unavailable"}
        </Text>
        <Text className="text-xs text-light-200">
          Trigger gyro: {event.triggerGyroDps != null ? event.triggerGyroDps.toFixed(1) : "Unavailable"}
        </Text>
        <Text className="text-xs text-light-200">
          P(C): {parsed.pCrash != null ? parsed.pCrash.toFixed(4) : "Unavailable"}
        </Text>
        <Text className="text-xs text-light-200">
          P(NC):{" "}
          {parsed.pNonCrash != null ? parsed.pNonCrash.toFixed(4) : "Unavailable"}
        </Text>
      </View>

      <View className="mt-3">
        <Text className="text-xs text-light-300">
          Device: {event.deviceName ?? event.deviceId ?? "Unavailable"}
        </Text>
        <Text className="text-xs text-light-300">
          Firmware: {event.firmwareVersion ?? "Unavailable"}
        </Text>
        <Text className="text-xs text-light-300">
          IMU window:{" "}
          {event.imuWindowComplete && event.imuWindowSamples && event.imuWindowFeatures
            ? `${event.imuWindowSamples} x ${event.imuWindowFeatures} saved`
            : "Pending / unavailable"}
        </Text>
        <Text className="text-xs text-light-300">
          Battery snapshot:{" "}
          {event.batteryPercentSnapshot != null
            ? `${event.batteryPercentSnapshot}%${
                event.batteryChargingSnapshot ? " charging" : ""
              }`
            : "Unavailable"}
        </Text>
        <Text className="mt-2 text-[11px] text-light-400">{event.rawPayload}</Text>
      </View>

      <PilotLabelPicker value={event.label} onChange={onChangeLabel} />
    </View>
  );
}
