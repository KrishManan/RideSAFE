import React from "react";
import { Pressable, View } from "react-native";

import { AppText } from "./ui/AppText";
import { useUiLanguage } from "../lib/uiLanguage";
import { uiTokens } from "../lib/uiTokens";
import { EventLabel, NoCrashSubtype } from "../types/pilot";

type Props = {
  value: EventLabel | null;
  onChange: (value: EventLabel | null) => void;
};

function useTopLevelOptions(t: (key: string) => string) {
  return [
    { key: "crash" as const, label: t("label.crash") },
    { key: "no_crash" as const, label: t("label.noCrash") },
    { key: "unsure" as const, label: t("label.unsure") },
  ];
}

function useSubtypeOptions(t: (key: string) => string) {
  return [
    { key: "hard_brake" as NoCrashSubtype, label: t("label.hardBrake") },
    { key: "pothole_bump" as NoCrashSubtype, label: t("label.potholeBump") },
    { key: "curb_hit" as NoCrashSubtype, label: t("label.curbHit") },
    {
      key: "regular_riding_activity" as NoCrashSubtype,
      label: t("label.regularRiding"),
    },
    {
      key: "helmet_handling" as NoCrashSubtype,
      label: t("label.helmetHandling"),
    },
    { key: "unknown" as NoCrashSubtype, label: t("label.unknown") },
  ];
}

function isTopLevelSelected(
  value: EventLabel | null,
  key: "crash" | "no_crash" | "unsure"
) {
  if (!value) return false;
  return value.kind === key;
}

export function PilotLabelPicker({ value, onChange }: Props) {
  const { t } = useUiLanguage();
  const topLevelOptions = useTopLevelOptions(t);
  const subtypeOptions = useSubtypeOptions(t);

  return (
    <View className="mt-3">
      <AppText variant="metaLabel" className="mb-2 text-light-300">
        {t("label.title")}
      </AppText>

      <View className="flex-row flex-wrap gap-2">
        {topLevelOptions.map((option) => (
          <Pressable
            key={option.key}
            className={`justify-center border ${
              isTopLevelSelected(value, option.key)
                ? "border-accent bg-accent/20"
                : "border-dark-100 bg-dark-100/40"
            }`}
            style={{
              minHeight: uiTokens.compactControlMinHeight,
              paddingHorizontal: uiTokens.spacing.buttonHorizontal,
              paddingVertical: 8,
              borderRadius: uiTokens.radius.pill,
            }}
            onPress={() => {
              if (option.key === "crash") {
                onChange({ kind: "crash" });
                return;
              }

              if (option.key === "unsure") {
                onChange({ kind: "unsure" });
                return;
              }

              onChange({
                kind: "no_crash",
                subtype:
                  value?.kind === "no_crash" ? value.subtype : "unknown",
                });
            }}
          >
            <AppText variant="button" className="text-center text-white">
              {option.label}
            </AppText>
          </Pressable>
        ))}

        <Pressable
          className="justify-center border border-dark-100 bg-dark-100/40"
          style={{
            minHeight: uiTokens.compactControlMinHeight,
            paddingHorizontal: uiTokens.spacing.buttonHorizontal,
            paddingVertical: 8,
            borderRadius: uiTokens.radius.pill,
          }}
          onPress={() => onChange(null)}
        >
          <AppText variant="button" className="text-center text-light-300">
            {t("label.clear")}
          </AppText>
        </Pressable>
      </View>

      {value?.kind === "no_crash" && (
        <View className="mt-3">
          <AppText variant="metaLabel" className="mb-2 text-light-300">
            {t("label.noCrashType")}
          </AppText>

          <View className="flex-row flex-wrap gap-2">
            {subtypeOptions.map((option) => (
              <Pressable
                key={option.key}
                className={`justify-center border ${
                  value.subtype === option.key
                    ? "border-emerald-400 bg-emerald-500/20"
                    : "border-dark-100 bg-dark-100/40"
                }`}
                style={{
                  minHeight: uiTokens.compactControlMinHeight,
                  paddingHorizontal: uiTokens.spacing.buttonHorizontal,
                  paddingVertical: 8,
                  borderRadius: uiTokens.radius.pill,
                }}
                onPress={() =>
                  onChange({
                    kind: "no_crash",
                    subtype: option.key,
                  })
                }
              >
                <AppText variant="button" className="text-center text-white">
                  {option.label}
                </AppText>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}
