#include <Arduino.h>
#include <NimBLEDevice.h>

/* ======== UUIDs ======== */
#define SVC_UUID     "12345678-1234-1234-1234-1234567890ab"
#define RX_UUID      "12345678-1234-1234-1234-123456789001" // phone->esp (WRITE)
#define TX_UUID      "12345678-1234-1234-1234-123456789002" // esp->phone (INDICATE)

/* ======== Globals ======== */
static NimBLEServer* gServer = nullptr;
static NimBLECharacteristic* gRxChar = nullptr;
static NimBLECharacteristic* gTxChar = nullptr;

static bool     gConnected = false;
static uint16_t gMTU = 23;

static bool gTxIndicateEnabled = false;

/* Indication measurement state */
enum class TxStage : uint8_t { IDLE=0, PONG_INFLIGHT, ACK_INFLIGHT };
static volatile TxStage   gStage = TxStage::IDLE;
static volatile uint32_t  gIndicateStartUs = 0;
static volatile uint32_t  gLastSeq = 0;
static volatile int       gLastStatus = 0;

/* Simple serial config */
static uint16_t gConnMinItvl = 12; // units of 1.25ms (12 => 15ms) :contentReference[oaicite:2]{index=2}
static uint16_t gConnMaxItvl = 24; // (24 => 30ms)
static uint16_t gConnLatency = 0;
static uint16_t gConnTimeout = 200; // units of 10ms => 2s

static uint32_t parseSeq(const std::string& s) {
  // Accept formats: "ping 12" or "ping,12" or "12"
  uint32_t seq = 0;
  bool foundDigit = false;
  for (size_t i = 0; i < s.size(); i++) {
    char c = s[i];
    if (c >= '0' && c <= '9') {
      foundDigit = true;
      seq = seq * 10 + (uint32_t)(c - '0');
    } else if (foundDigit) {
      break;
    }
  }
  return foundDigit ? seq : (gLastSeq + 1);
}

static void sendIndication(const String& msg) {
  if (!gConnected || !gTxChar || !gTxIndicateEnabled) return;

  gTxChar->setValue((uint8_t*)msg.c_str(), msg.length());
  gIndicateStartUs = micros();
  bool ok = gTxChar->indicate(); // Indications require client confirmation :contentReference[oaicite:3]{index=3}
  if (!ok) {
    Serial.println("[BLE] indicate() returned false (not subscribed or busy?)");
  }
}

/* ======== Callbacks ======== */
class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* s, NimBLEConnInfo& info) override {
    gConnected = true;
    gMTU = info.getMTU();

    // Request reasonably low latency connection parameters (client may accept/reject).
    s->updateConnParams(info.getConnHandle(), gConnMinItvl, gConnMaxItvl, gConnLatency, gConnTimeout);

    Serial.printf("[BLE] Connected. MTU=%u, requested itvl=[%u..%u] (x1.25ms), lat=%u, timeout=%u (x10ms)\n",
                  gMTU, gConnMinItvl, gConnMaxItvl, gConnLatency, gConnTimeout);
  }

  void onMTUChange(uint16_t mtu, NimBLEConnInfo&) override {
    gMTU = mtu;
    Serial.printf("[BLE] MTU updated: %u\n", gMTU);
  }

  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    gConnected = false;
    gTxIndicateEnabled = false;
    gStage = TxStage::IDLE;
    NimBLEDevice::startAdvertising();
    Serial.println("[BLE] Disconnected; advertising restarted.");
  }
};

class TxCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo&, uint16_t sub) override {
    if (c == gTxChar) {
      bool indic = sub & 0x0002;
      gTxIndicateEnabled = indic;
      Serial.printf("[BLE] TX CCCD: indicate=%d (sub=0x%04x)\n", indic ? 1 : 0, sub);
    }
  }

  // Some NimBLE-Arduino paths call this signature:
  void onStatus(NimBLECharacteristic* c, NimBLEConnInfo&, int code) { handle(c, code); }
  // Some call this signature:
  void onStatus(NimBLECharacteristic* c, int code) override { handle(c, code); }

  void handle(NimBLECharacteristic* c, int code) {
    if (c != gTxChar) return;
    gLastStatus = code;

    uint32_t dt = (uint32_t)(micros() - gIndicateStartUs);

    // GitHub discussions suggest waiting for onStatus before sending the next chunk/indication. :contentReference[oaicite:4]{index=4}
    if (gStage == TxStage::PONG_INFLIGHT) {
      Serial.printf("[PING] PONG confirmed. seq=%lu status=%d rtt_us=%lu\n",
                    (unsigned long)gLastSeq, code, (unsigned long)dt);

      // Now send ACK containing the measured RTT.
      String ack;
      ack.reserve(80);
      ack  = "ACK seq="; ack += String((unsigned long)gLastSeq);
      ack += " rtt_us="; ack += String((unsigned long)dt);
      ack += " mtu=";    ack += String(gMTU);
      ack += " status="; ack += String(code);
      gStage = TxStage::ACK_INFLIGHT;
      sendIndication(ack);
      return;
    }

    if (gStage == TxStage::ACK_INFLIGHT) {
      Serial.printf("[PING] ACK confirmed. seq=%lu status=%d\n",
                    (unsigned long)gLastSeq, code);
      gStage = TxStage::IDLE;
      return;
    }
  }
};

class RxCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* c, NimBLEConnInfo&) override {
    if (c != gRxChar) return;
    std::string v = c->getValue();

    uint32_t nowUs = micros();
    uint32_t seq = parseSeq(v);

    Serial.printf("[PING] RX write: '%s' seq=%lu rx_us=%lu\n",
                  v.c_str(), (unsigned long)seq, (unsigned long)nowUs);

    if (!gConnected || !gTxIndicateEnabled) {
      Serial.println("[PING] TX indications not enabled; open TX char in nRF Connect and enable Indicate.");
      return;
    }

    if (gStage != TxStage::IDLE) {
      Serial.println("[PING] Busy (previous indication in flight). Try again.");
      return;
    }

    gLastSeq = seq;

    String pong;
    pong.reserve(120);
    pong  = "PONG seq="; pong += String((unsigned long)seq);
    pong += " rx_us=";   pong += String((unsigned long)nowUs);
    pong += " mtu=";     pong += String(gMTU);
    pong += " note=ACK_will_report_rtt_us";

    gStage = TxStage::PONG_INFLIGHT;
    sendIndication(pong);
  }
};

static ServerCallbacks gServerCbs;
static TxCallbacks     gTxCbs;
static RxCallbacks     gRxCbs;

/* ======== BLE setup ======== */
static void setupBLE() {
  NimBLEDevice::init("BLE_Ping_ESP32");
  NimBLEDevice::setDeviceName("BLE_Ping_ESP32");

  // Request larger MTU; negotiated MTU depends on client.
  NimBLEDevice::setMTU(185);

  gServer = NimBLEDevice::createServer();
  gServer->setCallbacks(&gServerCbs);

  NimBLEService* svc = gServer->createService(SVC_UUID);

  gRxChar = svc->createCharacteristic(
    RX_UUID,
    NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR
  );
  gRxChar->setCallbacks(&gRxCbs);
  gRxChar->setValue("rx_ready");

  gTxChar = svc->createCharacteristic(
    TX_UUID,
    NIMBLE_PROPERTY::INDICATE
  );
  gTxChar->setCallbacks(&gTxCbs);
  gTxChar->setValue("tx_ready");

  svc->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->addServiceUUID(SVC_UUID);
  adv->setName("BLE_Ping_ESP32");
  adv->start();

  Serial.println("[BLE] Advertising started. Use nRF Connect: enable Indicate on TX, then Write 'ping 1' to RX.");
}

/* ======== Serial commands ========
   ITVL=12,24    (min,max connection interval units; 1 unit = 1.25ms) :contentReference[oaicite:5]{index=5}
   LAT=0
   TO=200        (supervision timeout units; 1 unit = 10ms)
   APPLY         (applies to current connection, if any)
   SHOW
*/
static void handleSerial() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line.trim();
      if (line.length() == 0) { line = ""; continue; }

      if (line.startsWith("ITVL=")) {
        int comma = line.indexOf(',');
        if (comma > 5) {
          uint16_t a = (uint16_t)line.substring(5, comma).toInt();
          uint16_t b = (uint16_t)line.substring(comma + 1).toInt();
          gConnMinItvl = a; gConnMaxItvl = b;
          Serial.printf("[CFG] ITVL=%u,%u (units of 1.25ms)\n", gConnMinItvl, gConnMaxItvl);
        } else Serial.println("[CFG] Use ITVL=min,max (e.g. ITVL=12,24)");
      } else if (line.startsWith("LAT=")) {
        gConnLatency = (uint16_t)line.substring(4).toInt();
        Serial.printf("[CFG] LAT=%u\n", gConnLatency);
      } else if (line.startsWith("TO=")) {
        gConnTimeout = (uint16_t)line.substring(3).toInt();
        Serial.printf("[CFG] TO=%u (units of 10ms)\n", gConnTimeout);
      } else if (line == "APPLY") {
        if (gConnected && gServer) {
          // We don't have the connHandle directly here; NimBLE-Arduino server stores it per connection.
          // Easiest: disconnect/reconnect after changing, OR set in onConnect.
          Serial.println("[CFG] APPLY: reconnect to apply new params (or power-cycle).");
        } else {
          Serial.println("[CFG] Not connected; params will apply on next connection.");
        }
      } else if (line == "SHOW") {
        Serial.printf("[CFG] ITVL=%u,%u (x1.25ms) LAT=%u TO=%u (x10ms)\n",
                      gConnMinItvl, gConnMaxItvl, gConnLatency, gConnTimeout);
      } else {
        Serial.println("[CFG] Commands: ITVL=12,24  LAT=0  TO=200  APPLY  SHOW");
      }

      line = "";
    } else {
      line += c;
      if (line.length() > 80) line.remove(0, line.length() - 80);
    }
  }
}

/* ======== Arduino entrypoints ======== */
void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("BLE Ping (Indication RTT) starting...");
  setupBLE();
}

void loop() {
  handleSerial();
  delay(5);
}
 