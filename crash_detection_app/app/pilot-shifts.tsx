import { useRouter } from "expo-router";
import React from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../components/ui/AppText";
import { ScrollScreen } from "../components/ui/Screen";
import { useUiLanguage } from "../lib/uiLanguage";
import { uiTokens } from "../lib/uiTokens";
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
    <ScrollScreen>
      <View className="mb-6">
        <AppText variant="screenTitle" className="text-white">
          {t("shifts.title")}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-300">
          {t("shifts.subtitle")}
        </AppText>
      </View>

      {completedShiftSummaries.length === 0 ? (
        <View
          className="border border-dark-100 bg-dark-200"
          style={{
            borderRadius: uiTokens.radius.card,
            padding: uiTokens.spacing.cardPadding,
          }}
        >
          <AppText variant="body" className="text-light-200">
            {t("shifts.none")}
          </AppText>
        </View>
      ) : (
        completedShiftSummaries.map((shift) => (
          <Pressable
            key={shift.shiftId}
            className="mb-4 border border-dark-100 bg-dark-200"
            style={{
              borderRadius: uiTokens.radius.card,
              padding: uiTokens.spacing.cardPadding,
            }}
            onPress={() =>
              router.push({
                pathname: "../pilot-review",
                params: { shiftId: shift.shiftId },
              })
            }
          >
            <AppText variant="sectionTitle" className="text-white">
              {formatShiftStatus(shift.status)}
            </AppText>
            <AppText variant="body" className="mt-2 text-light-200">
              {t("shifts.started")}: {new Date(shift.startedAt).toLocaleString()}
            </AppText>
            <AppText variant="body" className="text-light-200">
              {t("shifts.ended")}:{" "}
              {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : t("shifts.na")}
            </AppText>
            <AppText variant="body" className="mt-2 text-light-200">
              {t("shifts.eventsSummary", {
                total: shift.eventCount,
                unlabeled: shift.unlabeledEventCount,
              })}
            </AppText>
            <AppText variant="caption" className="text-light-300">
              {t("shifts.lastExport")}: {shift.lastExportFileName ?? t("shifts.notExported")}
            </AppText>
          </Pressable>
        ))
      )}
    </ScrollScreen>
  );
}
