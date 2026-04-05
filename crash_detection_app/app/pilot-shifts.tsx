import { useRouter } from "expo-router";
import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useUiLanguage } from "../lib/uiLanguage";
import { useCrash } from "../providers/CrashProvider";

export default function PilotShiftsScreen() {
  const router = useRouter();
  const { t } = useUiLanguage();
  const { completedShiftSummaries } = useCrash();

  const formatShiftStatus = (status: string) =>
    status === "active"
      ? t("review.status.active")
      : status === "completed"
      ? t("review.status.completed")
      : t("review.status.pending");

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">{t("shifts.title")}</Text>
        <Text className="mt-2 text-sm text-light-300">{t("shifts.subtitle")}</Text>
      </View>

      {completedShiftSummaries.length === 0 ? (
        <View className="rounded-2xl border border-dark-100 bg-dark-200 p-5">
          <Text className="text-sm text-light-200">{t("shifts.none")}</Text>
        </View>
      ) : (
        completedShiftSummaries.map((shift) => (
          <Pressable
            key={shift.shiftId}
            className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 p-4"
            onPress={() =>
              router.push({
                pathname: "../pilot-review",
                params: { shiftId: shift.shiftId },
              })
            }
          >
            <Text className="text-lg font-semibold text-white">
              {formatShiftStatus(shift.status)}
            </Text>
            <Text className="mt-2 text-sm text-light-200">
              {t("shifts.started")}: {new Date(shift.startedAt).toLocaleString()}
            </Text>
            <Text className="text-sm text-light-200">
              {t("shifts.ended")}:{" "}
              {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : t("shifts.na")}
            </Text>
            <Text className="mt-2 text-sm text-light-200">
              {t("shifts.eventsSummary", {
                total: shift.eventCount,
                unlabeled: shift.unlabeledEventCount,
              })}
            </Text>
            <Text className="text-sm text-light-300">
              {t("shifts.lastExport")}: {shift.lastExportFileName ?? t("shifts.notExported")}
            </Text>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}
