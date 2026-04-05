import React from "react";
import { Pressable, Text, View } from "react-native";

import { useUiLanguage } from "../lib/uiLanguage";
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
      <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
        {t("label.title")}
      </Text>

      <View className="flex-row flex-wrap gap-2">
        {topLevelOptions.map((option) => (
          <Pressable
            key={option.key}
            className={`rounded-full border px-3 py-2 ${
              isTopLevelSelected(value, option.key)
                ? "border-accent bg-accent/20"
                : "border-dark-100 bg-dark-100/40"
            }`}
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
            <Text className="text-sm font-medium text-white">{option.label}</Text>
          </Pressable>
        ))}

        <Pressable
          className="rounded-full border border-dark-100 bg-dark-100/40 px-3 py-2"
          onPress={() => onChange(null)}
        >
          <Text className="text-sm font-medium text-light-300">
            {t("label.clear")}
          </Text>
        </Pressable>
      </View>

      {value?.kind === "no_crash" && (
        <View className="mt-3">
          <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
            {t("label.noCrashType")}
          </Text>

          <View className="flex-row flex-wrap gap-2">
            {subtypeOptions.map((option) => (
              <Pressable
                key={option.key}
                className={`rounded-full border px-3 py-2 ${
                  value.subtype === option.key
                    ? "border-emerald-400 bg-emerald-500/20"
                    : "border-dark-100 bg-dark-100/40"
                }`}
                onPress={() =>
                  onChange({
                    kind: "no_crash",
                    subtype: option.key,
                  })
                }
              >
                <Text className="text-sm font-medium text-white">{option.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}
