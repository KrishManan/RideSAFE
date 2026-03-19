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

/* ======== SERIAL DEMO PROTOCOL ======== */
#define DEMO_SERIAL 1



/* ======== BLE Server Name ======== */
#define BLE_NAME    "RideSAFE-Serial-Demo"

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

/* ======== Trigger config (two independent systems) ======== */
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
static TriggerConfig MLTrig = {
  /*accelTriggerG*/      4.0f,
  /*gyroTriggerDps*/     400.0f,
  /*accelConsecNeeded*/  2,
  /*gyroConsecNeeded*/   2,
  /*requireGyroGate*/    false
};

static TriggerConfig CrashTrig = {
  /*accelTriggerG*/      14.0f,
  /*gyroTriggerDps*/     800.0f,
  /*accelConsecNeeded*/  1,
  /*gyroConsecNeeded*/   1,
  /*requireGyroGate*/    true
};

static float gCrashSeqMaxG = 0.0f;


static TriggerState MLState;
static TriggerState CrashState;

/* ======== Cooldowns ======== */
// IMPORTANT: Do NOT block the hard-threshold just because ML capture started.
constexpr uint32_t CRASH_COOLDOWN_MS       = 3000;
constexpr uint32_t ML_CAPTURE_COOLDOWN_MS  = 3000;

static uint32_t gLastCrashSentMs        = 0;  // when we actually reported a crash (THRESH or ML crash)
static uint32_t gLastMlCaptureStartMs   = 0;  // when we started ML capture (not a crash yet)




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
static inline int i_min(int a, int b) { return (a < b) ? a : b; }

static void sanitizeTriggerConfigs() {
  // Ensure sane minimums
  MLTrig.accelConsecNeeded   = i_max(1, MLTrig.accelConsecNeeded);
  MLTrig.gyroConsecNeeded    = i_max(1, MLTrig.gyroConsecNeeded);
  CrashTrig.accelConsecNeeded= i_max(1, CrashTrig.accelConsecNeeded);
  CrashTrig.gyroConsecNeeded = i_max(1, CrashTrig.gyroConsecNeeded);

  // Ensure ML has "room" so CrashTrig can be strictly lower.
  if (MLTrig.accelConsecNeeded <= 1) MLTrig.accelConsecNeeded = 2;
  if (MLTrig.gyroConsecNeeded  <= 1) MLTrig.gyroConsecNeeded  = 2;

  // Force CrashTrig consecutive sample requirements to be LOWER than ML's.
  CrashTrig.accelConsecNeeded = i_min(CrashTrig.accelConsecNeeded, i_max(1, MLTrig.accelConsecNeeded - 1));
  CrashTrig.gyroConsecNeeded  = i_min(CrashTrig.gyroConsecNeeded,  i_max(1, MLTrig.gyroConsecNeeded  - 1));

  // If crash requires gyro gate, gyroConsecNeeded must stay >=1
  if (CrashTrig.requireGyroGate) {
    CrashTrig.gyroConsecNeeded = i_max(1, CrashTrig.gyroConsecNeeded);
  }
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
    gStateNotify = gStateIndicate = gCrashNotify = gCrashIndicate = false;
    gBattNotify  = gBattIndicate  = false;
    NimBLEDevice::startAdvertising();
    Serial.println("BLE client disconnected; advertising restarted.");
  }
};

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo&, uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) { gStateNotify = notif; gStateIndicate = indic; }
    else if (c == gCrashChar) { gCrashNotify = notif; gCrashIndicate = indic; }
    else if (c == gBattChar)  { gBattNotify  = notif; gBattIndicate  = indic; }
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
  // We expect INDICATE subscription here.
  if (!gCrashIndicate || !gCrashChar) {
    Serial.println("[BLE] CRASH not sent: not subscribed for INDICATE");
    return;
  }
  _sendChunk(gCrashChar, /*canNotify*/false, /*canIndicate*/true, s.c_str(), s.length());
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

static float kCrashThreshold = 0.50f;

#if DEMO_SERIAL
// 2–4 Hz telemetry (set to 250ms = 4 Hz)
constexpr uint32_t SERIAL_TELEM_PERIOD_MS = 250;

// Protocol:
//  T,ms,ax,ay,az,gx,gy,gz
//  E,ms,TYPE,kv...
//  WSTART,KIND,ms
//  W,KIND,i,ax,ay,az,gx,gy,gz
//  WEND,KIND
//  CRASHLINE,ms,<same string you send over BLE>

static inline void serialSendLine(const String& s) {
  Serial.println(s);
}

static inline void serialSendCfg() {
  String s;
  s.reserve(160);

  s = "CFG,ML,"
      "AT=" + String(MLTrig.accelTriggerG, 2) +
      ",GT=" + String(MLTrig.gyroTriggerDps, 1) +
      ",AN=" + String(MLTrig.accelConsecNeeded) +
      ",GN=" + String(MLTrig.gyroConsecNeeded) +
      ",GATE=" + String(MLTrig.requireGyroGate ? 1 : 0);
  serialSendLine(s);

  s = "CFG,THRESH,"
      "AT=" + String(CrashTrig.accelTriggerG, 2) +
      ",GT=" + String(CrashTrig.gyroTriggerDps, 1) +
      ",AN=" + String(CrashTrig.accelConsecNeeded) +
      ",GN=" + String(CrashTrig.gyroConsecNeeded) +
      ",GATE=" + String(CrashTrig.requireGyroGate ? 1 : 0);
  serialSendLine(s);

  s = "CFG,MLTHR,PC_THR=" + String(kCrashThreshold, 4);
  serialSendLine(s);
}

static inline void serialSendTelemetry(uint32_t ms,
                                       float ax, float ay, float az,
                                       float gx, float gy, float gz) {
  // Keep it compact CSV for fast parsing.
  Serial.print("T,"); Serial.print(ms);
  Serial.print(","); Serial.print(ax, 4);
  Serial.print(","); Serial.print(ay, 4);
  Serial.print(","); Serial.print(az, 4);
  Serial.print(","); Serial.print(gx, 2);
  Serial.print(","); Serial.print(gy, 2);
  Serial.print(","); Serial.print(gz, 2);
  Serial.println();
}

static inline void serialEvent(uint32_t ms, const char* type, const String& kv = "") {
  Serial.print("E,"); Serial.print(ms);
  Serial.print(","); Serial.print(type);
  if (kv.length()) { Serial.print(","); Serial.print(kv); }
  Serial.println();
}

static inline void serialWindowStart(const char* kind, uint32_t ms) {
  Serial.print("WSTART,"); Serial.print(kind);
  Serial.print(","); Serial.print(ms);
  Serial.println();
}

static inline void serialWindowRow(const char* kind, int i,
                                   float ax, float ay, float az,
                                   float gx, float gy, float gz) {
  Serial.print("W,"); Serial.print(kind);
  Serial.print(","); Serial.print(i);
  Serial.print(","); Serial.print(ax, 5);
  Serial.print(","); Serial.print(ay, 5);
  Serial.print(","); Serial.print(az, 5);
  Serial.print(","); Serial.print(gx, 3);
  Serial.print(","); Serial.print(gy, 3);
  Serial.print(","); Serial.print(gz, 3);
  Serial.println();
}

static inline void serialWindowEnd(const char* kind) {
  Serial.print("WEND,"); Serial.println(kind);
}

static inline void serialCrashLine(uint32_t ms, const String& line) {
  Serial.print("CRASHLINE,"); Serial.print(ms); Serial.print(",");
  Serial.println(line);
}
#endif

/* ======== THRESH window capture (serial demo only) ======== */
#if DEMO_SERIAL
  static bool  threshCaptureInProgress = false;
  static int   threshPostRemaining     = 0;
  static int   threshWindowWriteIdx    = 0;
  static ImuSampleRaw threshWindowBuf[WINDOW_SAMPLES];
  static uint32_t threshTriggerMs      = 0;
#endif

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

static String buildCrashLineML(float gmax, float pCrash) {
  float pNon = 1.0f - pCrash;

  String s;
  s.reserve(160);
  s  = "CRASH DETECTED MAX_G: ";
  s += String(gmax, 2);
  s += "G REASON: ML INFO: P(C)=";
  s += String(pCrash, 4);
  s += " P(NC)=";
  s += String(pNon, 4);
  return s;
}

static String buildCrashLineThreshold(float gmax) {
  String s;
  s.reserve(200);
  s  = "CRASH DETECTED MAX_G: ";
  s += String(gmax, 2);
  s += "G REASON: Threshold INFO: AT=";
  s += String(CrashTrig.accelTriggerG, 2);
  s += ", GT=";
  s += String(CrashTrig.gyroTriggerDps, 1);
  s += ", AN=";
  s += String(CrashTrig.accelConsecNeeded);
  s += ", GN=";
  s += String(CrashTrig.gyroConsecNeeded);
  s += ", GATE=";
  s += String(CrashTrig.requireGyroGate ? 1 : 0);
  return s;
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

  // TFLM target init (recommended)
  tflite::InitializeTarget();

  Serial.println("Init TensorFlow Lite Micro...");
  if (!setupTFLM()) {
    Serial.println("TFLM init failed. Halting.");
    while (1) delay(1000);
  }

  // ✅ Enforce "Crash consec < ML consec"
  sanitizeTriggerConfigs();

  Serial.println("Trigger configs (sanitized):");
  Serial.printf("  ML:    a>=%.2fg (N=%d) %s gyro>=%.0f (N=%d)\n",
                MLTrig.accelTriggerG, MLTrig.accelConsecNeeded,
                MLTrig.requireGyroGate ? "AND" : "OR",
                MLTrig.gyroTriggerDps, MLTrig.gyroConsecNeeded);

  Serial.printf("  CRASH: a>=%.2fg (N=%d) %s gyro>=%.0f (N=%d)\n",
                CrashTrig.accelTriggerG, CrashTrig.accelConsecNeeded,
                CrashTrig.requireGyroGate ? "AND" : "OR",
                CrashTrig.gyroTriggerDps, CrashTrig.gyroConsecNeeded);

  Serial.printf("ML crash threshold: %.2f\n", kCrashThreshold);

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

  #if DEMO_SERIAL
    static uint32_t lastTelemMs = 0;
    if (nowMs - lastTelemMs >= SERIAL_TELEM_PERIOD_MS) {
      lastTelemMs = nowMs;
      serialSendTelemetry(nowMs, ax_g, ay_g, az_g, gx_dps, gy_dps, gz_dps);
    }
  #endif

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

  /* --- G) Trigger logic: THRESH FIRST, ALWAYS --- */
  const bool crashCooldownOk = (nowMs - gLastCrashSentMs) >= CRASH_COOLDOWN_MS;
  const bool mlCooldownOk    = (nowMs - gLastMlCaptureStartMs) >= ML_CAPTURE_COOLDOWN_MS;

  // Allow threshold evaluation even during ML capture (so it can interrupt),
  // but still respect crash cooldown to avoid spamming.
  const bool allowCrashEval = crashCooldownOk || mlCaptureInProgress;

  if (allowCrashEval) {
    bool cAccelHit = (resultantG >= CrashTrig.accelTriggerG);
    bool cGyroHit  = (gyroMagDps >= CrashTrig.gyroTriggerDps);

    // Track peak G while accel is "in streak" (resets when streak breaks)
    if (cAccelHit) gCrashSeqMaxG = fmaxf(gCrashSeqMaxG, resultantG);
    else gCrashSeqMaxG = 0.0f;

    if (evalTrigger(CrashTrig, CrashState, cAccelHit, cGyroHit)) {
      gLastCrashSentMs = nowMs;

      #if DEMO_SERIAL
        {
          String kv;
          kv.reserve(120);
          kv  = "resultantG=" + String(resultantG, 3)
              + ",gyroMagDps=" + String(gyroMagDps, 1)
              + ",AT=" + String(CrashTrig.accelTriggerG, 2)
              + ",GT=" + String(CrashTrig.gyroTriggerDps, 1)
              + ",AN=" + String(CrashTrig.accelConsecNeeded)
              + ",GN=" + String(CrashTrig.gyroConsecNeeded)
              + ",GATE=" + String(CrashTrig.requireGyroGate ? 1 : 0);
          serialEvent(nowMs, "THRESH_TRIGGER", kv);
        }

        // Start a 128-sample window capture for the Python popup (does NOT affect BLE behavior)
        if (!threshCaptureInProgress && preFull) {
          threshCaptureInProgress = true;
          threshTriggerMs = nowMs;
          threshPostRemaining = POST_SAMPLES - 1;

          // Copy PRE (oldest->newest)
          int idx2 = preIndex;
          for (int i = 0; i < PRE_SAMPLES; i++) {
            threshWindowBuf[i] = preRing[idx2];
            idx2 = (idx2 + 1) % PRE_SAMPLES;
          }
          // current sample as first POST
          threshWindowBuf[PRE_SAMPLES] = raw;
          threshWindowWriteIdx = PRE_SAMPLES + 1;
        }
  #endif


      mlCaptureInProgress = false;
      mlPostRemaining = 0;

      float gmax = (gCrashSeqMaxG > 0.0f) ? gCrashSeqMaxG : resultantG;
      gCrashSeqMaxG = 0.0f;

      String line = buildCrashLineThreshold(gmax);

      #if DEMO_SERIAL
        serialCrashLine(nowMs, line);
      #endif


      Serial.println("\n*** CRASH (THRESH) ***");
      Serial.println(line);
      sendCrashInfoOneLine(line);

      resetTriggerState(CrashState);
      resetTriggerState(MLState);
      return;
    }
  }


  // ML trigger (only if not already capturing)
  if (!mlCaptureInProgress && preFull && mlCooldownOk && crashCooldownOk) {
    bool mAccelHit = (resultantG >= MLTrig.accelTriggerG);
    bool mGyroHit  = (gyroMagDps >= MLTrig.gyroTriggerDps);

    if (evalTrigger(MLTrig, MLState, mAccelHit, mGyroHit)) {
      // NOTE: This is NOT a crash yet, so do NOT touch gLastCrashSentMs.
      gLastMlCaptureStartMs = nowMs;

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

      resetTriggerState(MLState);
      // Do NOT reset CrashState here; keep it able to trigger during capture.
      // resetTriggerState(CrashState);

      #if DEMO_SERIAL
        {
          String kv;
          kv.reserve(120);
          kv  = "trigResultantG=" + String(mlTrigAccel, 3)
              + ",trigGyroMagDps=" + String(mlTrigGyro, 1)
              + ",AT=" + String(MLTrig.accelTriggerG, 2)
              + ",GT=" + String(MLTrig.gyroTriggerDps, 1)
              + ",AN=" + String(MLTrig.accelConsecNeeded)
              + ",GN=" + String(MLTrig.gyroConsecNeeded)
              + ",GATE=" + String(MLTrig.requireGyroGate ? 1 : 0);
          serialEvent(nowMs, "ML_TRIGGER", kv);
        }
      #endif


      Serial.printf("\n*** ML TRIGGERED: a=%.2fg gyro=%.0f dps (capturing 128) ***\n",
                    mlTrigAccel, mlTrigGyro);
    }
  }

  /* --- H) Continue ML 128-window capture and inference --- */
  if (mlCaptureInProgress) {
    // Still allow CrashState to accumulate during capture:
    // (Crash evaluation is above; CrashState is not reset here.)

    if (mlPostRemaining > 0) {
      if (windowWriteIdx < WINDOW_SAMPLES) windowBuf[windowWriteIdx++] = raw;
      mlPostRemaining--;
    }

    if (mlPostRemaining == 0) {
      mlCaptureInProgress = false;

      #if DEMO_SERIAL
        // Dump ML window (scaled units) for Python popup
        serialWindowStart("ML", nowMs);
        for (int i = 0; i < WINDOW_SAMPLES; i++) {
          float ax = (float)windowBuf[i].ax * ACCEL_SCALE_G_PER_LSB;
          float ay = (float)windowBuf[i].ay * ACCEL_SCALE_G_PER_LSB;
          float az = (float)windowBuf[i].az * ACCEL_SCALE_G_PER_LSB;

          float gx = (float)windowBuf[i].gx * GYRO_SCALE_DPS_PER_LSB;
          float gy = (float)windowBuf[i].gy * GYRO_SCALE_DPS_PER_LSB;
          float gz = (float)windowBuf[i].gz * GYRO_SCALE_DPS_PER_LSB;

          serialWindowRow("ML", i, ax, ay, az, gx, gy, gz);
        }
        serialWindowEnd("ML");

        // Let Python start its "cool analyzing" animation right now
        serialEvent(nowMs, "ML_INFER_BEGIN");
      #endif


      uint32_t t0 = micros();
      float pCrash = runInferenceOnWindow(windowBuf);
      uint32_t t1 = micros();
      uint32_t infer_us = (t1 - t0);

      float pNon = 1.0f - pCrash;
      bool isCrash = (pCrash >= kCrashThreshold);

      #if DEMO_SERIAL
        {
          String kv;
          kv.reserve(120);
          kv  = "infer_us=" + String((unsigned long)infer_us)
              + ",pC=" + String(pCrash, 4)
              + ",pNC=" + String(pNon, 4)
              + ",thr=" + String(kCrashThreshold, 4)
              + ",dec=" + String(isCrash ? 1 : 0);
          serialEvent(nowMs, "ML_INFER_DONE", kv);
        }
      #endif


      Serial.printf("ML Inference: %lu us | pCrash=%.4f pNon=%.4f | %s\n",
                    (unsigned long)infer_us, pCrash, pNon, isCrash ? "CRASH" : "NO_CRASH");

      if (isCrash) {
        gLastCrashSentMs = nowMs;

        float gmax = computeMaxGOnWindow(windowBuf);

        // Message format
        String line = buildCrashLineML(gmax, pCrash);

        #if DEMO_SERIAL
          serialCrashLine(nowMs, line);
        #endif


        Serial.println("\n*** CRASH (ML) ***");
        Serial.println(line);
        sendCrashInfoOneLine(line);
      }

      // After inference cycle ends, clear ML state counts.
      resetTriggerState(MLState);
      // Keep CrashState from sticking around too long after capture ends
      // (optional, but usually safe to reset here).
      resetTriggerState(CrashState);
    }
  }

  #if DEMO_SERIAL
    // Continue threshold window capture (serial demo only)
    if (threshCaptureInProgress) {
      if (threshPostRemaining > 0) {
        if (threshWindowWriteIdx < WINDOW_SAMPLES) threshWindowBuf[threshWindowWriteIdx++] = raw;
        threshPostRemaining--;
      }

      if (threshPostRemaining == 0) {
        threshCaptureInProgress = false;

        // Dump THRESH window for Python popup
        serialWindowStart("THRESH", threshTriggerMs);
        for (int i = 0; i < WINDOW_SAMPLES; i++) {
          float ax = (float)threshWindowBuf[i].ax * ACCEL_SCALE_G_PER_LSB;
          float ay = (float)threshWindowBuf[i].ay * ACCEL_SCALE_G_PER_LSB;
          float az = (float)threshWindowBuf[i].az * ACCEL_SCALE_G_PER_LSB;

          float gx = (float)threshWindowBuf[i].gx * GYRO_SCALE_DPS_PER_LSB;
          float gy = (float)threshWindowBuf[i].gy * GYRO_SCALE_DPS_PER_LSB;
          float gz = (float)threshWindowBuf[i].gz * GYRO_SCALE_DPS_PER_LSB;

          serialWindowRow("THRESH", i, ax, ay, az, gx, gy, gz);
        }
        serialWindowEnd("THRESH");
      }
    }
    #endif


  /* --- I) Auto deep sleep after inactivity --- */
  if ((nowMs - gLastMotionMs) > SLEEP_TIMEOUT_MS) {
    enterDeepSleep("no motion (2 minutes)");
  }
}
