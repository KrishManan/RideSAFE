import { useRouter } from "expo-router";
import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useCrash } from "../providers/CrashProvider";

export default function PilotShiftsScreen() {
  const router = useRouter();
  const { completedShiftSummaries } = useCrash();
  const formatShiftStatus = (status: string) =>
    status
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");

  return (
    <ScrollView className="flex-1 bg-dark-100 px-4 pt-10">
      <View className="mb-6">
        <Text className="text-2xl font-semibold text-white">Shift History</Text>
        <Text className="mt-2 text-sm text-light-300">
          Completed and review-pending pilot shifts stay available here for later
          export and follow-up.
        </Text>
      </View>

      {completedShiftSummaries.length === 0 ? (
        <View className="rounded-2xl border border-dark-100 bg-dark-200 p-5">
          <Text className="text-sm text-light-200">
            No completed or ended pilot shifts yet.
          </Text>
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
              Started: {new Date(shift.startedAt).toLocaleString()}
            </Text>
            <Text className="text-sm text-light-200">
              Ended: {shift.endedAt ? new Date(shift.endedAt).toLocaleString() : "N/A"}
            </Text>
            <Text className="mt-2 text-sm text-light-200">
              Events: {shift.eventCount} total, {shift.unlabeledEventCount} unlabeled
            </Text>
            <Text className="text-sm text-light-300">
              Last export: {shift.lastExportFileName ?? "Not exported yet"}
            </Text>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}
