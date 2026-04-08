import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { PilotEventCard } from "../components/PilotEventCard";
import { AppText } from "../components/ui/AppText";
import { ScrollScreen } from "../components/ui/Screen";
import { useUiLanguage } from "../lib/uiLanguage";
import { uiTokens } from "../lib/uiTokens";
import { useCrash } from "../providers/CrashProvider";
import { EventLabel, ShiftSession } from "../types/pilot";

export default function PilotReviewScreen() {
  const params = useLocalSearchParams<{ shiftId?: string }>();
  const router = useRouter();
  const { t } = useUiLanguage();
  const {
    activeShift,
    getShiftById,
    endShift,
    labelEvent,
    finalizeShiftReview,
    exportShift,
  } = useCrash();
  const [shift, setShift] = useState<ShiftSession | null>(null);

  const targetShiftId =
    typeof params.shiftId === "string" ? params.shiftId : activeShift?.shiftId;

  const refreshShift = useCallback(async () => {
    if (!targetShiftId) {
      setShift(null);
      return;
    }

    const nextShift = await getShiftById(targetShiftId);
    setShift(nextShift);
  }, [getShiftById, targetShiftId]);

  useEffect(() => {
    void refreshShift();
  }, [refreshShift]);

  useEffect(() => {
    if (!targetShiftId) {
      return;
    }

    if (activeShift?.shiftId === targetShiftId) {
      setShift(activeShift);
    }
  }, [activeShift, targetShiftId]);

  useFocusEffect(
    useCallback(() => {
      void refreshShift();
    }, [refreshShift])
  );

  const handleLabelChange = async (eventId: string, label: EventLabel | null) => {
    if (!shift) return;
    const updated = await labelEvent(shift.shiftId, eventId, label);
    if (updated) setShift(updated);
  };

  const handleFinalize = async () => {
    if (!shift) return;

    if (shift.status === "completed" || shift.status === "active") {
      router.push("/");
      return;
    }

    if (shift.unlabeledEventCount > 0) {
      Alert.alert(
        t("review.finishConfirmTitle"),
        t("review.finishConfirmBody", {
          count: shift.unlabeledEventCount,
        }),
        [
          { text: t("review.keepReviewing"), style: "cancel" },
          {
            text: t("review.finishAnyway"),
            onPress: async () => {
              const updated = await finalizeShiftReview(shift.shiftId, {
                allowIncomplete: true,
              });
              if (updated) {
                setShift(updated);
              }
            },
          },
        ]
      );
      return;
    }

    const updated = await finalizeShiftReview(shift.shiftId);
    if (updated) {
      setShift(updated);
      router.push("/");
    }
  };

  const handleEndShift = async () => {
    const updated = await endShift();
    if (updated) {
      setShift(updated);
    }
  };

  const handleExport = async () => {
    if (!shift || shift.status === "active") return;

    const runExport = async () => {
      try {
        const result = await exportShift(shift.shiftId);
        if (result) {
          await refreshShift();
          Alert.alert(
            t("review.exportComplete"),
            t("review.saved", { fileName: result.fileName })
          );
        }
      } catch (error: any) {
        Alert.alert(t("review.exportFailed"), error?.message ?? String(error));
      }
    };

    if (shift.unlabeledEventCount > 0) {
      Alert.alert(
        t("review.exportConfirmTitle"),
        t("review.exportConfirmBody", {
          count: shift.unlabeledEventCount,
        }),
        [
          { text: t("review.keepReviewing"), style: "cancel" },
          {
            text: t("review.exportAnyway"),
            onPress: () => {
              void runExport();
            },
          },
        ]
      );
      return;
    }

    void runExport();
  };

  if (!shift) {
    return (
      <View className="flex-1 items-center justify-center bg-dark-100 px-6">
        <AppText variant="body" className="text-center text-light-200">
          {t("review.none")}
        </AppText>
      </View>
    );
  }

  const sortedEvents = [...shift.events].sort(
    (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
  );
  const formattedShiftStatus =
    shift.status === "active"
      ? t("review.status.active")
      : shift.status === "completed"
      ? t("review.status.completed")
      : t("review.status.pending");

  return (
    <ScrollScreen>
      <View className="mb-6">
        <AppText variant="screenTitle" className="text-white">
          {t("review.title")}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-300">
          {t("review.subtitle")}
        </AppText>
      </View>

      <View
        className="mb-4 border border-dark-100 bg-dark-200"
        style={{
          borderRadius: uiTokens.radius.card,
          padding: uiTokens.spacing.cardPadding,
        }}
      >
        <AppText variant="metaLabel" className="text-light-300">
          {t("review.shiftStatus")}
        </AppText>
        <AppText variant="sectionTitle" className="mt-1 text-white">
          {formattedShiftStatus}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-200">
          {t("review.started")}: {new Date(shift.startedAt).toLocaleString()}
        </AppText>
        <AppText variant="body" className="text-light-200">
          {t("review.ended")}:{" "}
          {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : t("review.stillActive")}
        </AppText>
        <AppText variant="body" className="mt-2 text-light-200">
          {t("review.eventsSummary", {
            total: shift.eventCount,
            unlabeled: shift.unlabeledEventCount,
          })}
        </AppText>
      </View>

      <View className="mb-5 flex-row flex-wrap gap-3">
        <Pressable
          className="justify-center bg-accent"
          style={{
            minHeight: uiTokens.controlMinHeight,
            paddingHorizontal: uiTokens.spacing.buttonHorizontal,
            paddingVertical: uiTokens.spacing.buttonVertical,
            borderRadius: uiTokens.radius.pill,
          }}
          onPress={handleFinalize}
        >
          <AppText variant="button" className="text-center text-white">
            {shift.status === "completed" ? t("review.backHome") : t("review.finish")}
          </AppText>
        </Pressable>

        {shift.status === "active" && (
          <Pressable
            className="justify-center bg-red-600/90"
            style={{
              minHeight: uiTokens.controlMinHeight,
              paddingHorizontal: uiTokens.spacing.buttonHorizontal,
              paddingVertical: uiTokens.spacing.buttonVertical,
              borderRadius: uiTokens.radius.pill,
            }}
            onPress={handleEndShift}
          >
            <AppText variant="button" className="text-center text-white">
              {t("review.endShift")}
            </AppText>
          </Pressable>
        )}

        {shift.status !== "active" && (
          <Pressable
            className="justify-center border border-accent"
            style={{
              minHeight: uiTokens.controlMinHeight,
              paddingHorizontal: uiTokens.spacing.buttonHorizontal,
              paddingVertical: uiTokens.spacing.buttonVertical,
              borderRadius: uiTokens.radius.pill,
            }}
            onPress={handleExport}
          >
            <AppText variant="button" className="text-center text-white">
              {t("review.export")}
            </AppText>
          </Pressable>
        )}

        <Pressable
          className="justify-center border border-dark-100"
          style={{
            minHeight: uiTokens.controlMinHeight,
            paddingHorizontal: uiTokens.spacing.buttonHorizontal,
            paddingVertical: uiTokens.spacing.buttonVertical,
            borderRadius: uiTokens.radius.pill,
          }}
          onPress={() => router.push("../pilot-shifts")}
        >
          <AppText variant="button" className="text-center text-light-100">
            {t("review.shiftHistory")}
          </AppText>
        </Pressable>
      </View>

      {sortedEvents.length === 0 ? (
        <View
          className="border border-dark-100 bg-dark-200"
          style={{
            borderRadius: uiTokens.radius.card,
            padding: uiTokens.spacing.cardPadding,
          }}
        >
          <AppText variant="body" className="text-light-200">
            {t("review.noEvents")}
          </AppText>
        </View>
      ) : (
        sortedEvents.map((event) => (
          <PilotEventCard
            key={event.eventId}
            event={event}
            onChangeLabel={(label) => void handleLabelChange(event.eventId, label)}
          />
        ))
      )}
    </ScrollScreen>
  );
}
