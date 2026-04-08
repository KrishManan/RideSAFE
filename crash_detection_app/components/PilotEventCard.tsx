import React from "react";
import { View } from "react-native";

import { AppText } from "./ui/AppText";
import { useUiLanguage } from "../lib/uiLanguage";
import { uiTokens } from "../lib/uiTokens";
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
      className={`mb-4 border ${
        event.label ? "border-dark-100 bg-dark-200" : "border-amber-400 bg-amber-500/10"
      }`}
      style={{
        borderRadius: uiTokens.radius.card,
        padding: uiTokens.spacing.cardPadding,
      }}
    >
      <View className="mb-2 flex-row items-start justify-between">
        <View className="flex-1 pr-3">
          <AppText variant="metaLabel" className="text-light-300">
            {t("event.candidate")}
          </AppText>
          <AppText variant="bodyStrong" className="text-white">
            {new Date(event.receivedAt).toLocaleString()}
          </AppText>
          <AppText variant="caption" className="mt-1 text-light-300">
            {formatLabel(event.label, t)}
          </AppText>
        </View>

        {event.duplicateSuspected && (
          <View
            className="bg-red-500/15"
            style={{
              borderRadius: uiTokens.radius.pill,
              paddingHorizontal: uiTokens.spacing.chipHorizontal,
              paddingVertical: uiTokens.spacing.chipVertical,
            }}
          >
            <AppText variant="chip" className="text-red-300">
              {t("event.duplicate")}
            </AppText>
          </View>
        )}
      </View>

      <View
        className="mb-3 bg-black/20"
        style={{
          borderRadius: uiTokens.radius.innerCard,
          padding: uiTokens.spacing.innerCardPadding,
        }}
      >
        <AppText variant="caption" className="text-light-300">
          {t("event.captured")}
        </AppText>
        <AppText variant="bodyStrong" className="text-white">
          {new Date(event.receivedAt).toLocaleString()}
        </AppText>
        <AppText variant="caption" className="mt-2 text-light-300">
          {t("event.maxAcceleration")}
        </AppText>
        <AppText variant="sectionTitle" className="text-emerald-300">
          {maxGText}
        </AppText>
        <AppText variant="caption" className="mt-2 text-light-300">
          {t("event.firmwareCapture")}
        </AppText>
        <AppText variant="body" className="text-light-100">
          {uptimeText}
        </AppText>
      </View>

      <View
        className="mt-3 bg-black/20"
        style={{
          borderRadius: uiTokens.radius.innerCard,
          padding: uiTokens.spacing.innerCardPadding,
        }}
      >
        <AppText variant="metaLabel" className="mb-2 text-light-300">
          {t("event.data")}
        </AppText>
        <AppText variant="caption" className="text-light-200">
          {t("event.reason")}: {parsed.reason ?? t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-200">
          {t("event.triggerAccel")}:{" "}
          {event.triggerAccelG != null ? event.triggerAccelG.toFixed(2) : t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-200">
          {t("event.triggerGyro")}:{" "}
          {event.triggerGyroDps != null ? event.triggerGyroDps.toFixed(1) : t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-200">
          P(C): {parsed.pCrash != null ? parsed.pCrash.toFixed(4) : t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-200">
          P(NC): {parsed.pNonCrash != null ? parsed.pNonCrash.toFixed(4) : t("event.unavailable")}
        </AppText>
      </View>

      <View className="mt-3">
        <AppText variant="caption" className="text-light-300">
          {t("event.device")}: {event.deviceName ?? event.deviceId ?? t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("event.firmware")}: {event.firmwareVersion ?? t("event.unavailable")}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("event.imuWindow")}:{" "}
          {event.imuWindowComplete && event.imuWindowSamples && event.imuWindowFeatures
            ? t("event.imuSaved", {
                samples: event.imuWindowSamples,
                features: event.imuWindowFeatures,
              })
            : t("event.pending")}
        </AppText>
        <AppText variant="caption" className="text-light-300">
          {t("event.batterySnapshot")}:{" "}
          {event.batteryPercentSnapshot != null
            ? `${event.batteryPercentSnapshot}%${
                event.batteryChargingSnapshot ? ` ${t("event.charging")}` : ""
              }`
            : t("event.unavailable")}
        </AppText>
        <AppText variant="mono" className="mt-2 text-light-400">
          {event.rawPayload}
        </AppText>
      </View>

      <PilotLabelPicker value={event.label} onChange={onChangeLabel} />
    </View>
  );
}
