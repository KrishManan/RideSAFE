// IMPORTANT: Must be the FIRST include for Arduino_TensorFlowLite_ESP32
#include <TensorFlowLite_ESP32.h>

#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <math.h>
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
#define BLE_NAME    "RideSAFE-Testing"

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

static TriggerConfig MLTrig = {
  /*accelTriggerG*/      4.0f,
  /*gyroTriggerDps*/     400.0f,
  /*accelConsecNeeded*/  1,
  /*gyroConsecNeeded*/   4,
  /*requireGyroGate*/    false
};

static TriggerConfig HardTrig = {
  /*accelTriggerG*/      12.0f,
  /*gyroTriggerDps*/     800.0f,
  /*accelConsecNeeded*/  4,
  /*gyroConsecNeeded*/   1,
  /*requireGyroGate*/    true
};

// Data collection trigger (accel-only)
static float gDataTrigAccelG = 4.0f;
static int   gDataTrigConsec = 1;
static int   gDataOverCount  = 0;

static TriggerState MLState;
static TriggerState HardState;

/* ======== Cooldown ======== */
constexpr uint32_t TRIGGER_COOLDOWN_MS = 3000;
static uint32_t gLastAnyTriggerMs = 0;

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
  float v_bat = v_adc * 3.0f;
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

/* ======== BLE callbacks ======== */
class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* s, NimBLEConnInfo& info) override {
    gConnected = true;
    gMTU = info.getMTU();
    s->updateConnParams(info.getConnHandle(), 12, 24, 0, 200);
    Serial.printf("BLE client connected, MTU=%u\n", gMTU);
  }
  void onMTUChange(uint16_t mtu, NimBLEConnInfo&) override {
    gMTU = mtu;
    Serial.printf("MTU updated: %u\n", gMTU);
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    gConnected = false;
    gStateNotify = gStateIndicate = false;
    gCrashNotify = gCrashIndicate = false;
    gBattNotify  = gBattIndicate  = false;
    NimBLEDevice::startAdvertising();
    Serial.println("BLE client disconnected; advertising restarted.");
  }
};

static volatile bool gCrashIndicationInFlight = false;
static volatile int  gCrashLastStatus = 0;

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo&, uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) { gStateNotify = notif; gStateIndicate = indic; }
    else if (c == gCrashChar) { gCrashNotify = notif; gCrashIndicate = indic; }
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
      // Serial.printf("[BLE] CRASH onStatus code=%d\n", code);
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

  // State (notify)
  gStateChar = svc->createCharacteristic(STATE_TX_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("state_ready");

  // Crash (INDICATE, for reliability)
  gCrashChar = svc->createCharacteristic(CRASH_TX_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::INDICATE);
  gCrashChar->setCallbacks(&gTxCallbacks);
  gCrashChar->setValue("crash_ready");

  // Battery (notify)
  gBattChar = svc->createCharacteristic(BATT_TX_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  gBattChar->setCallbacks(&gTxCallbacks);
  gBattChar->setValue("batt_ready");

  svc->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->addServiceUUID(SVC_UUID);
  adv->setName(BLE_NAME);
  adv->start();

  Serial.println("BLE advertising started (STATE notify / CRASH indicate / BATT notify).");
}

/* ======== BLE helpers ======== */
static inline size_t _attPayloadMax() {
  // ATT payload is MTU - 3 bytes (opcode + handle), so cap each chunk accordingly.
  uint16_t mtu = gMTU;
  if (mtu < 23) mtu = 23;
  return (size_t)(mtu - 3);
}

static bool _sendChunkReliableIndicate(NimBLECharacteristic* ch,
                                       const char* buf,
                                       size_t len,
                                       uint32_t confirmTimeoutMs = 5000) {
  if (!gConnected || !ch || !buf || len == 0) return false;

  // Must be subscribed for indications.
  if (!gCrashIndicate) {
    Serial.println("[BLE] CRASH not sent: not subscribed for INDICATE");
    return false;
  }

  ch->setValue((const uint8_t*)buf, len);
  gCrashIndicationInFlight = true;

  bool ok = ch->indicate();
  if (!ok) {
    gCrashIndicationInFlight = false;
    Serial.println("[BLE] indicate() returned false (busy/not subscribed?)");
    return false;
  }

  uint32_t t0 = millis();
  while (gConnected && gCrashIndicationInFlight && (millis() - t0) < confirmTimeoutMs) {
    delay(1);
  }
  if (gCrashIndicationInFlight) {
    Serial.println("[BLE] indication confirm TIMEOUT");
    return false;
  }
  return true;
}

static void sendCrashIndicated(const String& s) {
  if (!gConnected || !gCrashChar) return;
  if (!gCrashIndicate) {
    Serial.println("[BLE] CRASH not sent: not subscribed for INDICATE");
    return;
  }

  const char* begin = "CRASH_BEGIN\n";
  const char* end   = "CRASH_END\n";

  if (!_sendChunkReliableIndicate(gCrashChar, begin, strlen(begin))) return;

  const size_t maxPayload = _attPayloadMax();
  size_t i = 0;
  while (i < s.length()) {
    size_t n = s.length() - i;
    if (n > maxPayload) n = maxPayload;
    if (!_sendChunkReliableIndicate(gCrashChar, s.c_str() + i, n)) return;
    i += n;
  }

  (void)_sendChunkReliableIndicate(gCrashChar, end, strlen(end));
}

static inline void sendState(const String& s) {
  if (!gConnected || !gStateChar) return;
  if (!gStateNotify && !gStateIndicate) return;
  gStateChar->setValue((const uint8_t*)s.c_str(), s.length());
  if (gStateNotify) gStateChar->notify();
  else if (gStateIndicate) gStateChar->indicate();
}

static inline void sendBattery(const String& s) {
  if (!gConnected || !gBattChar) return;
  if (!gBattNotify && !gBattIndicate) return;
  gBattChar->setValue((const uint8_t*)s.c_str(), s.length());
  if (gBattNotify) gBattChar->notify();
  else if (gBattIndicate) gBattChar->indicate();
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

static bool evalDataTrigger(bool accelHit) {
  gDataOverCount = accelHit ? (gDataOverCount + 1) : 0;
  return (gDataOverCount >= gDataTrigConsec);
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

static float kCrashProbThreshold = 0.50f;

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

/* ======== Real-world test event capture ======== */
static bool eventInProgress = false;
static int  eventPostRemaining = 0;

// event flags + metadata
static bool  evDataTrig = false;
static bool  evMlTrig   = false;
static bool  evHardTrig = false;

static float evMlTrigAccel = 0.0f, evMlTrigGyro = 0.0f;
static float evHdTrigAccel = 0.0f, evHdTrigGyro = 0.0f;

// If ML triggered, we record inference results
static float    evPCrash = 0.0f, evPNon = 0.0f;
static uint32_t evInferUs = 0;

static void startEventCapture(const ImuSampleRaw& rawNow) {
  if (!preFull) return;

  eventInProgress = true;
  eventPostRemaining = POST_SAMPLES - 1;

  // Build 128 window: PRE (oldest->newest) + current + POST
  int idx = preIndex; // oldest because we write preRing at END of loop
  for (int i = 0; i < PRE_SAMPLES; i++) {
    windowBuf[i] = preRing[idx];
    idx = (idx + 1) % PRE_SAMPLES;
  }
  windowBuf[PRE_SAMPLES] = rawNow;
  windowWriteIdx = PRE_SAMPLES + 1;

  // Reset debounce counters for "within-window" detection (we already latched triggers this sample).
  resetTriggerState(MLState);
  resetTriggerState(HardState);
  gDataOverCount = 0;
}

static float computeMaxResultantGFromWindow(const ImuSampleRaw* w128) {
  float maxG = 0.0f;
  for (int i = 0; i < WINDOW_SAMPLES; i++) {
    float ax_g = (float)w128[i].ax * ACCEL_SCALE_G_PER_LSB;
    float ay_g = (float)w128[i].ay * ACCEL_SCALE_G_PER_LSB;
    float az_g = (float)w128[i].az * ACCEL_SCALE_G_PER_LSB;
    float r = sqrtf(ax_g*ax_g + ay_g*ay_g + az_g*az_g);
    if (r > maxG) maxG = r;
  }
  return maxG;
}

static void finalizeEventAndReport() {
  // Max_g across the captured 128 window
  float maxG = computeMaxResultantGFromWindow(windowBuf);

  bool isCrash = false;
  const char* reason = "IGNORED";

  // If ML triggered, run inference now
  if (evMlTrig) {
    uint32_t t0 = micros();
    float pCrash = runInferenceOnWindow(windowBuf);
    uint32_t t1 = micros();
    evInferUs = t1 - t0;
    evPCrash  = pCrash;
    evPNon    = 1.0f - pCrash;
  }

  if (evHardTrig) {
    isCrash = true;
    reason = "HARD";
  } else if (evMlTrig) {
    reason = "ML";
    isCrash = (evPCrash >= kCrashProbThreshold);
  } else {
    isCrash = false;
    reason = "IGNORED";
  }

  // Build EXACT requested output
  String msg;
  msg.reserve(220);
  msg  = "Data Collected:\n";
  msg += "Max_g: "; msg += String(maxG, 3);
  msg += " State: "; msg += (isCrash ? "Crash" : "Non-Crash");
  msg += " Reason: "; msg += reason;

  if (evMlTrig) {
    msg += " ML Prob: P(crash)="; msg += String(evPCrash, 4);
    msg += " P(Non-crash)="; msg += String(evPNon, 4);
  }
  msg += "\n";

  Serial.println();
  Serial.print(msg);

  sendCrashIndicated(msg);

  // clear event
  eventInProgress = false;
  eventPostRemaining = 0;

  evDataTrig = evMlTrig = evHardTrig = false;
  evMlTrigAccel = evMlTrigGyro = 0.0f;
  evHdTrigAccel = evHdTrigGyro = 0.0f;
  evPCrash = evPNon = 0.0f;
  evInferUs = 0;

  Serial.println("Re-armed.\n");
}

/* ======== Serial command helper ======== */
static void handleSerialCommands() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line.trim();
      if (line.length() > 0) {
        auto setFloatInRange = [&](const char* name, float& dst, float v, float lo, float hi) {
          if (v >= lo && v <= hi) { dst = v; Serial.printf("[CFG] %s=%.3f\n", name, dst); }
          else Serial.printf("[CFG] %s out of range (%.2f..%.2f)\n", name, lo, hi);
        };
        auto setIntInRange = [&](const char* name, int& dst, int v, int lo, int hi) {
          if (v >= lo && v <= hi) { dst = v; Serial.printf("[CFG] %s=%d\n", name, dst); }
          else Serial.printf("[CFG] %s out of range (%d..%d)\n", name, lo, hi);
        };

        if (line.startsWith("DC_AT=")) {
          setFloatInRange("DC_AT", gDataTrigAccelG, line.substring(6).toFloat(), 0.5f, 16.0f);
        } else if (line.startsWith("DC_AN=")) {
          setIntInRange("DC_AN", gDataTrigConsec, line.substring(6).toInt(), 1, 40);

        } else if (line.startsWith("ML_AT=")) {
          setFloatInRange("ML_AT", MLTrig.accelTriggerG, line.substring(6).toFloat(), 0.5f, 16.0f);
        } else if (line.startsWith("ML_GT=")) {
          setFloatInRange("ML_GT", MLTrig.gyroTriggerDps, line.substring(6).toFloat(), 10.0f, 2000.0f);
        } else if (line.startsWith("ML_AN=")) {
          setIntInRange("ML_AN", MLTrig.accelConsecNeeded, line.substring(6).toInt(), 1, 40);
        } else if (line.startsWith("ML_GN=")) {
          setIntInRange("ML_GN", MLTrig.gyroConsecNeeded, line.substring(6).toInt(), 1, 40);
        } else if (line.startsWith("ML_GATE=")) {
          MLTrig.requireGyroGate = (line.substring(8).toInt() != 0);
          Serial.printf("[CFG] ML_GATE=%d\n", MLTrig.requireGyroGate ? 1 : 0);
        } else if (line.startsWith("ML_P=")) {
          setFloatInRange("ML_P", kCrashProbThreshold, line.substring(5).toFloat(), 0.0f, 1.0f);

        } else if (line.startsWith("HD_AT=")) {
          setFloatInRange("HD_AT", HardTrig.accelTriggerG, line.substring(6).toFloat(), 0.5f, 16.0f);
        } else if (line.startsWith("HD_GT=")) {
          setFloatInRange("HD_GT", HardTrig.gyroTriggerDps, line.substring(6).toFloat(), 10.0f, 2000.0f);
        } else if (line.startsWith("HD_AN=")) {
          setIntInRange("HD_AN", HardTrig.accelConsecNeeded, line.substring(6).toInt(), 1, 40);
        } else if (line.startsWith("HD_GN=")) {
          setIntInRange("HD_GN", HardTrig.gyroConsecNeeded, line.substring(6).toInt(), 1, 40);
        } else if (line.startsWith("HD_GATE=")) {
          HardTrig.requireGyroGate = (line.substring(8).toInt() != 0);
          Serial.printf("[CFG] HD_GATE=%d\n", HardTrig.requireGyroGate ? 1 : 0);

        } else if (line == "SHOW") {
          Serial.printf(
            "[CFG]\n"
            "  DC: AT=%.2fg AN=%d (accel-only)\n"
            "  ML: AT=%.2fg AN=%d %s GT=%.0fdps GN=%d | Pthr=%.2f\n"
            "  HD: AT=%.2fg AN=%d %s GT=%.0fdps GN=%d\n",
            gDataTrigAccelG, gDataTrigConsec,
            MLTrig.accelTriggerG, MLTrig.accelConsecNeeded, MLTrig.requireGyroGate ? "AND" : "OR",
            MLTrig.gyroTriggerDps, MLTrig.gyroConsecNeeded,
            kCrashProbThreshold,
            HardTrig.accelTriggerG, HardTrig.accelConsecNeeded, HardTrig.requireGyroGate ? "AND" : "OR",
            HardTrig.gyroTriggerDps, HardTrig.gyroConsecNeeded
          );
        } else {
          Serial.println("[CFG] Unknown. Use DC_AT/DC_AN ML_* HD_* ML_P SHOW");
        }
      }
      line = "";
    } else {
      line += c;
      if (line.length() > 120) line = line.substring(0, 120);
    }
  }
}

/* ======== Arduino setup ======== */
void setup() {
  Serial.begin(115200);
  delay(2000);

  esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
  Serial.print("Booting HelmetCrashDev. Wakeup cause = ");
  Serial.println((int)cause);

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

  // TFLM target init
  tflite::InitializeTarget();

  Serial.println("Init TensorFlow Lite Micro...");
  if (!setupTFLM()) {
    Serial.println("TFLM init failed. Halting.");
    while (1) delay(1000);
  }

  Serial.println("Serial commands: DC_AT= DC_AN= ML_AT= ML_GT= ML_AN= ML_GN= ML_GATE= ML_P= HD_AT= HD_GT= HD_AN= HD_GN= HD_GATE= SHOW");

  gLastMotionMs = millis();
}

/* ======== Main loop ======== */
void loop() {
  const uint32_t nowMs = millis();

  handleSerialCommands();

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

  ImuSampleRaw raw;
  raw.ax = (int16_t)evt.accel[0];
  raw.ay = (int16_t)evt.accel[1];
  raw.az = (int16_t)evt.accel[2];
  raw.gx = (int16_t)evt.gyro[0];
  raw.gy = (int16_t)evt.gyro[1];
  raw.gz = (int16_t)evt.gyro[2];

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

  /* --- E) Periodic STATE update over BLE (0.5s) --- */
  static int stateCounter = 0;
  stateCounter++;
  if (stateCounter >= 50) {
    String sensorData;
    sensorData  = "Resultant G: ";
    sensorData += String(resultantG, 3);
    sensorData += " g \n";
    sensorData += "X: "; sensorData += String(ax_g, 3);
    sensorData += " g, Y: "; sensorData += String(ay_g, 3);
    sensorData += " g, Z: "; sensorData += String(az_g, 3);
    sensorData += " g";
    sendState(sensorData);
    stateCounter = 0;
  }

  /* --- F) Trigger / event capture logic --- */
  const bool cooldownOk = (nowMs - gLastAnyTriggerMs) >= TRIGGER_COOLDOWN_MS;

  // Evaluate hits for this sample
  bool dataHit = (resultantG >= gDataTrigAccelG);
  bool mlAccelHit = (resultantG >= MLTrig.accelTriggerG);
  bool mlGyroHit  = (gyroMagDps >= MLTrig.gyroTriggerDps);
  bool hdAccelHit = (resultantG >= HardTrig.accelTriggerG);
  bool hdGyroHit  = (gyroMagDps >= HardTrig.gyroTriggerDps);

  if (!eventInProgress && preFull && cooldownOk) {
    bool dataTrigNow = evalDataTrigger(dataHit);
    bool mlTrigNow   = evalTrigger(MLTrig, MLState, mlAccelHit, mlGyroHit);
    bool hdTrigNow   = evalTrigger(HardTrig, HardState, hdAccelHit, hdGyroHit);

    // Data trigger must also be considered "triggered" if ML or Hard triggers:
    if (dataTrigNow || mlTrigNow || hdTrigNow) {
      gLastAnyTriggerMs = nowMs;

      evDataTrig = true;
      if (mlTrigNow) { evMlTrig = true; evMlTrigAccel = resultantG; evMlTrigGyro = gyroMagDps; }
      if (hdTrigNow) { evHardTrig = true; evHdTrigAccel = resultantG; evHdTrigGyro = gyroMagDps; }

      startEventCapture(raw);

      // reset so we don't instantly retrigger
      resetTriggerState(MLState);
      resetTriggerState(HardState);
      gDataOverCount = 0;

      Serial.printf("\n*** EVENT CAPTURE STARTED (data/ml/hard). a=%.2fg gyro=%.0f dps ***\n",
                    resultantG, gyroMagDps);
    }
  }

  // If event is in progress, keep filling POST samples and latch ML/Hard triggers if they happen during capture
  if (eventInProgress) {
    // While capturing, keep checking ML/Hard triggers for latching (within-window)
    bool mlTrigNow = evalTrigger(MLTrig, MLState, mlAccelHit, mlGyroHit);
    bool hdTrigNow = evalTrigger(HardTrig, HardState, hdAccelHit, hdGyroHit);

    if (mlTrigNow && !evMlTrig) { evMlTrig = true; evMlTrigAccel = resultantG; evMlTrigGyro = gyroMagDps; }
    if (hdTrigNow && !evHardTrig) { evHardTrig = true; evHdTrigAccel = resultantG; evHdTrigGyro = gyroMagDps; }

    // Append post samples (we already wrote the trigger sample into windowBuf[64])
    if (eventPostRemaining > 0) {
      if (windowWriteIdx < WINDOW_SAMPLES) {
        windowBuf[windowWriteIdx++] = raw;
      }
      eventPostRemaining--;
    }

    if (eventPostRemaining == 0) {
      finalizeEventAndReport();
    }
  }

  /* --- G) Update pre-ring at END so it represents samples BEFORE the current sample next loop --- */
  preRing[preIndex] = raw;
  preIndex = (preIndex + 1) % PRE_SAMPLES;
  if (!preFull && preIndex == 0) preFull = true;

  /* --- H) Auto deep sleep after inactivity --- */
  if ((nowMs - gLastMotionMs) > SLEEP_TIMEOUT_MS) {
    enterDeepSleep("no motion (2 minutes)");
  }
}
