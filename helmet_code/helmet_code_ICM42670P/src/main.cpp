#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <math.h>

#include <ICM42670P.h>   // TDK/Invensense ICM-42670P official library

/* ======== IMU instance (I2C, AD0 low → LSB=0 → addr 0x68) ======== */
ICM42670P IMU(Wire, 0);  // we’ll use 200 Hz, ±16g, ±2000 dps

/* ======== BLE UUIDs (custom, unchanged) ======== */
#define SVC_UUID      "12345678-1234-1234-1234-1234567890ab"
#define STATE_TX_UUID "12345678-1234-1234-1234-1234567890ad"  // Notify: periodic state
#define CRASH_TX_UUID "12345678-1234-1234-1234-1234567890ae"  // Notify: crash snapshot

/* ======== Globals ======== */
static NimBLEServer*          gServer;
static NimBLECharacteristic*  gStateChar;   // STATE notify characteristic
static NimBLECharacteristic*  gCrashChar;   // CRASH notify characteristic
static bool                   gConnected      = false;
static uint16_t               gMTU           = 23;
static bool gStateNotify      = false, gStateIndicate = false;
static bool gCrashNotify      = false, gCrashIndicate = false;

/* I2C pins (match your board) */
constexpr int SDA_PIN = 2;
constexpr int SCL_PIN = 1;

/* Crash detection parameters */
float IMPACT_AXIS_G = 2.0f;   // Same as before: trigger around 2g resultant

/* Sample rate settings (similar to your old ~200 Hz) */
constexpr uint16_t ACCEL_ODR_HZ = 200;
constexpr uint16_t ACCEL_FSR_G  = 16;      // ±16g
constexpr uint16_t GYRO_ODR_HZ  = 200;
constexpr uint16_t GYRO_FSR_DPS = 2000;    // ±2000 dps

/* Convert raw → g / dps, assuming standard InvenSense scaling.
 * If datasheet says slightly different scale, update these constants.
 */
const float ACCEL_SCALE_G_PER_LSB = (float)ACCEL_FSR_G  / 32768.0f;   // ≈ 1/2048 g/LSB
const float GYRO_SCALE_DPS_PER_LSB = (float)GYRO_FSR_DPS / 32768.0f;  // ≈ 1/16.4 dps/LSB

/* Software "FIFO snapshot" settings */
constexpr int SNAP_WINDOW = 42;   // mimic your old FIFO_DATASETS_MAX

struct ImuSample {
  float ax_g, ay_g, az_g;
  float gx_dps, gy_dps, gz_dps;
  float resultantG;
};

ImuSample ringBuf[SNAP_WINDOW];
int       ringIndex = 0;       // next write index
bool      ringFull  = false;

bool      crashInProgress     = false;
int       postSamplesRemaining = 0;
constexpr int POST_SAMPLES    = SNAP_WINDOW;  // pre + post ~84 samples total
String    crashSnapshot;

int       stateCounter = 0;    // for periodic "state" send

/* ======== BLE Callbacks (unchanged) ======== */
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
  void onSubscribe(NimBLECharacteristic* c,
                   NimBLEConnInfo& info,
                   uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) {
      gStateNotify = notif;
      gStateIndicate = indic;
      Serial.printf("STATE CCCD: notify=%d indicate=%d\n", notif, indic);
    } else if (c == gCrashChar) {
      gCrashNotify = notif;
      gCrashIndicate = indic;
      Serial.printf("CRASH CCCD: notify=%d indicate=%d\n", notif, indic);
    }
  }
} gTxCallbacks;

/* ======== BLE setup (unchanged layout) ======== */
static void setupBLE() {
  NimBLEDevice::init("HelmetCrashDev");    // device name
  NimBLEDevice::setDeviceName("HelmetCrashDev");
  NimBLEDevice::setMTU(185);               // optional: better throughput

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(new ServerCallbacks());

  NimBLEService* svc = gServer->createService(SVC_UUID);

  // STATE TX
  gStateChar = svc->createCharacteristic(
    STATE_TX_UUID,
    NIMBLE_PROPERTY::READ |        // optional read of last value
    NIMBLE_PROPERTY::NOTIFY
  );
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("state_ready");

  // CRASH TX
  gCrashChar = svc->createCharacteristic(
    CRASH_TX_UUID,
    NIMBLE_PROPERTY::READ |        // optional read of last value
    NIMBLE_PROPERTY::NOTIFY
  );
  gCrashChar->setCallbacks(&gTxCallbacks);
  gCrashChar->setValue("crash_ready");

  svc->start();

  // Advertise our service
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->addServiceUUID(SVC_UUID);
  adv->setName("HelmetCrashDev");
  adv->start();

  Serial.println("BLE advertising started (subscribe to STATE/CRASH to receive data)");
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
  delay(3);  // small pacing
}

static void sendInChunks(NimBLECharacteristic* ch,
                         bool canNotify,
                         bool canIndicate,
                         const String& s,
                         int maxLinesPerChunk = 3) {
  if (!gConnected || !ch) return;

  int lineCount = 0;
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

/* ======== Software “FIFO snapshot” helpers ======== */

// append a single sample line to a String buffer
static void appendSampleLine(String& out, int index, const ImuSample& s) {
  out += String(index);
  out += ", ";
  out += String(s.resultantG, 3); out += ", ";
  out += String(s.ax_g, 3); out += ", ";
  out += String(s.ay_g, 3); out += ", ";
  out += String(s.az_g, 3); out += ", ";
  out += String(s.gx_dps, 1); out += ", ";
  out += String(s.gy_dps, 1); out += ", ";
  out += String(s.gz_dps, 1); out += "\n";
}

// build a header describing snapshot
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

/* ======== Arduino sketch entry ======== */
void setup() {
  Serial.begin(115200);
  delay(2000);
  Serial.println("Booting HelmetCrashDev with ICM42670P...");

  // BLE
  Serial.println("Starting NimBLE server...");
  setupBLE();

  // I2C
  Wire.begin(SDA_PIN, SCL_PIN);
  // IMU library sets its own clock (default 400 kHz). You can still force it:
  Wire.setClock(400000);

  // IMU init
  Serial.println("Init ICM42670P...");
  int rc = IMU.begin();
  if (rc != 0) {
    Serial.print("IMU begin failed, code = ");
    Serial.println(rc);
    Serial.println("Check wiring/address. Halting.");
    while (1) delay(1000);
  }
  Serial.println("ICM42670P connected.");

  // Start accel + gyro
  IMU.startAccel(ACCEL_ODR_HZ, ACCEL_FSR_G);
  IMU.startGyro(GYRO_ODR_HZ, GYRO_FSR_DPS);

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

  Serial.println("Armed. When resultant |a| >= ");
  Serial.print(IMPACT_AXIS_G);
  Serial.println(" g, a snapshot will be captured and sent.");
}

/* ======== Main loop ======== */
void loop() {
  // 1) Read one sample from IMU registers
  inv_imu_sensor_event_t evt;
  IMU.getDataFromRegisters(evt);

  // Make sure accel & gyro are valid before using them
  if (!IMU.isAccelDataValid(&evt) || !IMU.isGyroDataValid(&evt)) {
    delay(2);
    return;
  }

  // 2) Convert raw → g/dps
  float ax_g = (float)evt.accel[0] * ACCEL_SCALE_G_PER_LSB;
  float ay_g = (float)evt.accel[1] * ACCEL_SCALE_G_PER_LSB;
  float az_g = (float)evt.accel[2] * ACCEL_SCALE_G_PER_LSB;

  float gx_dps = (float)evt.gyro[0] * GYRO_SCALE_DPS_PER_LSB;
  float gy_dps = (float)evt.gyro[1] * GYRO_SCALE_DPS_PER_LSB;
  float gz_dps = (float)evt.gyro[2] * GYRO_SCALE_DPS_PER_LSB;

  float resultantG = sqrtf(ax_g * ax_g + ay_g * ay_g + az_g * az_g);

  // 3) Store into ring buffer for possible snapshot
  ImuSample sample;
  sample.ax_g = ax_g;
  sample.ay_g = ay_g;
  sample.az_g = az_g;
  sample.gx_dps = gx_dps;
  sample.gy_dps = gy_dps;
  sample.gz_dps = gz_dps;
  sample.resultantG = resultantG;

  ringBuf[ringIndex] = sample;
  ringIndex = (ringIndex + 1) % SNAP_WINDOW;
  if (!ringFull && ringIndex == 0) {
    ringFull = true;
  }

  // 4) Periodic "state" update every ~500 iterations (like before)
  if (stateCounter >= 500) {
    String sensorData;
    sensorData  = "Resultant G: ";
    sensorData += String(resultantG, 3);
    sensorData += " g \n";
    sensorData += "x: "; sensorData += String(ax_g, 3);
    sensorData += " g, y: "; sensorData += String(ay_g, 3);
    sensorData += " g, z: "; sensorData += String(az_g, 3);
    sensorData += " g";

    Serial.println(sensorData);
    sendState(sensorData);
    stateCounter = 0;
  }

  // 5) Crash detection + snapshot building
  if (!crashInProgress && ringFull && resultantG >= IMPACT_AXIS_G) {
    crashInProgress      = true;
    postSamplesRemaining = POST_SAMPLES;
    crashSnapshot        = "";

    Serial.println();
    Serial.print("*** CRASH TRIGGERED (");
    Serial.print(resultantG, 3);
    Serial.print(" >= ");
    Serial.print(IMPACT_AXIS_G, 3);
    Serial.println(" g) ***");

    // Build pre-window snapshot from ring buffer
    appendSnapshotHeader(crashSnapshot, SNAP_WINDOW, POST_SAMPLES);

    int idx = ringIndex;  // ringIndex is next-write; this is the oldest sample
    for (int i = 0; i < SNAP_WINDOW; ++i) {
      appendSampleLine(crashSnapshot, i, ringBuf[idx]);
      idx = (idx + 1) % SNAP_WINDOW;
    }

    Serial.println("Pre-window snapshot captured; collecting post-event samples...");
  }

  // If crash in progress, collect post-event samples
  if (crashInProgress && postSamplesRemaining > 0) {
    int postIndex = SNAP_WINDOW + (POST_SAMPLES - postSamplesRemaining);
    appendSampleLine(crashSnapshot, postIndex, sample);
    postSamplesRemaining--;

    if (postSamplesRemaining == 0) {
      crashInProgress = false;
      Serial.println("Post-event capture complete; sending crash snapshot over BLE.");

      Serial.print(crashSnapshot);   // also stream to Serial
      sendCrash(crashSnapshot);      // send over CRASH characteristic

      Serial.println("Re-armed. Throw again when ready.\n");
      crashSnapshot = "";
    }
  }

  // 6) loop pacing: ~ few ms → effective loop ~200–300 Hz
  delay(2);
  stateCounter++;
}
