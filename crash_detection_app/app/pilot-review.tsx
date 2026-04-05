import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";

import { PilotEventCard } from "../components/PilotEventCard";
import { useCrash } from "../providers/CrashProvider";
import { EventLabel, ShiftSession } from "../types/pilot";

export default function PilotReviewScreen() {
  const params = useLocalSearchParams<{ shiftId?: string }>();
  const router = useRouter();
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

    if (shift.status === "completed") {
      router.push("/");
      return;
    }

    if (shift.status === "active") {
      router.push("/");
      return;
    }

    if (shift.unlabeledEventCount > 0) {
      Alert.alert(
        "Finish review with unlabeled events?",
        `${shift.unlabeledEventCount} events are still unlabeled. You can finish anyway or go back and label them.`,
        [
          { text: "Keep Reviewing", style: "cancel" },
          {
            text: "Finish Anyway",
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
    if (!shift) return;

    if (shift.status === "active") {
      return;
    }

    const runExport = async () => {
      try {
        const result = await exportShift(shift.shiftId);
        if (result) {
          await refreshShift();
          Alert.alert("Export complete", `Saved ${result.fileName}`);
        }
      } catch (error: any) {
        Alert.alert("Export failed", error?.message ?? String(error));
      }
    };

    if (shift.unlabeledEventCount > 0) {
      Alert.alert(
        "Export with unlabeled events?",
        `${shift.unlabeledEventCount} events are still unlabeled. You can export anyway or go back and label them first.`,
        [
          { text: "Keep Reviewing", style: "cancel" },
          {
            text: "Export Anyway",
            onPress: () => {
              void runExport();
            },
          },
        ]
      );
      return;
    }

    try {
      await runExport();
    } catch {
      // runExport already handles user-facing errors
    }
  };

  if (!shift) {
    return (
      <View className="flex-1 items-center justify-center bg-dark-100 px-6">
        <Text className="text-center text-base text-light-200">
          No pilot shift selected.
        </Text>
      </View>
    );
  }

  const sortedEvents = [...shift.events].sort(
    (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
  );
  const formattedShiftStatus = shift.status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">Shift Review</Text>
        <Text className="mt-2 text-sm text-light-300">
          Review and label every candidate event from this shift. Unlabeled events
          stay highlighted until you finish.
        </Text>
      </View>

      <View className="mb-4 rounded-2xl border border-dark-100 bg-dark-200 p-4">
        <Text className="text-xs uppercase tracking-wide text-light-300">
          Shift Status
        </Text>
        <Text className="mt-1 text-lg font-semibold text-white">
          {formattedShiftStatus}
        </Text>
        <Text className="mt-2 text-sm text-light-200">
          Started: {new Date(shift.startedAt).toLocaleString()}
        </Text>
        <Text className="text-sm text-light-200">
          Ended: {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : "Still active"}
        </Text>
        <Text className="mt-2 text-sm text-light-200">
          Events: {shift.eventCount} total, {shift.unlabeledEventCount} unlabeled
        </Text>
      </View>

      <View className="mb-5 flex-row flex-wrap gap-3">
        <Pressable
          className="rounded-full bg-accent px-4 py-3"
          onPress={handleFinalize}
        >
          <Text className="text-sm font-semibold text-white">
            {shift.status === "completed" ? "Back to Home" : "Finish Review"}
          </Text>
        </Pressable>

        {shift.status === "active" && (
          <Pressable
            className="rounded-full bg-red-600/90 px-4 py-3"
            onPress={handleEndShift}
          >
            <Text className="text-sm font-semibold text-white">End Shift</Text>
          </Pressable>
        )}

        {shift.status !== "active" && (
          <Pressable
            className="rounded-full border border-accent px-4 py-3"
            onPress={handleExport}
          >
            <Text className="text-sm font-semibold text-white">Export JSON</Text>
          </Pressable>
        )}

        <Pressable
          className="rounded-full border border-dark-100 px-4 py-3"
          onPress={() => router.push("../pilot-shifts")}
        >
          <Text className="text-sm font-semibold text-light-100">
            Shift History
          </Text>
        </Pressable>
      </View>

      {sortedEvents.length === 0 ? (
        <View className="rounded-2xl border border-dark-100 bg-dark-200 p-5">
          <Text className="text-sm text-light-200">
            No candidate events were recorded for this shift.
          </Text>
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
