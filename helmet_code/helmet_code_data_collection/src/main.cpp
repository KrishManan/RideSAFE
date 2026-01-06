#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <math.h>

#include <ICM42670P.h>   // TDK/Invensense ICM-42670P official library

/* ======== IMU instance (I2C, AP_SDO low → addr 0x68) ======== */
ICM42670 IMU(Wire, 0);

/* ======== BLE Server Name ======== */
#define BLE_NAME    "RideSAFE-Data-Collection"

/* ======== BLE UUIDs ======== */
#define SVC_UUID        "12345678-1234-1234-1234-1234567890ab"
#define STATE_TX_UUID   "12345678-1234-1234-1234-1234567890ad" // <-- CURRENT ACCEL ONLY
#define CRASH_TX_UUID   "12345678-1234-1234-1234-1234567890ae" // <-- WINDOW DUMP ONLY

/* ======== Globals (BLE) ======== */
static NimBLEServer*          gServer;
static NimBLECharacteristic*  gStateChar;
static NimBLECharacteristic*  gCrashChar;
static bool                   gConnected      = false;
static uint16_t               gMTU            = 23;

static bool gStateNotify      = false, gStateIndicate = false;
static bool gCrashNotify      = false, gCrashIndicate = false;

/* I2C pins */
constexpr int SDA_PIN = 2;
constexpr int SCL_PIN = 1;

/* IMU INT + BOOT button pins */
constexpr int IMU_INT_PIN   = 12;   // IMU interrupt (ICM42670P INT1)

/* ======== Sample rate settings ======== */
constexpr uint16_t ACCEL_ODR_HZ = 100;
constexpr uint16_t ACCEL_FSR_G  = 16;    // ±16g
constexpr uint16_t GYRO_ODR_HZ  = 100;
constexpr uint16_t GYRO_FSR_DPS = 2000;  // ±2000 dps

/* Raw -> physical units */
const float ACCEL_SCALE_G_PER_LSB  = (float)ACCEL_FSR_G  / 32768.0f;
const float GYRO_SCALE_DPS_PER_LSB = (float)GYRO_FSR_DPS / 32768.0f;

/* ======== ML data collection window ========
   Capture: 64 pre + 64 post = 128 rows total (with trigger sample counted in POST).
*/
constexpr int PRE_SAMPLES    = 64;
constexpr int POST_SAMPLES   = 64;
constexpr int WINDOW_SAMPLES = PRE_SAMPLES + POST_SAMPLES; // 128

struct ImuSampleRaw {
  int16_t ax, ay, az;
  int16_t gx, gy, gz;
};

/* Pre-ring holds the LAST 64 samples BEFORE the current sample (we write to it at end of loop). */
static ImuSampleRaw preRing[PRE_SAMPLES];
static int  preIndex = 0;
static bool preFull  = false;

/* ======== Trigger thresholds (configurable) ========
   For collecting ML windows, not final crash classification.
*/
static float accelTriggerG    = 4.0f;   // "soft" accel trigger (debounced)
static float gyroTriggerDps   = 400.0f;  // gyro trigger (debounced)

/* Optional: "hard" accel trigger that bypasses gyro gating (very large hits) */
static float accelHardTriggerG = 14.0f;

/* ======== Debounce settings (configurable) ========
   Require N consecutive samples above threshold.
   At 200 Hz: 4 samples = 20 ms, 6 samples = 30 ms, etc.
*/
static int accelConsecNeeded = 2;
static int gyroConsecNeeded  = 4;
static int hardConsecNeeded  = 129;  // effectively disabled by default

/* If true: soft trigger requires BOTH accel + gyro debounced */
static bool requireGyroGate = false;

/* Runtime counters */
static int accelOverCount = 0;
static int gyroOverCount  = 0;
static int hardOverCount  = 0;

/* Optional: prevent spam triggers */
constexpr uint32_t TRIGGER_COOLDOWN_MS = 3000;
static uint32_t gLastTriggerMs = 0;

/* ======== Capture state ======== */
static bool   captureInProgress = false;
static int    postRemaining     = 0;   // remaining post samples to add AFTER trigger sample
static String captureDump;


/* ======== Crash Indication States ======== */
static volatile bool gCrashIndicationInFlight = false;
static volatile int  gCrashLastStatus = 0;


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
    NimBLEDevice::startAdvertising();
    Serial.println("BLE client disconnected; advertising restarted.");
  }
};

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo&, uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;

    if (c == gStateChar) {
      gStateNotify = notif; gStateIndicate = indic;
      Serial.printf("STATE CCCD: notify=%d indicate=%d (sub=0x%04x)\n", notif, indic, sub);
    } else if (c == gCrashChar) {
      gCrashNotify = notif; gCrashIndicate = indic;
      Serial.printf("CRASH CCCD: notify=%d indicate=%d (sub=0x%04x)\n", notif, indic, sub);
    }
  }

  // Some NimBLE-Arduino paths call this:
  void onStatus(NimBLECharacteristic* c, NimBLEConnInfo&, int code) {
    handleStatus(c, code);
  }

  // Some paths call this:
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


/* ======== BLE setup ======== */
static void setupBLE() {
  NimBLEDevice::init(BLE_NAME);
  NimBLEDevice::setDeviceName(BLE_NAME);
  NimBLEDevice::setMTU(185);

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(new ServerCallbacks());

  NimBLEService* svc = gServer->createService(SVC_UUID);

  // CURRENT ACCEL (STATE)
  gStateChar = svc->createCharacteristic(
    STATE_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY
  );
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("accel_ready");

  // WINDOW DUMP (CRASH)
  gCrashChar = svc->createCharacteristic(
    CRASH_TX_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::INDICATE
  );
  gCrashChar->setCallbacks(&gTxCallbacks);
  gCrashChar->setValue("dump_ready");

  svc->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->addServiceUUID(SVC_UUID);
  adv->setName(BLE_NAME);
  adv->start();

  Serial.println("BLE advertising started (ACCEL + DUMP).");
}

/* ======== BLE helpers: chunked sending (MTU-aware) ======== */
static bool _sendChunkReliable(NimBLECharacteristic* ch,
                               bool useIndicate,
                               const char* buf,
                               size_t len,
                               uint32_t confirmTimeoutMs = 5000) {
  if (!gConnected || !ch || !buf || len == 0) return false;

  ch->setValue((const uint8_t*)buf, len);

  if (!useIndicate) {
    bool ok = ch->notify();   // not reliable
    if (!ok) Serial.println("[BLE] notify() returned false");
    return ok;
  }

  // Must be subscribed for indications or indicate() will fail.
  gCrashIndicationInFlight = true;
  bool ok = ch->indicate();  // returns true if sent :contentReference[oaicite:3]{index=3}
  if (!ok) {
    gCrashIndicationInFlight = false;
    Serial.println("[BLE] indicate() returned false (not subscribed or busy?)");
    return false;
  }

  uint32_t t0 = millis();
  while (gConnected && gCrashIndicationInFlight && (millis() - t0) < confirmTimeoutMs) {
    delay(1);
  }

  if (gCrashIndicationInFlight) {
    Serial.println("[BLE] indication confirm TIMEOUT (onStatus not firing?)");
    return false;
  }

  return true;
}



static inline size_t _attPayloadMax() {
  // Default ATT_MTU is 23 => payload max 20 (= 23 - 3)
  // Many stacks negotiate higher; your gMTU is set on connect / MTU change.
  uint16_t mtu = gMTU;
  if (mtu < 23) mtu = 23;
  return (size_t)(mtu - 3);
}

static void sendDumpChunksReliable(NimBLECharacteristic* ch,
                                   const String& s,
                                   int maxLinesPerChunk = 3) {
  if (!gConnected || !ch) return;

  const size_t maxPayload = _attPayloadMax();
  String chunk;
  chunk.reserve((int)maxPayload + 16);

  int lineCount = 0;

  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    chunk += c;
    if (c == '\n') lineCount++;

    if (chunk.length() >= maxPayload || lineCount >= maxLinesPerChunk) {
      if (!_sendChunkReliable(ch, /*useIndicate=*/true, chunk.c_str(), chunk.length())) {
        Serial.println("[BLE] Indication failed/timeout during dump.");
        return;
      }
      chunk = "";
      lineCount = 0;
    }
  }

  if (chunk.length() > 0) {
    (void)_sendChunkReliable(ch, /*useIndicate=*/true, chunk.c_str(), chunk.length());
  }
}


static inline void _sendChunk(NimBLECharacteristic* ch,
                              bool canNotify,
                              bool canIndicate,
                              const char* buf,
                              size_t len) {
  if (!gConnected || !ch || !buf || len == 0) return;

  const size_t maxPayload = _attPayloadMax();

  // Split if caller hands us something bigger than ATT payload.
  size_t offset = 0;
  while (offset < len) {
    size_t n = len - offset;
    if (n > maxPayload) n = maxPayload;

    ch->setValue((const uint8_t*)(buf + offset), n);

    // Keep your original preference order (notify first).
    // If you want reliability over throughput for dumps, flip this to prefer indicate.
    if (canNotify) ch->notify();
    else if (canIndicate) ch->indicate();

    offset += n;

    // Throttle a bit so the phone/app can keep up (tune as needed).
    // If you're still dropping, increase this slightly OR switch to indications for dumps.
    delay(2);
  }
}

// static void sendInChunks(NimBLECharacteristic* ch,
//                          bool canNotify,
//                          bool canIndicate,
//                          const String& s,
//                          int maxLinesPerChunk = 3) {
//   if (!gConnected || !ch) return;

//   const size_t maxPayload = _attPayloadMax();

//   int lineCount = 0;
//   String chunk;
//   chunk.reserve((int)maxPayload + 16);

//   for (size_t i = 0; i < s.length(); i++) {
//     char c = s[i];
//     chunk += c;

//     if (c == '\n') lineCount++;

//     // Flush if we hit either:
//     // 1) the MTU-based payload size, OR
//     // 2) the line-based batching limit.
//     if (chunk.length() >= maxPayload || lineCount >= maxLinesPerChunk) {
//       _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
//       chunk = "";
//       lineCount = 0;
//     }
//   }

//   if (chunk.length() > 0) {
//     _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
//   }
// }


static inline void sendAccelState(const String& s) {
  if (!(gStateNotify || gStateIndicate) || !gStateChar) return;
  _sendChunk(gStateChar, gStateNotify, gStateIndicate, s.c_str(), s.length());
}

static inline void sendDump(const String& s) {
  if (!gConnected || !gCrashChar) return;

  const bool useIndicate = gCrashIndicate; // requires CCCD 0x0002
  const bool useNotify   = gCrashNotify;   // requires CCCD 0x0001

  if (!useIndicate && !useNotify) {
    Serial.println("[BLE] DUMP not sent: client not subscribed");
    return;
  }

  Serial.printf("[BLE] Sending dump using %s (MTU=%u)\n",
                useIndicate ? "INDICATE" : "NOTIFY", gMTU);

  const char* begin = "CRASH_BEGIN\n";
  const char* end   = "CRASH_END\n";

  if (useIndicate) {
    if (!_sendChunkReliable(gCrashChar, true, begin, strlen(begin))) return;
    sendDumpChunksReliable(gCrashChar, s, 3);
    (void)_sendChunkReliable(gCrashChar, true, end, strlen(end));
  } else {
    _sendChunk(gCrashChar, /*canNotify=*/true, /*canIndicate=*/false, begin, strlen(begin));
    // (call your MTU-aware chunk sender here using notify)
    // ...
    _sendChunk(gCrashChar, /*canNotify=*/true, /*canIndicate=*/false, end, strlen(end));
  }
}



/* ======== Snapshot formatting (128 x 6 raw) ======== */
static void appendHeader(String& out) {
  out.reserve(9000);
  out += "WINDOW_SAMPLES="; out += String(WINDOW_SAMPLES);
  out += ", PRE="; out += String(PRE_SAMPLES);
  out += ", POST="; out += String(POST_SAMPLES);
  out += "\n";
  out += "THRESH_ACCEL_G="; out += String(accelTriggerG, 2);
  out += ", THRESH_GYRO_DPS="; out += String(gyroTriggerDps, 0);
  out += ", HARD_ACCEL_G="; out += String(accelHardTriggerG, 2);
  out += "\n";
  out += "DEBOUNCE: ACC_N="; out += String(accelConsecNeeded);
  out += ", GYR_N="; out += String(gyroConsecNeeded);
  out += ", HARD_N="; out += String(hardConsecNeeded);
  out += ", GATE="; out += (requireGyroGate ? "1" : "0");
  out += "\n";
  out += "Index., ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw,\n";
}

static void appendSampleLine(String& out, int index, const ImuSampleRaw& s) {
  out += String(index);
  out += "., ";
  out += String((int)s.ax); out += ", ";
  out += String((int)s.ay); out += ", ";
  out += String((int)s.az); out += ", ";
  out += String((int)s.gx); out += ", ";
  out += String((int)s.gy); out += ", ";
  out += String((int)s.gz); out += "," ;
  out += "\n";
}

/* ======== Serial command helper ========
   Commands (newline-terminated):
   - AT=10.5   (soft accel trigger in g)
   - GT=900    (gyro trigger in dps)
   - HT=14.0   (hard accel trigger in g, bypasses gyro gate)
   - AN=4      (accel consecutive samples)
   - GN=3      (gyro consecutive samples)
   - HN=2      (hard accel consecutive samples)
   - GATE=1/0  (require gyro for soft trigger)
   - SHOW
*/
static void handleSerialCommands() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line.trim();
      if (line.length() > 0) {
        if (line.startsWith("AT=")) {
          float v = line.substring(3).toFloat();
          if (v > 0.5f && v <= 16.0f) {
            accelTriggerG = v;
            Serial.printf("[CFG] accelTriggerG = %.2f g\n", accelTriggerG);
          } else Serial.println("[CFG] AT out of range (0.5..16.0)");

        } else if (line.startsWith("GT=")) {
          float v = line.substring(3).toFloat();
          if (v >= 10.0f && v <= 2000.0f) {
            gyroTriggerDps = v;
            Serial.printf("[CFG] gyroTriggerDps = %.0f dps\n", gyroTriggerDps);
          } else Serial.println("[CFG] GT out of range (10..2000)");

        } else if (line.startsWith("HT=")) {
          float v = line.substring(3).toFloat();
          if (v > 0.5f && v <= 16.0f) {
            accelHardTriggerG = v;
            Serial.printf("[CFG] accelHardTriggerG = %.2f g\n", accelHardTriggerG);
          } else Serial.println("[CFG] HT out of range (0.5..16.0)");

        } else if (line.startsWith("AN=")) {
          int v = line.substring(3).toInt();
          if (v >= 1 && v <= 40) {
            accelConsecNeeded = v;
            Serial.printf("[CFG] accelConsecNeeded = %d\n", accelConsecNeeded);
          } else Serial.println("[CFG] AN out of range (1..40)");

        } else if (line.startsWith("GN=")) {
          int v = line.substring(3).toInt();
          if (v >= 1 && v <= 40) {
            gyroConsecNeeded = v;
            Serial.printf("[CFG] gyroConsecNeeded = %d\n", gyroConsecNeeded);
          } else Serial.println("[CFG] GN out of range (1..40)");

        } else if (line.startsWith("HN=")) {
          int v = line.substring(3).toInt();
          if (v >= 1 && v <= 40) {
            hardConsecNeeded = v;
            Serial.printf("[CFG] hardConsecNeeded = %d\n", hardConsecNeeded);
          } else Serial.println("[CFG] HN out of range (1..40)");

        } else if (line.startsWith("GATE=")) {
          int v = line.substring(5).toInt();
          requireGyroGate = (v != 0);
          Serial.printf("[CFG] requireGyroGate = %d\n", requireGyroGate ? 1 : 0);

        } else if (line == "SHOW") {
          Serial.printf("[CFG] AT=%.2fg GT=%.0fdps HT=%.2fg | AN=%d GN=%d HN=%d | GATE=%d\n",
                        accelTriggerG, gyroTriggerDps, accelHardTriggerG,
                        accelConsecNeeded, gyroConsecNeeded, hardConsecNeeded,
                        requireGyroGate ? 1 : 0);
        } else {
          Serial.println("[CFG] Unknown. Use AT=, GT=, HT=, AN=, GN=, HN=, GATE=, SHOW");
        }
      }
      line = "";
    } else {
      line += c;
      if (line.length() > 80) line = line.substring(0, 80);
    }
  }
}

/* ======== IMU WoM interrupt handler (for deep sleep wake) ======== */
volatile bool gImuWakeFlag = false;
void IRAM_ATTR imu_irq_handler() { gImuWakeFlag = true; }


/* ======== Trigger evaluation (debounced) ======== */
static bool shouldTriggerCapture(bool accelHit, bool gyroHit, bool hardHit) {
  // Update counters
  accelOverCount = accelHit ? (accelOverCount + 1) : 0;
  gyroOverCount  = gyroHit  ? (gyroOverCount  + 1) : 0;
  hardOverCount  = hardHit  ? (hardOverCount  + 1) : 0;

  // Hard trigger bypasses gyro gating
  if (hardOverCount >= hardConsecNeeded) return true;

  // Soft trigger: accel must be sustained; optionally require sustained gyro too
  if (accelOverCount >= accelConsecNeeded) {
    if (!requireGyroGate) return true;
    if (gyroOverCount >= gyroConsecNeeded) return true;
  }

  return false;
}

/* ======== Arduino setup ======== */
void setup() {
  Serial.begin(115200);
  delay(1500);

  pinMode(IMU_INT_PIN,  INPUT);

  Serial.println("Booting HelmetCrashDev (ML window collector) ...");
  Serial.println("Serial commands: AT=10.5 GT=900 HT=14.0 AN=4 GN=3 HN=2 GATE=1 SHOW");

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

  IMU.startAccel(ACCEL_ODR_HZ, ACCEL_FSR_G);
  IMU.startGyro(GYRO_ODR_HZ, GYRO_FSR_DPS);
  delay(100);

  Serial.printf("Accel ODR=%u Hz FSR=±%u g\n", ACCEL_ODR_HZ, ACCEL_FSR_G);
  Serial.printf("Gyro  ODR=%u Hz FSR=±%u dps\n", GYRO_ODR_HZ, GYRO_FSR_DPS);
  Serial.printf("Armed. Soft: |a|>=%.2fg (N=%d) %s |gyro|>=%.0fdps (N=%d). Hard: |a|>=%.2fg (N=%d)\n",
                accelTriggerG, accelConsecNeeded,
                requireGyroGate ? "AND" : "OR",
                gyroTriggerDps, gyroConsecNeeded,
                accelHardTriggerG, hardConsecNeeded);

}

/* ======== Main loop ======== */
void loop() {
  uint32_t now = millis();

  handleSerialCommands();


  /* --- IMU sampling --- */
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



  /* --- BLE "current acceleration" update (keep short) --- */
  static uint32_t lastStateMs = 0;
  if (now - lastStateMs >= 200) { // 5 Hz updates
    lastStateMs = now;
    String s;
    s.reserve(96);
    s += "A=";  s += String(resultantG, 3); s += "g, ";
    s += "ax="; s += String(ax_g, 3); s += ", ";
    s += "ay="; s += String(ay_g, 3); s += ", ";
    s += "az="; s += String(az_g, 3);
    sendAccelState(s);
  }

  /* --- Debounced trigger logic --- */
  bool accelHit = (resultantG >= accelTriggerG);
  bool gyroHit  = (gyroMagDps >= gyroTriggerDps);
  bool hardHit  = (resultantG >= accelHardTriggerG);

  bool cooldownOk = (now - gLastTriggerMs) >= TRIGGER_COOLDOWN_MS;

  bool triggeredNow = false;
  if (!captureInProgress && preFull && cooldownOk) {
    if (shouldTriggerCapture(accelHit, gyroHit, hardHit)) {
      triggeredNow = true;
      gLastTriggerMs = now;

      captureInProgress = true;

      // We already include the trigger sample immediately; remaining post are AFTER this sample.
      postRemaining = POST_SAMPLES - 1;

      captureDump = "";
      Serial.println();
      Serial.printf("*** CAPTURE TRIGGERED: |a|=%.2fg (AT=%.2f) |gyro|=%.0f (GT=%.0f) HARD(|a|>=%.2f) ***\n",
                    resultantG, accelTriggerG, gyroMagDps, gyroTriggerDps, accelHardTriggerG);

      appendHeader(captureDump);

      // Dump PRE samples oldest->newest (these are the 64 samples BEFORE current sample)
      int idx = preIndex; // oldest
      for (int i = 0; i < PRE_SAMPLES; ++i) {
        appendSampleLine(captureDump, i, preRing[idx]);
        idx = (idx + 1) % PRE_SAMPLES;
      }

      // Append current sample as the first POST row (index 64)
      appendSampleLine(captureDump, PRE_SAMPLES, raw);
    }
  }

  /* --- If capturing (and not just appended trigger sample), append POST samples --- */
  if (captureInProgress && !triggeredNow) {
    if (postRemaining > 0) {
      int writtenPost = (POST_SAMPLES - 1) - postRemaining; // 0..(POST_SAMPLES-2)
      int index = PRE_SAMPLES + 1 + writtenPost;            // 65..127
      appendSampleLine(captureDump, index, raw);
      postRemaining--;
    }

    if (postRemaining == 0) {
      captureInProgress = false;

      Serial.println("Capture complete; sending window dump over BLE.");
      Serial.print(captureDump);

      sendDump(captureDump);
      captureDump = "";

      // Reset counters so we don't instantly retrigger on decay tails
      accelOverCount = gyroOverCount = hardOverCount = 0;

      Serial.println("Re-armed.\n");
    }
  }

  /* --- Update pre-ring at END so it represents samples BEFORE the current sample next loop --- */
  preRing[preIndex] = raw;
  preIndex = (preIndex + 1) % PRE_SAMPLES;
  if (!preFull && preIndex == 0) preFull = true;



  delay(7); // ~100 Hz loop
}
