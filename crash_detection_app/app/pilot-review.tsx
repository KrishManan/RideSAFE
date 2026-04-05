import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";

import { PilotEventCard } from "../components/PilotEventCard";
import { useUiLanguage } from "../lib/uiLanguage";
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
        <Text className="text-center text-base text-light-200">
          {t("review.none")}
        </Text>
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
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">{t("review.title")}</Text>
        <Text className="mt-2 text-sm text-light-300">{t("review.subtitle")}</Text>
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 p-4">
        <Text className="text-xs uppercase tracking-wide text-light-300">
          {t("review.shiftStatus")}
        </Text>
        <Text className="mt-1 text-lg font-semibold text-white">
          {formattedShiftStatus}
        </Text>
        <Text className="mt-2 text-sm text-light-200">
          {t("review.started")}: {new Date(shift.startedAt).toLocaleString()}
        </Text>
        <Text className="text-sm text-light-200">
          {t("review.ended")}:{" "}
          {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : t("review.stillActive")}
        </Text>
        <Text className="mt-2 text-sm text-light-200">
          {t("review.eventsSummary", {
            total: shift.eventCount,
            unlabeled: shift.unlabeledEventCount,
          })}
        </Text>
      </View>

      <View className="mb-5 flex-row flex-wrap gap-3">
        <Pressable
          className="rounded-full bg-accent px-4 py-3"
          onPress={handleFinalize}
        >
          <Text className="text-sm font-semibold text-white">
            {shift.status === "completed" ? t("review.backHome") : t("review.finish")}
          </Text>
        </Pressable>

        {shift.status === "active" && (
          <Pressable
            className="rounded-full bg-red-600/90 px-4 py-3"
            onPress={handleEndShift}
          >
            <Text className="text-sm font-semibold text-white">
              {t("review.endShift")}
            </Text>
          </Pressable>
        )}

        {shift.status !== "active" && (
          <Pressable
            className="rounded-full border border-accent px-4 py-3"
            onPress={handleExport}
          >
            <Text className="text-sm font-semibold text-white">
              {t("review.export")}
            </Text>
          </Pressable>
        )}

        <Pressable
          className="rounded-full border border-dark-100 px-4 py-3"
          onPress={() => router.push("../pilot-shifts")}
        >
          <Text className="text-sm font-semibold text-light-100">
            {t("review.shiftHistory")}
          </Text>
        </Pressable>
      </View>

      {sortedEvents.length === 0 ? (
        <View className="rounded-2xl border border-dark-100 bg-dark-200 p-5">
          <Text className="text-sm text-light-200">{t("review.noEvents")}</Text>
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
    </ScrollView>
  );
}
