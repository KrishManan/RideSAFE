import React from "react";
import { Text, View } from "react-native";

import { useUiLanguage } from "../lib/uiLanguage";
import { CandidateEvent, EventLabel } from "../types/pilot";
import { PilotLabelPicker } from "./PilotLabelPicker";

type Props = {
  event: CandidateEvent;
  onChangeLabel: (label: EventLabel | null) => void;
};

function formatNoCrashSubtype(subtype: string, t: (key: string) => string): string {
  switch (subtype) {
    case "hard_brake":
      return t("label.hardBrake");
    case "pothole_bump":
      return t("label.potholeBump");
    case "curb_hit":
      return t("label.curbHit");
    case "regular_riding_activity":
      return t("label.regularRiding");
    case "helmet_handling":
      return t("label.helmetHandling");
    default:
      return t("label.unknown");
  }
}

function formatLabel(label: EventLabel | null, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (!label) return t("event.label.unlabeled");
  if (label.kind === "crash") return t("event.label.crash");
  if (label.kind === "unsure") return t("event.label.unsure");

  return t("event.label.noCrash", {
    subtype: formatNoCrashSubtype(label.subtype, t),
  });
}

export function PilotEventCard({ event, onChangeLabel }: Props) {
  const { t } = useUiLanguage();
  const parsed = event.parsedTriggerInfo;
  const maxGText =
    parsed.maxG != null ? `${parsed.maxG.toFixed(2)} g` : t("event.unavailable");
  const uptimeText =
    event.capturedAtUptimeMs != null
      ? `${(event.capturedAtUptimeMs / 1000).toFixed(1)} s uptime`
      : t("event.unavailable");

  return (
    <View
      className={`mb-4 rounded-2xl border p-4 ${
        event.label ? "border-dark-100 bg-dark-200" : "border-amber-400 bg-amber-500/10"
      }`}
    >
      <View className="mb-2 flex-row items-start justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-xs font-semibold uppercase tracking-wide text-light-300">
            {t("event.candidate")}
          </Text>
          <Text className="text-sm font-semibold text-white">
            {new Date(event.receivedAt).toLocaleString()}
          </Text>
          <Text className="mt-1 text-xs text-light-300">
            {formatLabel(event.label, t)}
          </Text>
        </View>

        {event.duplicateSuspected && (
          <View className="rounded-full bg-red-500/15 px-2 py-1">
            <Text className="text-[11px] font-semibold uppercase tracking-wide text-red-300">
              {t("event.duplicate")}
            </Text>
          </View>
        )}
      </View>

      <View className="mb-3 rounded-xl bg-black/20 p-3">
        <Text className="text-xs text-light-300">{t("event.captured")}</Text>
        <Text className="text-sm font-semibold text-white">
          {new Date(event.receivedAt).toLocaleString()}
        </Text>
        <Text className="mt-2 text-xs text-light-300">
          {t("event.maxAcceleration")}
        </Text>
        <Text className="text-lg font-semibold text-emerald-300">{maxGText}</Text>
        <Text className="mt-2 text-xs text-light-300">
          {t("event.firmwareCapture")}
        </Text>
        <Text className="text-sm text-light-100">{uptimeText}</Text>
      </View>

      <View className="mt-3 rounded-xl bg-black/20 p-3">
        <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
          {t("event.data")}
        </Text>
        <Text className="text-xs text-light-200">
          {t("event.reason")}: {parsed.reason ?? t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-200">
          {t("event.triggerAccel")}:{" "}
          {event.triggerAccelG != null ? event.triggerAccelG.toFixed(2) : t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-200">
          {t("event.triggerGyro")}:{" "}
          {event.triggerGyroDps != null ? event.triggerGyroDps.toFixed(1) : t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-200">
          P(C): {parsed.pCrash != null ? parsed.pCrash.toFixed(4) : t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-200">
          P(NC): {parsed.pNonCrash != null ? parsed.pNonCrash.toFixed(4) : t("event.unavailable")}
        </Text>
      </View>

      <View className="mt-3">
        <Text className="text-xs text-light-300">
          {t("event.device")}: {event.deviceName ?? event.deviceId ?? t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-300">
          {t("event.firmware")}: {event.firmwareVersion ?? t("event.unavailable")}
        </Text>
        <Text className="text-xs text-light-300">
          {t("event.imuWindow")}:{" "}
          {event.imuWindowComplete && event.imuWindowSamples && event.imuWindowFeatures
            ? t("event.imuSaved", {
                samples: event.imuWindowSamples,
                features: event.imuWindowFeatures,
              })
            : t("event.pending")}
        </Text>
        <Text className="text-xs text-light-300">
          {t("event.batterySnapshot")}:{" "}
          {event.batteryPercentSnapshot != null
            ? `${event.batteryPercentSnapshot}%${
                event.batteryChargingSnapshot ? ` ${t("event.charging")}` : ""
              }`
            : t("event.unavailable")}
        </Text>
        <Text className="mt-2 text-[11px] text-light-400">{event.rawPayload}</Text>
      </View>

      <PilotLabelPicker value={event.label} onChange={onChangeLabel} />
    </View>
  );
}
