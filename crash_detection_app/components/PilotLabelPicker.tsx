import React from "react";
import { Pressable, Text, View } from "react-native";

import { EventLabel, NoCrashSubtype } from "../types/pilot";

const topLevelOptions: {
  key: "crash" | "no_crash" | "unsure";
  label: string;
}[] = [
  { key: "crash", label: "Crash" },
  { key: "no_crash", label: "No Crash" },
  { key: "unsure", label: "Unsure" },
];

const subtypeOptions: { key: NoCrashSubtype; label: string }[] = [
  { key: "hard_brake", label: "Hard Brake" },
  { key: "pothole_bump", label: "Pothole / Bump" },
  { key: "curb_hit", label: "Curb Hit" },
  { key: "regular_riding_activity", label: "Regular Riding Activity" },
  { key: "helmet_handling", label: "Handling the Helmet" },
  { key: "unknown", label: "Unknown" },
];

type Props = {
  value: EventLabel | null;
  onChange: (value: EventLabel | null) => void;
};

function isTopLevelSelected(value: EventLabel | null, key: "crash" | "no_crash" | "unsure") {
  if (!value) return false;
  return value.kind === key;
}

export function PilotLabelPicker({ value, onChange }: Props) {
  return (
    <View className="mt-3">
      <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
        Label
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
          <Text className="text-sm font-medium text-light-300">Clear</Text>
        </Pressable>
      </View>

      {value?.kind === "no_crash" && (
        <View className="mt-3">
          <Text className="mb-2 text-xs font-semibold uppercase tracking-wide text-light-300">
            No-Crash Type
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
