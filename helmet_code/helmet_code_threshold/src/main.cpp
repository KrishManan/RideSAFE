#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <math.h>
#include <esp_sleep.h>

#include <ICM42670P.h>   // TDK/Invensense ICM-42670P official library

/* ======== IMU instance (I2C, AP_SDO low → LSB=0 → addr 0x68) ======== */
ICM42670 IMU(Wire, 0);

/* ======== BLE Server Name ======== */
#define BLE_NAME    "RideSAFE-Normal-Case"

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
constexpr int IMU_INT_PIN   = 12;   // IMU interrupt (ICM42670P INT1)
constexpr int BOOT_BTN_PIN  = 0;    // BOOT/IO0, 10k pull-up, button to GND

/* ======== Battery / Charger pins ======== */
constexpr int VBAT_PIN  = 8;   // ADC1_CH7: VBAT via 200k / 100k divider
constexpr int STAT2_PIN = 9;   // MCP73871 STAT2 (open-drain, active-low)
constexpr int STAT1_PIN = 10;  // MCP73871 STAT1 (open-drain, active-low)
constexpr int PG_PIN    = 11;  // MCP73871 PG    (open-drain, active-low)

constexpr int SEL_PIN   = 4;   // Control outputs to MCP73871
constexpr int CE_PIN    = 5;
constexpr int TE_PIN    = 6;
constexpr int PROG2_PIN = 7;

/* Crash detection parameters */
float IMPACT_AXIS_G = 4.0f;

/* Sample rate settings */
constexpr uint16_t ACCEL_ODR_HZ = 100;
constexpr uint16_t ACCEL_FSR_G  = 16;    // ±16g
constexpr uint16_t GYRO_ODR_HZ  = 100;
constexpr uint16_t GYRO_FSR_DPS = 2000;  // ±2000 dps

/* Raw -> physical units */
const float ACCEL_SCALE_G_PER_LSB  = (float)ACCEL_FSR_G  / 32768.0f;
const float GYRO_SCALE_DPS_PER_LSB = (float)GYRO_FSR_DPS / 32768.0f;

/* Software "FIFO snapshot" settings */
constexpr int SNAP_WINDOW = 42;

struct ImuSample {
  float ax_g, ay_g, az_g;
  float gx_dps, gy_dps, gz_dps;
  float resultantG;
};

ImuSample ringBuf[SNAP_WINDOW];
int       ringIndex = 0;
bool      ringFull  = false;

bool        crashInProgress      = false;
int         postSamplesRemaining = 0;
constexpr int POST_SAMPLES       = SNAP_WINDOW;
String      crashSnapshot;

int          stateCounter = 0;
unsigned long loopCounter = 0;

/* ======== Inactivity → deep sleep tracking ======== */
constexpr float   STILL_DELTA_G       = 0.15f;       // |resultantG - 1g| below this ≈ “still”
constexpr uint32_t SLEEP_TIMEOUT_MS   = 120000UL;    // 2 minutes
uint32_t   gLastMotionMs = 0;

/* ======== Battery / Charge state helpers ======== */

enum class ChargeState : uint8_t {
  NO_INPUT = 0,    // running on battery, no USB/adapter
  CHARGING = 1,    // precharge / fast charge
  CHARGE_DONE = 2, // termination / done
  FAULT = 3,       // some fault condition (approximation)
  UNKNOWN = 255
};

// Call this in setup():
void setupADC() {
  analogReadResolution(12);            // 0..4095
  analogSetAttenuation(ADC_11db);      // full-scale ~= 3.3 V on S3
}

static float readVBatVolts() {
  // Throw away first sample to let S/H cap settle
  (void)analogRead(VBAT_PIN);
  delayMicroseconds(200);  // short settle time

  // Average a few samples
  const int N = 8;
  uint32_t sum_mV = 0;
  for (int i = 0; i < N; ++i) {
    sum_mV += analogReadMilliVolts(VBAT_PIN);  // calibrated ADC reading
    delayMicroseconds(200);
  }
  float v_adc = (float)sum_mV / (1000.0f * N);  // convert mV → V

  // Undo the divider (200k / 100k = factor 3.0)
  float v_bat = v_adc * 3.0f;

  // Small calibration factor to match DMM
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
  bool pg_is_low    = (digitalRead(PG_PIN)    == LOW);  // PG active (input present)
  bool stat1_is_low = (digitalRead(STAT1_PIN) == LOW);
  bool stat2_is_low = (digitalRead(STAT2_PIN) == LOW);

  // No input (Table 5-1: STAT1=Hi-Z, STAT2=Hi-Z, PG=Hi-Z)
  if (!pg_is_low && !stat1_is_low && !stat2_is_low) {
    return ChargeState::NO_INPUT;
  }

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

/* Build a human-readable battery status string for BLE + Serial */
static String buildBatteryStatusString() {
  float vbat = readVBatVolts();
  uint8_t soc = estimateSocPercent(vbat);
  ChargeState cs = getChargeState();

  bool pg_is_low = (digitalRead(PG_PIN) == LOW);
  const char* pgStr = pg_is_low ? "USB" : "BAT";

  String s;
  s.reserve(64);
  s  = "VBAT=";
  s += String(vbat, 2);
  s += " V, SOC=";
  s += String(soc);
  s += " %, PG=";
  s += pgStr;
  s += ", CHG=";
  s += chargeStateToString(cs);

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
  void onSubscribe(NimBLECharacteristic* c,
                   NimBLEConnInfo& info,
                   uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) {
      gStateNotify   = notif;
      gStateIndicate = indic;
      Serial.printf("STATE CCCD: notify=%d indicate=%d\n", notif, indic);
    } else if (c == gCrashChar) {
      gCrashNotify   = notif;
      gCrashIndicate = indic;
      Serial.printf("CRASH CCCD: notify=%d indicate=%d\n", notif, indic);
    } else if (c == gBattChar) {
      gBattNotify    = notif;
      gBattIndicate  = indic;
      Serial.printf("BATT CCCD: notify=%d indicate=%d\n", notif, indic);
    }
  }
} gTxCallbacks;

/* ======== BLE setup ======== */
static void setupBLE() {
  NimBLEDevice::init(BLE_NAME);
  NimBLEDevice::setDeviceName(BLE_NAME);
  NimBLEDevice::setMTU(185);

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(new ServerCallbacks());

  NimBLEService* svc = gServer->createService(SVC_UUID);

  // STATE
  gStateChar = svc->createCharacteristic(
    STATE_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("state_ready");

  // CRASH
  gCrashChar = svc->createCharacteristic(
    CRASH_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  gCrashChar->setCallbacks(&gTxCallbacks);
  gCrashChar->setValue("crash_ready");

  // Battery / Charge status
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

/* ======== BLE helpers: chunked sending ======== */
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
        chunk    = "";
        lineCount = 0;
      }
    }
  }

  if (chunk.length() > 0) {
    _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
  }
}

static inline void sendState(const String& s) {
  if (!(gStateNotify || gStateIndicate) || !gStateChar) return;
  sendInChunks(gStateChar, gStateNotify, gStateIndicate, s, 3);
}

static inline void sendCrash(const String& s) {
  if (!(gCrashNotify || gCrashIndicate) || !gCrashChar) {
    Serial.println("[BLE] CRASH not sent: not subscribed");
    return;
  }
  const char* begin = "CRASH_BEGIN\n";
  const char* end   = "CRASH_END\n";
  _sendChunk(gCrashChar, gCrashNotify, gCrashIndicate, begin, strlen(begin));
  sendInChunks(gCrashChar, gCrashNotify, gCrashIndicate, s, 3);
  _sendChunk(gCrashChar, gCrashNotify, gCrashIndicate, end, strlen(end));
}

static inline void sendBattery(const String& s) {
  if (!(gBattNotify || gBattIndicate) || !gBattChar) return;
  _sendChunk(gBattChar, gBattNotify, gBattIndicate, s.c_str(), s.length());
}

/* ======== Software “FIFO snapshot” helpers ======== */
static void appendSampleLine(String& out, int index, const ImuSample& s) {
  out += String(index);
  out += ", ";
  out += String(s.resultantG, 3); out += ", ";
  out += String(s.ax_g, 3);       out += ", ";
  out += String(s.ay_g, 3);       out += ", ";
  out += String(s.az_g, 3);       out += ", ";
  out += String(s.gx_dps, 1);     out += ", ";
  out += String(s.gy_dps, 1);     out += ", ";
  out += String(s.gz_dps, 1);     out += "\n";
}

static void appendSnapshotHeader(String& out,
                                 int preSets,
                                 int postSets) {
  out += "\n=== SNAPSHOT (software FIFO) ===\n";
  out += "Pre-window samples: ";
  out += String(preSets);
  out += " | Post-window target: ";
  out += String(postSets);
  out += "\nIndex, Resultant[g], ax[g], ay[g], az[g], ";
  out += "gx[dps], gy[dps], gz[dps]\n";
}

/* ======== IMU WoM interrupt handler (not really used in deep sleep) ======== */
volatile bool gImuWakeFlag = false;
void IRAM_ATTR imu_irq_handler() {
  gImuWakeFlag = true;
}

/* ======== Enter deep sleep (auto or manual) ======== */
static void enterDeepSleep(const char* reason) {
  Serial.println();
  Serial.print("[SLEEP] Preparing to enter deep sleep (reason: ");
  Serial.print(reason);
  Serial.println(")");

  // Log last battery status
  String batt = buildBatteryStatusString();
  Serial.print("[SLEEP] Last battery status: ");
  Serial.println(batt);

  // Configure IMU low-power Wake-on-Motion so it drives IMU_INT_PIN on motion
  Serial.println("[SLEEP] Configuring IMU Wake-on-Motion...");
  IMU.startWakeOnMotion(IMU_INT_PIN, imu_irq_handler);

  delay(20);

  // Configure wake source: EXT0 on IMU_INT_PIN (wake when INT goes HIGH)
  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
  esp_sleep_enable_ext0_wakeup((gpio_num_t)IMU_INT_PIN, 1); // 1 = wake on HIGH

  Serial.println("[SLEEP] Going to deep sleep now. Move the helmet to wake.");
  Serial.flush();

  // Optional: clean BLE stack (if this causes build issues, you can comment it)
  // NimBLEDevice::deinit(true);

  esp_deep_sleep_start();

  // execution never returns here
}

/* ======== Arduino setup ======== */
void setup() {
  Serial.begin(115200);
  delay(2000);

  esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
  Serial.print("Booting HelmetCrashDev. Wakeup cause = ");
  Serial.println((int)cause);

  Serial.println("Booting HelmetCrashDev with ICM42670P + battery telemetry...");

  setupADC();

  // Configure charger control pins (simple defaults for now)
  pinMode(SEL_PIN,   OUTPUT);
  pinMode(CE_PIN,    OUTPUT);
  pinMode(TE_PIN,    OUTPUT);
  pinMode(PROG2_PIN, OUTPUT);

  digitalWrite(SEL_PIN,   HIGH);  // treat as AC/USB present path
  digitalWrite(CE_PIN,    HIGH);  // enable charging
  digitalWrite(TE_PIN,    LOW);   // safety timer enabled
  digitalWrite(PROG2_PIN, LOW);   // 100 mA USB limit (per your notes)

  // Charger status + VBAT input pins
  pinMode(PG_PIN,    INPUT);
  pinMode(STAT1_PIN, INPUT);
  pinMode(STAT2_PIN, INPUT);
  pinMode(VBAT_PIN,  INPUT);

  // BOOT button + IMU INT
  pinMode(BOOT_BTN_PIN, INPUT_PULLUP);  // 10k external pull-up + button to GND
  pinMode(IMU_INT_PIN,  INPUT);        // level driven by IMU

  Serial.println("Starting NimBLE server...");
  setupBLE();

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  Serial.println("Init ICM42670P...");
  int rc = IMU.begin();
  Serial.print("IMU.begin() rc = ");
  Serial.println(rc);

  if (rc != 0) {
    Serial.println("IMU begin failed. Check wiring/address. Halting.");
    while (1) delay(1000);
  }
  Serial.println("ICM42670P connected.");

  IMU.startAccel(ACCEL_ODR_HZ, ACCEL_FSR_G);
  IMU.startGyro(GYRO_ODR_HZ, GYRO_FSR_DPS);
  delay(100); // allow IMU to start

  Serial.print("Accel ODR: "); Serial.print(ACCEL_ODR_HZ);
  Serial.print(" Hz, FSR: ±"); Serial.print(ACCEL_FSR_G); Serial.println(" g");

  Serial.print("Gyro  ODR: "); Serial.print(GYRO_ODR_HZ);
  Serial.print(" Hz, FSR: ±"); Serial.print(GYRO_FSR_DPS); Serial.println(" dps");

  Serial.print("Accel scale ~ ");
  Serial.print(ACCEL_SCALE_G_PER_LSB, 6);
  Serial.println(" g/LSB");

  Serial.print("Gyro  scale ~ ");
  Serial.print(GYRO_SCALE_DPS_PER_LSB, 6);
  Serial.println(" dps/LSB");

  Serial.print("Armed. When resultant |a| >= ");
  Serial.print(IMPACT_AXIS_G);
  Serial.println(" g, a snapshot will be captured and sent.");

  gLastMotionMs = millis();
}

/* ======== Main loop ======== */
void loop() {
  loopCounter++;
  uint32_t now = millis();

  if (loopCounter % 1000 == 0) {
    Serial.println("[DEBUG] loop heartbeat...");
  }

  /* --- A) Manual deep sleep via BOOT button --- */
  static uint32_t bootPressStart = 0;
  bool bootLow = (digitalRead(BOOT_BTN_PIN) == LOW);
  if (bootLow) {
    if (bootPressStart == 0) {
      bootPressStart = now;
    } else if (now - bootPressStart > 500) {   // held > 500 ms
      enterDeepSleep("BOOT button");
    }
  } else {
    bootPressStart = 0;
  }

  /* --- B) Periodic battery update (~every 2s) --- */
  static uint32_t lastBattMs = 0;
  if (now - lastBattMs >= 2000) {
    lastBattMs = now;
    String batt = buildBatteryStatusString();
    Serial.print("[BAT] ");
    Serial.println(batt);
    sendBattery(batt);
  }

  /* --- C) IMU sampling --- */
  inv_imu_sensor_event_t evt;

  int rc = IMU.getDataFromRegisters(evt);
  if (rc != 0) {
    Serial.print("IMU read error, rc = ");
    Serial.println(rc);
    delay(5);
    stateCounter++;
    return;
  }

  float ax_g = (float)evt.accel[0] * ACCEL_SCALE_G_PER_LSB;
  float ay_g = (float)evt.accel[1] * ACCEL_SCALE_G_PER_LSB;
  float az_g = (float)evt.accel[2] * ACCEL_SCALE_G_PER_LSB;

  float gx_dps = (float)evt.gyro[0] * GYRO_SCALE_DPS_PER_LSB;
  float gy_dps = (float)evt.gyro[1] * GYRO_SCALE_DPS_PER_LSB;
  float gz_dps = (float)evt.gyro[2] * GYRO_SCALE_DPS_PER_LSB;

  float resultantG = sqrtf(ax_g * ax_g + ay_g * ay_g + az_g * az_g);

  // motion / inactivity tracking
  float deltaFrom1g = fabsf(resultantG - 1.0f);
  if (deltaFrom1g > STILL_DELTA_G) {
    gLastMotionMs = now;
  }

  ImuSample sample;
  sample.ax_g       = ax_g;
  sample.ay_g       = ay_g;
  sample.az_g       = az_g;
  sample.gx_dps     = gx_dps;
  sample.gy_dps     = gy_dps;
  sample.gz_dps     = gz_dps;
  sample.resultantG = resultantG;

  ringBuf[ringIndex] = sample;
  ringIndex = (ringIndex + 1) % SNAP_WINDOW;
  if (!ringFull && ringIndex == 0) {
    ringFull = true;
  }

  /* --- D) Periodic IMU "state" update over BLE --- */
  if (stateCounter >= 50) {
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

  /* --- E) Crash detection & snapshot --- */
  if (!crashInProgress && ringFull && (resultantG >= IMPACT_AXIS_G)) {
    crashInProgress      = true;
    postSamplesRemaining = POST_SAMPLES;
    crashSnapshot        = "";

    Serial.println();
    Serial.print("*** CRASH TRIGGERED (");
    Serial.print(resultantG, 3);
    Serial.print(" >= ");
    Serial.print(IMPACT_AXIS_G, 3);
    Serial.println(" g) ***");

    appendSnapshotHeader(crashSnapshot, SNAP_WINDOW, POST_SAMPLES);

    int idx = ringIndex;  // oldest sample
    for (int i = 0; i < SNAP_WINDOW; ++i) {
      appendSampleLine(crashSnapshot, i, ringBuf[idx]);
      idx = (idx + 1) % SNAP_WINDOW;
    }

    Serial.println("Pre-window snapshot captured; collecting post-event samples...");
  }

  if (crashInProgress && postSamplesRemaining > 0) {
    int postIndex = SNAP_WINDOW + (POST_SAMPLES - postSamplesRemaining);
    appendSampleLine(crashSnapshot, postIndex, sample);
    postSamplesRemaining--;

    if (postSamplesRemaining == 0) {
      crashInProgress = false;
      Serial.println("Post-event capture complete; sending crash snapshot over BLE.");

      Serial.print(crashSnapshot);
      sendCrash(crashSnapshot);

      Serial.println("Re-armed. Throw again when ready.\n");
      crashSnapshot = "";
    }
  }

  /* --- F) Auto deep sleep after inactivity --- */
  if ((now - gLastMotionMs) > SLEEP_TIMEOUT_MS) {
    enterDeepSleep("no motion (2 minutes)");
  }

  delay(2);
  stateCounter++;
}
