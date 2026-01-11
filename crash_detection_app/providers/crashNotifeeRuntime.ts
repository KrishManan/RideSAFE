// providers/crashNotifeeRuntime.ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import notifee, {
  AndroidCategory,
  AndroidImportance,
  AndroidVisibility,
  EventType,
  TimestampTrigger,
  TriggerType,
} from "@notifee/react-native";
import { PermissionsAndroid, Platform } from "react-native";
import RNImmediatePhoneCall from "react-native-immediate-phone-call";
import { SendDirectSms } from "react-native-send-direct-sms";

// 🚨 IMPORTANT: new channel id so we don't get stuck with an old DEFAULT-importance channel
const NOTIF_CHANNEL_ID = "crash-alerts-v2";

const NOTIF_ID_CRASH = "crash-alert";
const NOTIF_ID_TIMEOUT = "crash-alert-timeout";

// must match CrashProvider storage keys
const STORAGE_KEYS = {
  emergencyNumber: "ridesafe_emergency_number_v1",
  emergencyMessage: "ridesafe_emergency_message_v1",
  crashActive: "ridesafe_crash_active_v1",
  crashStartedAt: "ridesafe_crash_started_at_v1",
  pendingCall: "ridesafe_pending_call_v1",
};

async function ensureCrashChannel() {
  if (Platform.OS !== "android") return;

  // Channel importance is "sticky". If a channel existed before with lower importance,
  // Android won't upgrade it. That's why we version the channel id.
  await notifee.createChannel({
    id: NOTIF_CHANNEL_ID,
    name: "Crash Alerts",
    importance: AndroidImportance.HIGH,
    vibration: true,
    lights: true,
  });
}

function cleanNumber(raw: string) {
  return raw.replace(/[^\d+]/g, "");
}

/**
 * Primary crash notification:
 * - NO foreground service (avoids Android 14 FGS-start restriction)
 * - fullScreenAction requests full-screen UI
 * - action buttons explicitly launch the app
 */
export async function showCrashNotification() {
  await ensureCrashChannel();

  await notifee.displayNotification({
    id: NOTIF_ID_CRASH,
    title: "RideSAFE Crash Detected",
    body: "Are you OK? Tap an option within 10 seconds.",
    android: {
      channelId: NOTIF_CHANNEL_ID,
      category: AndroidCategory.CALL,
      importance: AndroidImportance.HIGH,
      visibility: AndroidVisibility.PUBLIC,

      // ✅ Request full-screen UI (system may still decide)
      fullScreenAction: { id: "default", launchActivity: "default" },

      // ✅ Tapping the notification opens the app
      pressAction: { id: "default", launchActivity: "default" },

      // ✅ Action taps should ALSO open the app (critical on Samsung)
      actions: [
        { title: "✅ YES (I’m OK)", pressAction: { id: "OK", launchActivity: "default" } },
        { title: "🚑 NO (Get Help)", pressAction: { id: "HELP", launchActivity: "default" } },
      ],

      ongoing: true,
      autoCancel: false,

      // Helps ensure heads-up delivery on some OEMs
      vibrationPattern: [300,500],
    },
  });
}

/**
 * Escalation notification after timeout.
 * We use a trigger so it can fire even if JS timers are frozen.
 */
export async function scheduleCrashTimeoutEscalation(msFromNow: number) {
  await ensureCrashChannel();

  const trigger: TimestampTrigger = {
    type: TriggerType.TIMESTAMP,
    timestamp: Date.now() + msFromNow,
    alarmManager: {
      allowWhileIdle: true,
    },
  };

  await notifee.createTriggerNotification(
    {
      id: NOTIF_ID_TIMEOUT,
      title: "RideSAFE: No response",
      body: "Opening RideSAFE to place the emergency call.",
      android: {
        channelId: NOTIF_CHANNEL_ID,
        category: AndroidCategory.CALL,
        importance: AndroidImportance.HIGH,
        visibility: AndroidVisibility.PUBLIC,

        fullScreenAction: { id: "default", launchActivity: "default" },
        pressAction: { id: "default", launchActivity: "default" },

        actions: [
          { title: "OPEN", pressAction: { id: "OPEN", launchActivity: "default" } },
        ],

        autoCancel: true,
        vibrationPattern: [300,500],
      },
    },
    trigger
  );
}

export async function cancelCrashTimeoutEscalation() {
  try {
    await notifee.cancelTriggerNotification(NOTIF_ID_TIMEOUT);
  } catch {}
}

export async function stopCrashNotificationAndService() {
  // We no longer rely on a foreground service for crash alerts.
  // Still safe to call:
  try {
    await notifee.stopForegroundService();
  } catch {}

  try {
    await notifee.cancelNotification(NOTIF_ID_CRASH);
  } catch {}

  try {
    await notifee.cancelNotification(NOTIF_ID_TIMEOUT);
  } catch {}
}

export async function setCrashInactive() {
  await AsyncStorage.setItem(STORAGE_KEYS.crashActive, "0");
}

export async function setPendingCall(val: "0" | "1") {
  await AsyncStorage.setItem(STORAGE_KEYS.pendingCall, val);
}

/**
 * Background/headless emergency actions:
 * - ONLY works if permissions already granted (no prompts here).
 * - On many Android 14 devices, direct calling from background is unreliable.
 * - Still try; main fallback is “bring app forward, then call from foreground”.
 */
async function triggerEmergencyActionsHeadless() {
  const [rawNumber, msg] = await Promise.all([
    AsyncStorage.getItem(STORAGE_KEYS.emergencyNumber),
    AsyncStorage.getItem(STORAGE_KEYS.emergencyMessage),
  ]);

  const number = cleanNumber(rawNumber ?? "");
  const body = (msg ?? "").trim();

  if (!number) return;

  if (Platform.OS === "android") {
    const callOk = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.CALL_PHONE
    );
    const smsOk = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.SEND_SMS
    );

    if (callOk) {
      try {
        RNImmediatePhoneCall.immediatePhoneCall(number);
      } catch {}
    }

    if (smsOk && body) {
      try {
        await SendDirectSms(number, body);
      } catch {}
    }
  }
}

/**
 * Called by CrashProvider when a crash arrives while backgrounded.
 * - Shows crash notification
 * - Schedules timeout escalation
 */
export async function startBackgroundCrashUX() {
  await AsyncStorage.multiSet([
    [STORAGE_KEYS.crashActive, "1"],
    [STORAGE_KEYS.crashStartedAt, String(Date.now())],
    [STORAGE_KEYS.pendingCall, "0"],
  ]);

  await showCrashNotification();
  await scheduleCrashTimeoutEscalation(10_000);
}

/**
 * Background events:
 * - If timeout notif is delivered → mark pending call (so foreground can execute)
 * - If user presses HELP → mark pending call and try headless actions
 * - If user presses OK → cancel everything
 */
notifee.onBackgroundEvent(async ({ type, detail }) => {
  if (type === EventType.DELIVERED) {
    const id = detail.notification?.id;
    if (id === NOTIF_ID_TIMEOUT) {
      await setPendingCall("1");
      // optional: still try headless actions
      await triggerEmergencyActionsHeadless();
    }
    return;
  }

  if (type !== EventType.ACTION_PRESS) return;

  const id = detail.pressAction?.id;

  if (id === "OK") {
    await setPendingCall("0");
    await setCrashInactive();
    await cancelCrashTimeoutEscalation();
    await stopCrashNotificationAndService();
    return;
  }

  if (id === "HELP") {
    await setPendingCall("1");
    await setCrashInactive();
    await cancelCrashTimeoutEscalation();
    await stopCrashNotificationAndService();
    await triggerEmergencyActionsHeadless();
    return;
  }
});
