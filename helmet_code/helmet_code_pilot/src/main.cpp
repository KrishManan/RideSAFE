// IMPORTANT: Must be the FIRST include for Arduino_TensorFlowLite_ESP32
#include <TensorFlowLite_ESP32.h>

#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <math.h>
#include <esp_mac.h>
#include <esp_sleep.h>

#include <ICM42670P.h>   // TDK/Invensense ICM-42670P official library

// TFLite Micro (Arduino style)
#include "tensorflow/lite/micro/all_ops_resolver.h"
#include "tensorflow/lite/micro/micro_error_reporter.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/micro/system_setup.h"
#include "tensorflow/lite/schema/schema_generated.h"

#include "model_int8.h"  // (g_crash_model + g_crash_model_len)

/* ======== IMU instance (I2C, AP_SDO low → addr 0x68) ======== */
ICM42670 IMU(Wire, 0);

/* ======== BLE Server Name ======== */
#define BLE_NAME    "RideSAFE-Pilot-v1"

static const char* FIRMWARE_BUILD_NAME = "ridesafe_pilot";
static const char* FIRMWARE_VERSION = "pilot_v1";
static const char* MODEL_VERSION = "model_int8_current";
static const char* PILOT_SCHEMA_VERSION = "pilot_fw_v1";

/* ======== BLE UUIDs ======== */
#define SVC_UUID        "12345678-1234-1234-1234-1234567890ab"
#define STATE_TX_UUID   "12345678-1234-1234-1234-1234567890ad"
#define CRASH_TX_UUID   "12345678-1234-1234-1234-1234567890ae"
#define BATT_TX_UUID    "12345678-1234-1234-1234-1234567890af"

/* ======== Globals (BLE) ======== */
static NimBLEServer*          gServer;
static NimBLECharacteristic*  gStateChar;
static NimBLECharacteristic*  gCrashChar;
static NimBLECharacteristic*  gBattChar;
static bool                   gConnected      = false;
static uint16_t               gMTU            = 23;

static bool gStateNotify      = false, gStateIndicate = false;
static bool gCrashNotify      = false, gCrashIndicate = false;
static bool gBattNotify       = false, gBattIndicate  = false;
static volatile bool gCrashIndicationInFlight = false;
static volatile int  gCrashLastStatus = 0;
static bool          gCrashFlushRequested = false;

/* I2C pins */
constexpr int SDA_PIN = 2;
constexpr int SCL_PIN = 1;

/* IMU INT + BOOT button pins */
constexpr int IMU_INT_PIN   = 12;
constexpr int BOOT_BTN_PIN  = 0;

/* ======== Battery / Charger pins ======== */
constexpr int VBAT_PIN  = 8;
constexpr int STAT2_PIN = 9;
constexpr int STAT1_PIN = 10;
constexpr int PG_PIN    = 11;

constexpr int SEL_PIN   = 4;
constexpr int CE_PIN    = 5;
constexpr int TE_PIN    = 6;
constexpr int PROG2_PIN = 7;

/* ======== SAMPLE RATE: force 100 Hz everywhere ======== */
constexpr uint16_t ACCEL_ODR_HZ = 100;
constexpr uint16_t ACCEL_FSR_G  = 16;
constexpr uint16_t GYRO_ODR_HZ  = 100;
constexpr uint16_t GYRO_FSR_DPS = 2000;

const float ACCEL_SCALE_G_PER_LSB  = (float)ACCEL_FSR_G  / 32768.0f;
const float GYRO_SCALE_DPS_PER_LSB = (float)GYRO_FSR_DPS / 32768.0f;

/* ======== ML window (128 samples @100 Hz) ======== */
constexpr int PRE_SAMPLES    = 64;
constexpr int POST_SAMPLES   = 64;
constexpr int WINDOW_SAMPLES = PRE_SAMPLES + POST_SAMPLES; // 128
constexpr int N_FEATURES     = 6;

struct ImuSampleRaw {
  int16_t ax, ay, az;
  int16_t gx, gy, gz;
};

static ImuSampleRaw preRing[PRE_SAMPLES];
static int  preIndex = 0;
static bool preFull  = false;

static ImuSampleRaw windowBuf[WINDOW_SAMPLES];
static int windowWriteIdx = 0;

/* ======== Trigger config ======== */
struct TriggerConfig {
  float accelTriggerG;
  float gyroTriggerDps;
  int   accelConsecNeeded;
  int   gyroConsecNeeded;
  bool  requireGyroGate;   // if true: accel must pass AND gyro must pass
};

struct TriggerState {
  int accelOverCount = 0;
  int gyroOverCount  = 0;
};

// ====== USER TUNABLES ======
static TriggerConfig candidateTrig = {
  /*accelTriggerG*/      6.0f,
  /*gyroTriggerDps*/     400.0f,
  /*accelConsecNeeded*/  3,
  /*gyroConsecNeeded*/   3,
  /*requireGyroGate*/    false
};

static TriggerState candidateState;

/* ======== Cooldowns ======== */
constexpr uint32_t CANDIDATE_CAPTURE_COOLDOWN_MS  = 3000;

static uint32_t gLastCandidateCaptureStartMs = 0;

struct PilotCandidateEvent {
  uint32_t seq_no;
  uint32_t uptime_ms;
  uint32_t created_at_ms;
  bool from_threshold;
  bool from_ml;
  float max_g;
  float trigger_accel_g;
  float trigger_gyro_dps;
  float p_crash;
  float p_non_crash;
  float threshold_at_g;
  float threshold_gt_dps;
  int accel_consec_n;
  int gyro_consec_n;
  bool gyro_gate;
  uint8_t battery_soc;
  bool battery_charging;
  bool pending_delivery;
  bool has_window;
  ImuSampleRaw window[WINDOW_SAMPLES];
};

constexpr size_t PILOT_EVENT_QUEUE_CAPACITY = 8;
static PilotCandidateEvent gPendingEvents[PILOT_EVENT_QUEUE_CAPACITY];
static size_t gPendingHead = 0;
static size_t gPendingCount = 0;
static uint32_t gNextEventSeqNo = 1;
static uint32_t gDroppedEventCount = 0;

/* ======== Inactivity → deep sleep ======== */
constexpr float    STILL_DELTA_G     = 0.15f;
constexpr uint32_t SLEEP_TIMEOUT_MS  = 120000UL;
static uint32_t    gLastMotionMs     = 0;

/* ======== Battery helpers ======== */
enum class ChargeState : uint8_t {
  NO_INPUT = 0,
  CHARGING = 1,
  CHARGE_DONE = 2,
  FAULT = 3,
  UNKNOWN = 255
};

static inline int i_max(int a, int b) { return (a > b) ? a : b; }

static void sanitizeTriggerConfigs() {
  candidateTrig.accelConsecNeeded = i_max(1, candidateTrig.accelConsecNeeded);
  candidateTrig.gyroConsecNeeded  = i_max(1, candidateTrig.gyroConsecNeeded);
}

static void setupADC() {
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);
}

static float readVBatVolts() {
  (void)analogRead(VBAT_PIN);
  delayMicroseconds(200);

  const int N = 8;
  uint32_t sum_mV = 0;
  for (int i = 0; i < N; ++i) {
    sum_mV += analogReadMilliVolts(VBAT_PIN);
    delayMicroseconds(200);
  }
  float v_adc = (float)sum_mV / (1000.0f * N);
  float v_bat = v_adc * 3.0f;  // divider factor
  const float CAL = 1.00f;
  return v_bat * CAL;
}

static uint8_t estimateSocPercent(float v_bat) {
  if (v_bat <= 3.0f) return 0;
  if (v_bat >= 4.2f) return 100;

  if (v_bat < 3.2f) {
    float t = (v_bat - 3.0f) / 0.2f;
    return (uint8_t)(t * 10.0f);
  }
  if (v_bat < 3.7f) {
    float t = (v_bat - 3.2f) / 0.5f;
    return (uint8_t)(10.0f + t * 70.0f);
  }
  float t = (v_bat - 3.7f) / 0.5f;
  return (uint8_t)(80.0f + t * 20.0f);
}

static ChargeState getChargeState() {
  bool pg_is_low    = (digitalRead(PG_PIN)    == LOW);
  bool stat1_is_low = (digitalRead(STAT1_PIN) == LOW);
  bool stat2_is_low = (digitalRead(STAT2_PIN) == LOW);

  if (!pg_is_low && !stat1_is_low && !stat2_is_low) return ChargeState::NO_INPUT;

  if (pg_is_low) {
    if (stat1_is_low && !stat2_is_low) return ChargeState::CHARGING;
    if (!stat1_is_low && stat2_is_low) return ChargeState::CHARGE_DONE;
    if (stat1_is_low && stat2_is_low)  return ChargeState::FAULT;
    return ChargeState::UNKNOWN;
  }
  return ChargeState::UNKNOWN;
}

static const char* chargeStateToString(ChargeState cs) {
  switch (cs) {
    case ChargeState::NO_INPUT:    return "NO_INPUT";
    case ChargeState::CHARGING:    return "CHARGING";
    case ChargeState::CHARGE_DONE: return "CHARGE_DONE";
    case ChargeState::FAULT:       return "FAULT";
    default:                       return "UNKNOWN";
  }
}

static String buildBatteryStatusString() {
  float vbat = readVBatVolts();
  uint8_t soc = estimateSocPercent(vbat);
  ChargeState cs = getChargeState();

  bool pg_is_low = (digitalRead(PG_PIN) == LOW);
  const char* pgStr = pg_is_low ? "USB" : "BAT";

  String s;
  s.reserve(64);
  s  = "VBAT="; s += String(vbat, 2);
  s += " V, SOC="; s += String(soc); s += " %, PG="; s += pgStr;
  s += ", CHG="; s += chargeStateToString(cs);
  return s;
}

static uint8_t currentBatterySoc() {
  return estimateSocPercent(readVBatVolts());
}

static bool currentBatteryCharging() {
  ChargeState cs = getChargeState();
  return cs == ChargeState::CHARGING || cs == ChargeState::CHARGE_DONE;
}

static String buildDeviceIdString() {
  uint64_t mac = ESP.getEfuseMac();
  char buf[17];
  snprintf(buf, sizeof(buf), "%04X%08X",
           (uint16_t)(mac >> 32),
           (uint32_t)mac);
  return String(buf);
}

/* ======== BLE callbacks ======== */
class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* s, NimBLEConnInfo& info) override {
    gConnected = true;
    gMTU = info.getMTU();
    gCrashFlushRequested = true;
    s->updateConnParams(info.getConnHandle(), 12, 24, 0, 200);
    Serial.printf("BLE client connected, MTU=%u\n", gMTU);
  }
  void onMTUChange(uint16_t mtu, NimBLEConnInfo&) override {
    gMTU = mtu;
    Serial.printf("MTU updated: %u\n", gMTU);
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    gConnected = false;
    gStateNotify = gStateIndicate = gCrashNotify = gCrashIndicate = false;
    gBattNotify  = gBattIndicate  = false;
    gCrashIndicationInFlight = false;
    NimBLEDevice::startAdvertising();
    Serial.println("BLE client disconnected; advertising restarted.");
  }
};

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo&, uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) { gStateNotify = notif; gStateIndicate = indic; }
    else if (c == gCrashChar) {
      gCrashNotify = notif;
      gCrashIndicate = indic;
      if (gCrashIndicate) gCrashFlushRequested = true;
    }
    else if (c == gBattChar)  { gBattNotify  = notif; gBattIndicate  = indic; }
  }

  void onStatus(NimBLECharacteristic* c, NimBLEConnInfo&, int code) {
    handleStatus(c, code);
  }

  void onStatus(NimBLECharacteristic* c, int code) override {
    handleStatus(c, code);
  }

  void handleStatus(NimBLECharacteristic* c, int code) {
    if (c == gCrashChar) {
      gCrashLastStatus = code;
      gCrashIndicationInFlight = false;
      Serial.printf("[BLE] CRASH onStatus code=%d\n", code);
    }
  }
} gTxCallbacks;

static void setupBLE() {
  NimBLEDevice::init(BLE_NAME);
  NimBLEDevice::setDeviceName(BLE_NAME);
  NimBLEDevice::setMTU(185);

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(new ServerCallbacks());

  NimBLEService* svc = gServer->createService(SVC_UUID);

  gStateChar = svc->createCharacteristic(
    STATE_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("state_ready");

  // ✅ CRASH uses INDICATE (reliable delivery via client confirmation)
  gCrashChar = svc->createCharacteristic(
    CRASH_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::INDICATE
  );
  gCrashChar->setCallbacks(&gTxCallbacks);
  gCrashChar->setValue("crash_ready");

  gBattChar = svc->createCharacteristic(
    BATT_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  gBattChar->setCallbacks(&gTxCallbacks);
  gBattChar->setValue("batt_ready");

  svc->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->addServiceUUID(SVC_UUID);
  adv->setName(BLE_NAME);
  adv->start();

  Serial.println("BLE advertising started (STATE/CRASH/BATT).");
}

static bool canSendCrashIndicationNow() {
  return gConnected && gCrashIndicate && gCrashChar && !gCrashIndicationInFlight;
}

static const char* WINDOW_ENCODING = "i16_le_hex_ax_ay_az_gx_gy_gz";
constexpr size_t WINDOW_RAW_BYTES = sizeof(ImuSampleRaw) * WINDOW_SAMPLES;

static String buildCrashPayload(const PilotCandidateEvent& event) {
  String payload;
  payload.reserve(160);
  payload  = "CANDIDATE_EVENT|v=1";
  payload += "|s=";
  payload += String(event.seq_no);
  payload += "|u=";
  payload += String(event.uptime_ms);
  payload += "|g=";
  payload += String(event.max_g, 2);
  payload += "|ta=";
  payload += String(event.trigger_accel_g, 2);
  payload += "|tg=";
  payload += String(event.trigger_gyro_dps, 1);
  payload += "|pc=";
  payload += String(event.p_crash, 4);
  payload += "|pn=";
  payload += String(event.p_non_crash, 4);
  payload += "|at=";
  payload += String(event.threshold_at_g, 2);
  payload += "|gt=";
  payload += String(event.threshold_gt_dps, 1);
  payload += "|ac=";
  payload += String(event.accel_consec_n);
  payload += "|gc=";
  payload += String(event.gyro_consec_n);
  payload += "|gg=";
  payload += String(event.gyro_gate ? 1 : 0);
  return payload;
}

static String buildCrashMetaPayload(const PilotCandidateEvent& event) {
  String payload;
  payload.reserve(160);
  payload  = "CANDIDATE_META|s=";
  payload += String(event.seq_no);
  payload += "|bs=";
  payload += String(event.battery_soc);
  payload += "|bc=";
  payload += String(event.battery_charging ? 1 : 0);
  payload += "|fw=";
  payload += FIRMWARE_VERSION;
  payload += "|mv=";
  payload += MODEL_VERSION;
  payload += "|sv=";
  payload += PILOT_SCHEMA_VERSION;
  payload += "|ws=";
  payload += String(WINDOW_SAMPLES);
  payload += "|wf=";
  payload += String(N_FEATURES);
  payload += "|we=";
  payload += WINDOW_ENCODING;
  return payload;
}

static void enqueuePilotEvent(const PilotCandidateEvent& event) {
  if (gPendingCount >= PILOT_EVENT_QUEUE_CAPACITY) {
    const PilotCandidateEvent& dropped = gPendingEvents[gPendingHead];
    Serial.printf("[PILOT] Queue full; dropping oldest seq=%lu\n",
                  (unsigned long)dropped.seq_no);
    gPendingHead = (gPendingHead + 1) % PILOT_EVENT_QUEUE_CAPACITY;
    gPendingCount--;
    gDroppedEventCount++;
  }

  size_t tail = (gPendingHead + gPendingCount) % PILOT_EVENT_QUEUE_CAPACITY;
  gPendingEvents[tail] = event;
  gPendingEvents[tail].pending_delivery = true;
  gPendingCount++;
}

static bool sendCrashPayloadReliable(const String& payload,
                                     uint32_t confirmTimeoutMs = 5000) {
  if (!gCrashChar || !gConnected || !gCrashIndicate) {
    return false;
  }

  if (gCrashIndicationInFlight) {
    return false;
  }

  gCrashIndicationInFlight = true;
  gCrashLastStatus = 0;

  gCrashChar->setValue((const uint8_t*)payload.c_str(), payload.length());
  bool ok = gCrashChar->indicate();
  if (!ok) {
    gCrashIndicationInFlight = false;
    Serial.println("[BLE] indicate() returned false (busy/not subscribed?)");
    return false;
  }

  uint32_t startMs = millis();
  while (gConnected && gCrashIndicationInFlight &&
         (millis() - startMs) < confirmTimeoutMs) {
    delay(1);
  }

  if (gCrashIndicationInFlight) {
    gCrashIndicationInFlight = false;
    Serial.println("[BLE] CRASH indication confirm timeout");
    return false;
  }

  return true;
}

static char hexDigit(uint8_t nibble) {
  return nibble < 10 ? (char)('0' + nibble) : (char)('A' + (nibble - 10));
}

static inline size_t attPayloadMax() {
  uint16_t mtu = gMTU;
  if (mtu < 23) mtu = 23;
  return (size_t)(mtu - 3);
}

static String encodeWindowHex(const PilotCandidateEvent& event) {
  const size_t rawBytesLen = sizeof(ImuSampleRaw) * WINDOW_SAMPLES;
  const uint8_t* rawBytes = reinterpret_cast<const uint8_t*>(event.window);
  String hex;
  hex.reserve(rawBytesLen * 2);

  for (size_t i = 0; i < rawBytesLen; i++) {
    uint8_t byte = rawBytes[i];
    hex += hexDigit((byte >> 4) & 0x0F);
    hex += hexDigit(byte & 0x0F);
  }

  return hex;
}

static size_t getWindowChunkHexBudget() {
  size_t payloadMax = attPayloadMax();
  size_t budget = payloadMax > 64 ? payloadMax - 64 : 16;
  if (budget > 96) budget = 96;
  if (budget < 16) budget = 16;
  if (budget % 2 != 0) budget -= 1;
  return budget;
}

static size_t computeWindowTotalChunks(size_t hexLen) {
  size_t chunkHexBudget = getWindowChunkHexBudget();
  if (chunkHexBudget == 0) return 0;
  return (hexLen + chunkHexBudget - 1) / chunkHexBudget;
}

static String buildWindowBeginPayload(const PilotCandidateEvent& event,
                                      size_t totalChunks) {
  String payload;
  payload.reserve(160);
  payload  = "WINDOW_BEGIN|seq=";
  payload += String(event.seq_no);
  payload += "|samples=";
  payload += String(WINDOW_SAMPLES);
  payload += "|features=";
  payload += String(N_FEATURES);
  payload += "|encoding=";
  payload += WINDOW_ENCODING;
  payload += "|bytes=";
  payload += String((unsigned long)WINDOW_RAW_BYTES);
  payload += "|chunks=";
  payload += String((unsigned long)totalChunks);
  return payload;
}

static String buildWindowChunkPayload(const PilotCandidateEvent& event,
                                      size_t chunkIndex,
                                      size_t totalChunks,
                                      const char* data,
                                      size_t dataLen) {
  String payload;
  payload.reserve(dataLen + 72);
  payload  = "WINDOW_CHUNK|seq=";
  payload += String(event.seq_no);
  payload += "|index=";
  payload += String((unsigned long)chunkIndex);
  payload += "|total=";
  payload += String((unsigned long)totalChunks);
  payload += "|data=";
  for (size_t i = 0; i < dataLen; i++) {
    payload += data[i];
  }
  return payload;
}

static String buildWindowEndPayload(const PilotCandidateEvent& event,
                                    size_t totalChunks) {
  String payload;
  payload.reserve(64);
  payload  = "WINDOW_END|seq=";
  payload += String(event.seq_no);
  payload += "|chunks=";
  payload += String((unsigned long)totalChunks);
  return payload;
}

static bool sendWindowChunksReliable(const PilotCandidateEvent& event,
                                     const String& hexPayload,
                                     size_t totalChunks) {
  size_t chunkHexBudget = getWindowChunkHexBudget();
  if (chunkHexBudget == 0 || totalChunks == 0) {
    return false;
  }

  for (size_t chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    size_t start = chunkIndex * chunkHexBudget;
    size_t len = hexPayload.length() - start;
    if (len > chunkHexBudget) len = chunkHexBudget;

    String payload = buildWindowChunkPayload(
      event,
      chunkIndex,
      totalChunks,
      hexPayload.c_str() + start,
      len
    );

    if (!sendCrashPayloadReliable(payload)) {
      Serial.printf("[PILOT] Failed to send WINDOW_CHUNK seq=%lu index=%u/%u\n",
                    (unsigned long)event.seq_no,
                    (unsigned)chunkIndex,
                    (unsigned)totalChunks);
      return false;
    }
    delay(2);
  }

  return true;
}

static bool sendPilotEventWithWindow(const PilotCandidateEvent& event) {
  const String eventPayload = buildCrashPayload(event);
  const String metaPayload = buildCrashMetaPayload(event);

  Serial.printf(
      "[PILOT] Sending event seq=%lu mtu=%u event_len=%u meta_len=%u has_window=%d\n",
      (unsigned long)event.seq_no,
      (unsigned)gMTU,
      (unsigned)eventPayload.length(),
      (unsigned)metaPayload.length(),
      event.has_window ? 1 : 0);

  if (!sendCrashPayloadReliable(eventPayload)) {
    Serial.printf("[PILOT] Failed to send CANDIDATE_EVENT for seq=%lu\n",
                  (unsigned long)event.seq_no);
    return false;
  }

  if (!sendCrashPayloadReliable(metaPayload)) {
    Serial.printf("[PILOT] Failed to send CANDIDATE_META for seq=%lu\n",
                  (unsigned long)event.seq_no);
    return false;
  }

  if (!event.has_window) {
    return true;
  }

  const String windowHex = encodeWindowHex(event);
  const size_t totalChunks = computeWindowTotalChunks(windowHex.length());
  const size_t chunkHexBudget = getWindowChunkHexBudget();
  const String beginPayload = buildWindowBeginPayload(event, totalChunks);

  if (!sendCrashPayloadReliable(beginPayload)) {
    Serial.printf("[PILOT] Failed to send WINDOW_BEGIN for seq=%lu\n",
                  (unsigned long)event.seq_no);
    return false;
  }

  Serial.printf(
                "[PILOT] Window stream seq=%lu raw_bytes=%u hex_len=%u begin_len=%u chunk_hex=%u total_chunks=%u\n",
                (unsigned long)event.seq_no,
                (unsigned)WINDOW_RAW_BYTES,
                (unsigned)windowHex.length(),
                (unsigned)beginPayload.length(),
                (unsigned)chunkHexBudget,
                (unsigned)totalChunks);

  if (!sendWindowChunksReliable(event, windowHex, totalChunks)) {
    Serial.printf("[PILOT] Window chunk stream failed seq=%lu total_chunks=%u\n",
                  (unsigned long)event.seq_no,
                  (unsigned)totalChunks);
    return false;
  }

  const String endPayload = buildWindowEndPayload(event, totalChunks);

  if (!sendCrashPayloadReliable(endPayload)) {
    Serial.printf("[PILOT] Failed to send WINDOW_END for seq=%lu after %u chunks\n",
                  (unsigned long)event.seq_no,
                  (unsigned)totalChunks);
    return false;
  }

  Serial.printf("[PILOT] Window stream complete seq=%lu chunks=%u\n",
                (unsigned long)event.seq_no,
                (unsigned)totalChunks);
  return true;
}

static bool flushOnePendingPilotEvent() {
  if (!canSendCrashIndicationNow() || gPendingCount == 0) {
    return false;
  }

  PilotCandidateEvent& next = gPendingEvents[gPendingHead];
  bool sent = sendPilotEventWithWindow(next);

  if (!sent) {
    return false;
  }

  Serial.printf("[PILOT] Delivered queued event seq=%lu\n",
                (unsigned long)next.seq_no);
  gPendingHead = (gPendingHead + 1) % PILOT_EVENT_QUEUE_CAPACITY;
  gPendingCount--;
  return true;
}

static void requestPendingFlush() {
  gCrashFlushRequested = true;
}

/* ======== BLE helpers (chunked) ======== */
static inline void _sendChunk(NimBLECharacteristic* ch,
                              bool canNotify,
                              bool canIndicate,
                              const char* buf,
                              size_t len) {
  if (!gConnected || !ch) return;
  ch->setValue((const uint8_t*)buf, len);
  if (canNotify) ch->notify();
  else if (canIndicate) ch->indicate();
  delay(3);
}

static void sendInChunks(NimBLECharacteristic* ch,
                         bool canNotify,
                         bool canIndicate,
                         const String& s,
                         int maxLinesPerChunk = 3) {
  if (!gConnected || !ch) return;

  int    lineCount = 0;
  String chunk;

  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    chunk += c;
    if (c == '\n') {
      lineCount++;
      if (lineCount >= maxLinesPerChunk) {
        _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
        chunk = "";
        lineCount = 0;
      }
    }
  }
  if (chunk.length() > 0) _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
}

static inline void sendState(const String& s) {
  if (!(gStateNotify || gStateIndicate) || !gStateChar) return;
  sendInChunks(gStateChar, gStateNotify, gStateIndicate, s, 3);
}

static inline void sendBattery(const String& s) {
  if (!(gBattNotify || gBattIndicate) || !gBattChar) return;
  _sendChunk(gBattChar, gBattNotify, gBattIndicate, s.c_str(), s.length());
}

static inline void sendCrashInfoOneLine(const String& s) {
  if (!sendCrashPayloadReliable(s)) {
    Serial.println("[BLE] CRASH not sent immediately");
  }
}

/* ======== Deep sleep ======== */
volatile bool gImuWakeFlag = false;
void IRAM_ATTR imu_irq_handler() { gImuWakeFlag = true; }

static void enterDeepSleep(const char* reason) {
  Serial.println();
  Serial.print("[SLEEP] Preparing to enter deep sleep (reason: ");
  Serial.print(reason);
  Serial.println(")");

  String batt = buildBatteryStatusString();
  Serial.print("[SLEEP] Last battery status: ");
  Serial.println(batt);

  Serial.println("[SLEEP] Configuring IMU Wake-on-Motion...");
  IMU.startWakeOnMotion(IMU_INT_PIN, imu_irq_handler);
  delay(20);

  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
  esp_sleep_enable_ext0_wakeup((gpio_num_t)IMU_INT_PIN, 1);

  Serial.println("[SLEEP] Going to deep sleep now. Move the helmet to wake.");
  Serial.flush();

  esp_deep_sleep_start();
}

/* ======== Trigger evaluation (debounced) ======== */
static bool evalTrigger(const TriggerConfig& cfg,
                        TriggerState& st,
                        bool accelHit,
                        bool gyroHit) {
  st.accelOverCount = accelHit ? (st.accelOverCount + 1) : 0;
  st.gyroOverCount  = gyroHit  ? (st.gyroOverCount  + 1) : 0;

  if (st.accelOverCount >= cfg.accelConsecNeeded) {
    if (!cfg.requireGyroGate) return true;
    if (st.gyroOverCount >= cfg.gyroConsecNeeded) return true;
  }
  return false;
}

static void resetTriggerState(TriggerState& st) {
  st.accelOverCount = 0;
  st.gyroOverCount  = 0;
}

/* ======== TFLite Micro ======== */
static tflite::MicroErrorReporter micro_error_reporter;
static tflite::ErrorReporter* error_reporter = &micro_error_reporter;
static const tflite::Model* model = nullptr;

constexpr size_t kTensorArenaSize = 120 * 1024;
static uint8_t tensor_arena[kTensorArenaSize];

static tflite::AllOpsResolver resolver;
static tflite::MicroInterpreter* interpreter = nullptr;
static TfLiteTensor* input = nullptr;
static TfLiteTensor* output = nullptr;

static float   gInScale     = 0.0f;
static int32_t gInZeroPoint = 0;
static float   gOutScale     = 0.0f;
static int32_t gOutZeroPoint = 0;

static bool setupTFLM() {
  model = tflite::GetModel(g_crash_model);
  if (model->version() != TFLITE_SCHEMA_VERSION) {
    Serial.printf("Model schema mismatch: got %d, expected %d\n",
                  model->version(), TFLITE_SCHEMA_VERSION);
    return false;
  }

  static tflite::MicroInterpreter static_interpreter(
    model, resolver, tensor_arena, kTensorArenaSize, error_reporter
  );
  interpreter = &static_interpreter;

  if (interpreter->AllocateTensors() != kTfLiteOk) {
    Serial.println("AllocateTensors() failed. Increase kTensorArenaSize.");
    return false;
  }

  input  = interpreter->input(0);
  output = interpreter->output(0);

  if (!input || input->type != kTfLiteInt8) {
    Serial.println("Unexpected input tensor type (expected int8).");
    return false;
  }
  if (!output || output->type != kTfLiteInt8) {
    Serial.println("Unexpected output tensor type (expected int8).");
    return false;
  }

  gInScale     = input->params.scale;
  gInZeroPoint = input->params.zero_point;
  gOutScale     = output->params.scale;
  gOutZeroPoint = output->params.zero_point;

  Serial.printf("TFLM ready. input dims: [%d,%d,%d]\n",
                input->dims->data[0], input->dims->data[1], input->dims->data[2]);
  Serial.printf("Quant: in(scale=%.9f zp=%ld) out(scale=%.9f zp=%ld)\n",
                (double)gInScale, (long)gInZeroPoint,
                (double)gOutScale, (long)gOutZeroPoint);
  return true;
}

static inline int8_t quantize_to_int8(float x_norm) {
  int32_t q = (int32_t)lrintf(x_norm / gInScale) + gInZeroPoint;
  if (q < -128) q = -128;
  if (q > 127)  q = 127;
  return (int8_t)q;
}

static float runInferenceOnWindow(const ImuSampleRaw* w128) {
  const float kInv32768 = 1.0f / 32768.0f;
  int8_t* in = input->data.int8; // [1,128,6]

  for (int i = 0; i < WINDOW_SAMPLES; i++) {
    const ImuSampleRaw& s = w128[i];

    float ax = (float)s.ax * kInv32768;
    float ay = (float)s.ay * kInv32768;
    float az = (float)s.az * kInv32768;

    float gx = (float)s.gx * kInv32768;
    float gy = (float)s.gy * kInv32768;
    float gz = (float)s.gz * kInv32768;

    const int base = i * N_FEATURES;
    in[base + 0] = quantize_to_int8(ax);
    in[base + 1] = quantize_to_int8(ay);
    in[base + 2] = quantize_to_int8(az);
    in[base + 3] = quantize_to_int8(gx);
    in[base + 4] = quantize_to_int8(gy);
    in[base + 5] = quantize_to_int8(gz);
  }

  if (interpreter->Invoke() != kTfLiteOk) {
    Serial.println("Invoke() failed.");
    return 0.0f;
  }

  int8_t q = output->data.int8[0];
  float y = gOutScale * ((int32_t)q - gOutZeroPoint);
  return y;
}

static float computeMaxGOnWindow(const ImuSampleRaw* w128) {
  float maxG = 0.0f;
  for (int i = 0; i < WINDOW_SAMPLES; i++) {
    float ax_g = (float)w128[i].ax * ACCEL_SCALE_G_PER_LSB;
    float ay_g = (float)w128[i].ay * ACCEL_SCALE_G_PER_LSB;
    float az_g = (float)w128[i].az * ACCEL_SCALE_G_PER_LSB;
    float g = sqrtf(ax_g*ax_g + ay_g*ay_g + az_g*az_g);
    if (g > maxG) maxG = g;
  }
  return maxG;
}

static PilotCandidateEvent makeMlEvent(uint32_t nowMs,
                                       float maxG,
                                       float triggerAccelG,
                                       float triggerGyroDps,
                                       float pCrash,
                                       float pNonCrash,
                                       const ImuSampleRaw* sourceWindow) {
  PilotCandidateEvent event{};
  event.seq_no = gNextEventSeqNo++;
  event.uptime_ms = nowMs;
  event.created_at_ms = nowMs;
  event.from_threshold = false;
  event.from_ml = true;
  event.max_g = maxG;
  event.trigger_accel_g = triggerAccelG;
  event.trigger_gyro_dps = triggerGyroDps;
  event.p_crash = pCrash;
  event.p_non_crash = pNonCrash;
  event.threshold_at_g = candidateTrig.accelTriggerG;
  event.threshold_gt_dps = candidateTrig.gyroTriggerDps;
  event.accel_consec_n = candidateTrig.accelConsecNeeded;
  event.gyro_consec_n = candidateTrig.gyroConsecNeeded;
  event.gyro_gate = candidateTrig.requireGyroGate;
  event.battery_soc = currentBatterySoc();
  event.battery_charging = currentBatteryCharging();
  event.pending_delivery = false;
  event.has_window = true;
  if (sourceWindow) {
    memcpy(event.window, sourceWindow, sizeof(event.window));
  } else {
    memset(event.window, 0, sizeof(event.window));
    event.has_window = false;
  }
  return event;
}

static void reportPilotEvent(const PilotCandidateEvent& event) {
  Serial.printf("[PILOT] Candidate event seq=%lu source=%s max_g=%.2f uptime_ms=%lu battery=%u%% charging=%d\n",
                (unsigned long)event.seq_no,
                event.from_threshold ? "threshold" : "ml",
                event.max_g,
                (unsigned long)event.uptime_ms,
                event.battery_soc,
                event.battery_charging ? 1 : 0);
  Serial.println(buildCrashPayload(event));

  if (gPendingCount == 0 && sendPilotEventWithWindow(event)) {
    Serial.printf("[PILOT] Delivered event seq=%lu immediately\n",
                  (unsigned long)event.seq_no);
    return;
  }

  enqueuePilotEvent(event);
  requestPendingFlush();
  Serial.printf("[PILOT] Queued event seq=%lu pending=%u dropped=%lu\n",
                (unsigned long)event.seq_no,
                (unsigned)gPendingCount,
                (unsigned long)gDroppedEventCount);
}


/* ======== ML capture state ======== */
static bool   mlCaptureInProgress = false;
static int    mlPostRemaining     = 0;
static float  mlTrigAccel = 0.0f;
static float  mlTrigGyro  = 0.0f;

/* ======== Arduino setup ======== */
void setup() {
  Serial.begin(115200);
  delay(2000);

  esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
  Serial.print("Booting RideSAFE pilot firmware. Wakeup cause = ");
  Serial.println((int)cause);
  Serial.printf("Build=%s Version=%s Model=%s Schema=%s DeviceId=%s\n",
                FIRMWARE_BUILD_NAME,
                FIRMWARE_VERSION,
                MODEL_VERSION,
                PILOT_SCHEMA_VERSION,
                buildDeviceIdString().c_str());

  setupADC();

  // Charger control pins
  pinMode(SEL_PIN,   OUTPUT);
  pinMode(CE_PIN,    OUTPUT);
  pinMode(TE_PIN,    OUTPUT);
  pinMode(PROG2_PIN, OUTPUT);

  digitalWrite(SEL_PIN,   HIGH);
  digitalWrite(CE_PIN,    HIGH);
  digitalWrite(TE_PIN,    LOW);
  digitalWrite(PROG2_PIN, LOW);

  pinMode(PG_PIN,    INPUT);
  pinMode(STAT1_PIN, INPUT);
  pinMode(STAT2_PIN, INPUT);
  pinMode(VBAT_PIN,  INPUT);

  pinMode(BOOT_BTN_PIN, INPUT_PULLUP);
  pinMode(IMU_INT_PIN,  INPUT);

  Serial.println("Starting NimBLE server...");
  setupBLE();

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  Serial.println("Init ICM42670P...");
  int rc = IMU.begin();
  Serial.print("IMU.begin() rc = ");
  Serial.println(rc);
  if (rc != 0) {
    Serial.println("IMU begin failed. Halting.");
    while (1) delay(1000);
  }

  IMU.startAccel(ACCEL_ODR_HZ, ACCEL_FSR_G);
  IMU.startGyro(GYRO_ODR_HZ, GYRO_FSR_DPS);
  delay(100);

  Serial.printf("Accel ODR=%u Hz FSR=±%u g\n", ACCEL_ODR_HZ, ACCEL_FSR_G);
  Serial.printf("Gyro  ODR=%u Hz FSR=±%u dps\n", GYRO_ODR_HZ, GYRO_FSR_DPS);

  // TFLM target init (recommended)
  tflite::InitializeTarget();

  Serial.println("Init TensorFlow Lite Micro...");
  if (!setupTFLM()) {
    Serial.println("TFLM init failed. Halting.");
    while (1) delay(1000);
  }

  // ✅ Enforce "Crash consec < ML consec"
  sanitizeTriggerConfigs();

  Serial.println("Candidate trigger config:");
  Serial.printf("  a>=%.2fg (N=%d) %s gyro>=%.0f (N=%d)\n",
                candidateTrig.accelTriggerG, candidateTrig.accelConsecNeeded,
                candidateTrig.requireGyroGate ? "AND" : "OR",
                candidateTrig.gyroTriggerDps, candidateTrig.gyroConsecNeeded);
  Serial.println("ML model runs for every candidate trigger; ML threshold does not gate logging.");

  gLastMotionMs = millis();
}

/* ======== Main loop ======== */
void loop() {
  const uint32_t nowMs = millis();

  /* --- A) Manual deep sleep via BOOT button --- */
  static uint32_t bootPressStart = 0;
  bool bootLow = (digitalRead(BOOT_BTN_PIN) == LOW);
  if (bootLow) {
    if (bootPressStart == 0) bootPressStart = nowMs;
    else if (nowMs - bootPressStart > 500) enterDeepSleep("BOOT button");
  } else {
    bootPressStart = 0;
  }

  /* --- B) Periodic battery update (~every 2s) --- */
  static uint32_t lastBattMs = 0;
  if (nowMs - lastBattMs >= 2000) {
    lastBattMs = nowMs;
    String batt = buildBatteryStatusString();
    Serial.print("[BAT] ");
    Serial.println(batt);
    sendBattery(batt);
  }

  /* --- C) 100 Hz sampling scheduler --- */
  static uint32_t nextSampleUs = 0;
  const uint32_t periodUs = 1000000UL / 100UL; // 100 Hz
  uint32_t nowUs = micros();
  if ((int32_t)(nowUs - nextSampleUs) < 0) {
    if ((nowMs - gLastMotionMs) > SLEEP_TIMEOUT_MS) enterDeepSleep("no motion (2 minutes)");
    return;
  }
  nextSampleUs = (nextSampleUs == 0) ? (nowUs + periodUs) : (nextSampleUs + periodUs);

  /* --- D) IMU read --- */
  inv_imu_sensor_event_t evt;
  int rc = IMU.getDataFromRegisters(evt);
  if (rc != 0) {
    delay(2);
    return;
  }

  // raw
  ImuSampleRaw raw;
  raw.ax = (int16_t)evt.accel[0];
  raw.ay = (int16_t)evt.accel[1];
  raw.az = (int16_t)evt.accel[2];
  raw.gx = (int16_t)evt.gyro[0];
  raw.gy = (int16_t)evt.gyro[1];
  raw.gz = (int16_t)evt.gyro[2];

  // float units for firmware + triggers
  float ax_g = (float)raw.ax * ACCEL_SCALE_G_PER_LSB;
  float ay_g = (float)raw.ay * ACCEL_SCALE_G_PER_LSB;
  float az_g = (float)raw.az * ACCEL_SCALE_G_PER_LSB;

  float gx_dps = (float)raw.gx * GYRO_SCALE_DPS_PER_LSB;
  float gy_dps = (float)raw.gy * GYRO_SCALE_DPS_PER_LSB;
  float gz_dps = (float)raw.gz * GYRO_SCALE_DPS_PER_LSB;

  float resultantG = sqrtf(ax_g*ax_g + ay_g*ay_g + az_g*az_g);
  float gyroMagDps = sqrtf(gx_dps*gx_dps + gy_dps*gy_dps + gz_dps*gz_dps);

  // inactivity tracking
  float deltaFrom1g = fabsf(resultantG - 1.0f);
  if (deltaFrom1g > STILL_DELTA_G) gLastMotionMs = nowMs;

  /* --- E) Update ML pre-ring (raw int16) --- */
  preRing[preIndex] = raw;
  preIndex = (preIndex + 1) % PRE_SAMPLES;
  if (!preFull && preIndex == 0) preFull = true;

  /* --- F) Periodic STATE update over BLE (same behavior) --- */
  static int stateCounter = 0;
  stateCounter++;
  if (stateCounter >= 50) { // 100Hz -> every 0.5s
    String sensorData;
    sensorData  = "Resultant G: ";
    sensorData += String(resultantG, 3);
    sensorData += " g \n";
    sensorData += "X: "; sensorData += String(ax_g, 3);
    sensorData += " g, Y: "; sensorData += String(ay_g, 3);
    sensorData += " g, Z: "; sensorData += String(az_g, 3);
    sensorData += " g";

    Serial.println(sensorData);
    sendState(sensorData);
    stateCounter = 0;
  }

  if (gCrashFlushRequested || gPendingCount > 0) {
    if (flushOnePendingPilotEvent()) {
      gCrashFlushRequested = (gPendingCount > 0);
    } else if (canSendCrashIndicationNow()) {
      gCrashFlushRequested = false;
    }
  }

  /* --- G) Candidate trigger: capture on trigger, then always log --- */
  const bool candidateCooldownOk =
    (nowMs - gLastCandidateCaptureStartMs) >= CANDIDATE_CAPTURE_COOLDOWN_MS;

  if (!mlCaptureInProgress && preFull && candidateCooldownOk) {
    bool candidateAccelHit = (resultantG >= candidateTrig.accelTriggerG);
    bool candidateGyroHit  = (gyroMagDps >= candidateTrig.gyroTriggerDps);

    if (evalTrigger(candidateTrig, candidateState, candidateAccelHit, candidateGyroHit)) {
      gLastCandidateCaptureStartMs = nowMs;

      mlCaptureInProgress = true;
      mlPostRemaining = POST_SAMPLES - 1;

      mlTrigAccel = resultantG;
      mlTrigGyro  = gyroMagDps;

      // Build 128 window: copy PRE (oldest->newest)
      int idx = preIndex;
      for (int i = 0; i < PRE_SAMPLES; i++) {
        windowBuf[i] = preRing[idx];
        idx = (idx + 1) % PRE_SAMPLES;
      }
      // current sample as first POST
      windowBuf[PRE_SAMPLES] = raw;
      windowWriteIdx = PRE_SAMPLES + 1;

      resetTriggerState(candidateState);

      Serial.printf("\n*** CANDIDATE TRIGGERED: a=%.2fg gyro=%.0f dps (capturing 128) ***\n",
                    mlTrigAccel, mlTrigGyro);
    }
  }

  /* --- H) Continue ML 128-window capture and inference --- */
  if (mlCaptureInProgress) {
    if (mlPostRemaining > 0) {
      if (windowWriteIdx < WINDOW_SAMPLES) windowBuf[windowWriteIdx++] = raw;
      mlPostRemaining--;
    }

    if (mlPostRemaining == 0) {
      mlCaptureInProgress = false;

      uint32_t t0 = micros();
      float pCrash = runInferenceOnWindow(windowBuf);
      uint32_t t1 = micros();
      uint32_t infer_us = (t1 - t0);

      float pNon = 1.0f - pCrash;
      float gmax = computeMaxGOnWindow(windowBuf);

      Serial.printf("ML Inference: %lu us | pCrash=%.4f pNon=%.4f | CANDIDATE\n",
                    (unsigned long)infer_us, pCrash, pNon);

      Serial.println("\n*** CANDIDATE EVENT (ML-EVALUATED) ***");
      reportPilotEvent(
        makeMlEvent(nowMs, gmax, mlTrigAccel, mlTrigGyro, pCrash, pNon, windowBuf)
      );
    }
  }

  /* --- I) Auto deep sleep after inactivity --- */
  if ((nowMs - gLastMotionMs) > SLEEP_TIMEOUT_MS) {
    enterDeepSleep("no motion (2 minutes)");
  }
}


