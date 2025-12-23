#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>

// ---- pick the class that matches your chip ----
// #include <MPU9250_WE.h>      // <- use this if you have a real MPU9250
// MPU9250_WE imu(0x68);

#include <MPU6500_WE.h>         // <- use this for your MPU6500-labeled board
MPU6500_WE imu(0x68);

/* ======== BLE UUIDs (custom) ======== */
#define SVC_UUID     "12345678-1234-1234-1234-1234567890ab"
#define STATE_TX_UUID "12345678-1234-1234-1234-1234567890ad"  // Notify: periodic state
#define CRASH_TX_UUID "12345678-1234-1234-1234-1234567890ae"  // Notify: crash snapshot

/* ======== Globals ======== */
static NimBLEServer*          gServer;
static NimBLECharacteristic*  gStateChar;  // STATE notify characteristic
static NimBLECharacteristic*  gCrashChar;  // CRASH notify characteristic
static bool                   gConnected      = false;
static uint16_t               gMTU = 23;
static bool gStateSubscribed =false;
static bool gCrashSubscribed =false;
static bool gStateNotify=false, gStateIndicate=false;
static bool gCrashNotify=false, gCrashIndicate=false;

constexpr int SDA_PIN = 2;
constexpr int SCL_PIN = 1;
int count = 0;

// ---- crash trigger (axis threshold in g) ----
float IMPACT_AXIS_G = 2.0f;

constexpr int FIFO_BYTES_TOTAL   = 512;
constexpr int BYTES_PER_DATASET  = 12;             // accel(6B) + gyro(6B)
constexpr int FIFO_DATASETS_MAX  = FIFO_BYTES_TOTAL / BYTES_PER_DATASET; // 42

// ---- Sample rate divider (with DLPF enabled 0..6, ODR = 1kHz) ----
constexpr uint8_t SR_DIV = 4;       // sample rate ≈ 1000 / (1+4) = 200 Hz

float fs = 1000.0f / float(1 + SR_DIV);
uint32_t post_wait_ms = uint32_t((FIFO_DATASETS_MAX / 2) * 1000.0f / fs);

// ---- simple state ----
volatile bool crashTriggered = false;
// ---- Update callbacks ----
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
    gStateNotify=gStateIndicate=gCrashNotify=gCrashIndicate=false;
    NimBLEDevice::startAdvertising();
  }
};

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo& info, uint16_t sub) override {
    bool notif = sub & 0x0001;
    bool indic = sub & 0x0002;
    if (c == gStateChar) {
      gStateNotify = notif; gStateIndicate = indic;
      Serial.printf("STATE CCCD: notify=%d indicate=%d\n", notif, indic);
    } else if (c == gCrashChar) {
      gCrashNotify = notif; gCrashIndicate = indic;
      Serial.printf("CRASH CCCD: notify=%d indicate=%d\n", notif, indic);
    }
  }
}gTxCallbacks;

/* ======== BLE setup ======== */
static void setupBLE() {
  NimBLEDevice::init("HelmetCrashDev");  // device name shown in scanner
  NimBLEDevice::setDeviceName("HelmetCrashDev");
  NimBLEDevice::setMTU(185);             // optional: better throughput

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(new ServerCallbacks());

  NimBLEService* svc = gServer->createService(SVC_UUID);

  // STATE TX: phone subscribes; we notify periodic state
  gStateChar = svc->createCharacteristic(
      STATE_TX_UUID,
      NIMBLE_PROPERTY::READ |        // optional read of last value
      NIMBLE_PROPERTY::NOTIFY
  );
  gStateChar->setCallbacks(&gTxCallbacks);
  gStateChar->setValue("state_ready");

  // CRASH TX: phone subscribes; we notify crash snapshots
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
  adv->enableScanResponse(true);              // put name/UUIDs in scan response
  adv->addServiceUUID(SVC_UUID);
  adv->setName("HelmetCrashDev");
  adv->start();

  Serial.println("BLE advertising started (enable notifications on STATE/CRASH to receive data)");
}

// ---- helpers ----
static inline void _sendChunk(NimBLECharacteristic* ch, bool canNotify, bool canIndicate,
                              const char* buf, size_t len) {
  if (!gConnected || !ch) return;
  ch->setValue((const uint8_t*)buf, len);
  if (canNotify) ch->notify();
  else if (canIndicate) ch->indicate();
  delay(3); // pacing
}

// ---- new line-based chunker ----
static void sendInChunks(NimBLECharacteristic* ch, bool canNotify, bool canIndicate,
                         const String& s, int maxLinesPerChunk = 3) {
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

  // send any leftover lines
  if (chunk.length() > 0) {
    _sendChunk(ch, canNotify, canIndicate, chunk.c_str(), chunk.length());
  }
}

// ---- wrappers ----
static inline void sendState(const String& s) {
  if (!(gStateNotify || gStateIndicate) || !gStateChar) return;
  sendInChunks(gStateChar, gStateNotify, gStateIndicate, s, 3);
}

static inline void sendCrash(const String& s) {
  if (!(gCrashNotify || gCrashIndicate) || !gCrashChar) {
    Serial.println("[BLE] CRASH not sent: not subscribed");
    return;
  }

  const char *begin="CRASH_BEGIN\n", *end="CRASH_END\n";
  _sendChunk(gCrashChar, gCrashNotify, gCrashIndicate, begin, strlen(begin));
  sendInChunks(gCrashChar, gCrashNotify, gCrashIndicate, s, 3);
  _sendChunk(gCrashChar, gCrashNotify, gCrashIndicate, end, strlen(end));
}


/* ================= IMU / FIFO helpers (unchanged logic) ================= */
// Dump everything currently in FIFO to Serial (accel in g, gyro in deg/s)
String dumpFifoToSerial() {
  delay(post_wait_ms);
  //dumps fifo worth of data
  int bytes = imu.getFifoCount();
  int sets  = imu.getNumberOfFifoDataSets();
  while (sets < FIFO_DATASETS_MAX){ 
    delay(5);
    bytes = imu.getFifoCount();
    sets  = imu.getNumberOfFifoDataSets();
    } // max it out if not full
  imu.stopFifo();
  imu.findFifoBegin();

  String output;
  output += "\n=== FIFO SNAPSHOT ===\nBytes: ";
  output += String(bytes);
  output += " | Data sets: ";
  output += String(sets);
  output += "\nIndex, Resultant[g], ax[g], ay[g], az[g], gx[dps], gy[dps], gz[dps] \n";

  for (int i = 0; i < sets; ++i) {
    xyzFloat a_g   = imu.getGValuesFromFifo();     // accel in g
    xyzFloat w_dps = imu.getGyrValuesFromFifo();   // gyro in deg/s
    output += String(i) + ", " +
              String(imu.getResultantG(a_g), 3) + ", " +
              String(a_g.x, 3) + ", " + String(a_g.y, 3) + ", " + String(a_g.z, 3) + ", " +
              String(w_dps.x, 1) + ", " + String(w_dps.y, 1) + ", " + String(w_dps.z, 1) + "\n";
  }

  imu.startFifo(MPU6500_FIFO_ACC_GYR);

  output += "=== END SNAPSHOT ===\n";
  Serial.print(output);
  return output;
}

/* ================= Arduino sketch entry ================= */
void setup() {
  Serial.begin(115200);  // USB CDC
  delay(2000);           // give host time to enumerate
  Serial.println("Booting...");
  Serial.println("Starting NimBLE server...");
  setupBLE();
  delay(100);

  // I2C at 400 kHz (safe & fast)
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  Serial.println("Init IMU...");
  if (!imu.init()) {
    Serial.println("IMU did not respond. Check wiring/address.");
    while (1) delay(1000);
  }
  Serial.println("IMU connected. Keep still for quick auto-offset...");
  delay(1000);
  imu.autoOffsets();

  // Reasonable ranges/filters (adjust as you like)
  imu.enableGyrDLPF();
  imu.setGyrDLPF(MPU6500_DLPF_6);
  imu.enableAccDLPF(true);
  imu.setAccDLPF(MPU6500_DLPF_6);
  imu.setGyrRange(MPU6500_GYRO_RANGE_1000);
  imu.setAccRange(MPU6500_ACC_RANGE_16G);

  // FIFO: continuous accel+gyro, ~200 Hz
  imu.setFifoMode(MPU6500_CONTINUOUS);
  imu.enableFifo(true);
  delay(50);
  imu.startFifo(MPU6500_FIFO_ACC_GYR);
  imu.setSampleRateDivider(SR_DIV);

  Serial.print("Armed. FIFO sets max = ");
  Serial.print(FIFO_DATASETS_MAX);
  Serial.print(", Fs ≈ ");
  Serial.print(fs, 1);
  Serial.print(" Hz, post-wait ≈ ");
  Serial.print(post_wait_ms);
  Serial.println(" ms\n");

  Serial.println("Armed. Throw the enclosure; when an axis >= " + String(IMPACT_AXIS_G) + " g, FIFO will be dumped.\n");
}

void loop() {
  // Read current sample to detect impact quickly
  xyzFloat gValue = imu.getGValues();
  float resultantG = imu.getResultantG(gValue);

  // periodic state every 500 loops
  if (count >= 500) {
    String sensorData = "Resultant G: " + String(resultantG) + " g \n"
                        "x: " + String(gValue.x) + " g, y: " + String(gValue.y) + " g, z: " + String(gValue.z) + " g";
    Serial.println(sensorData);
    sendState(sensorData);      // <— goes to STATE_TX characteristic
    count = 0;
  }

  // impact trigger
  if (!crashTriggered && resultantG >= IMPACT_AXIS_G) {
    crashTriggered = true;
    Serial.println("\n*** CRASH TRIGGERED (" + String(resultantG) + " >= " + String(IMPACT_AXIS_G) + ") ***");

    // wait to collect post-event samples so trigger is ~mid-dump


    // Freeze FIFO and dump

    String snapshot = dumpFifoToSerial();
    sendCrash(snapshot);        // <— goes to CRASH_TX characteristic

    // Re-arm

    crashTriggered = false;

    Serial.println("Re-armed. Throw again when ready.\n");
  }

  delay(2);
  count++;
}
  