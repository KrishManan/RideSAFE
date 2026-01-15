import sys
import time
from dataclasses import dataclass, field
from collections import deque
from typing import Optional, Dict, Tuple

import serial
from serial.tools import list_ports

from PySide6 import QtCore, QtGui, QtWidgets
import pyqtgraph as pg
import numpy as np


PURPLE = "#c0a8ff"
TRACE_COLORS = [
    "#c0a8ff",  # base
    "#a987ff",
    "#caaeff",
    "#9f7dff",
    "#d4b9ff",
    "#8b63ff",
]

# White + purple UI theme
APP_QSS = f"""
QWidget {{
    background: white;
    color: #222;
    font-family: Segoe UI, Inter, Arial;
    font-size: 12px;
}}
QGroupBox {{
    border: 1px solid {PURPLE};
    border-radius: 10px;
    margin-top: 10px;
    padding: 10px;
}}
QGroupBox::title {{
    subcontrol-origin: margin;
    left: 12px;
    padding: 0 6px 0 6px;
    color: #222;
    font-weight: 600;
}}
QPushButton {{
    background: {PURPLE};
    color: #111;
    border: none;
    padding: 8px 12px;
    border-radius: 10px;
    font-weight: 600;
}}
QPushButton:hover {{
    background: #b59bff;
}}
QPushButton:disabled {{
    background: #e6ddff;
    color: #666;
}}
QComboBox {{
    border: 1px solid {PURPLE};
    border-radius: 10px;
    padding: 6px 10px;
    min-width: 220px;
}}
QLineEdit {{
    border: 1px solid {PURPLE};
    border-radius: 10px;
    padding: 6px 10px;
}}
QLabel#Title {{
    font-size: 18px;
    font-weight: 800;
}}
QLabel#Status {{
    padding: 6px 10px;
    border-radius: 10px;
    border: 1px solid {PURPLE};
}}
"""


def parse_kv_blob(blob: str) -> Dict[str, str]:
    """
    Firmware sends: E,ms,TYPE,kv...
    where kv is like: key=val,key=val,...
    """
    out: Dict[str, str] = {}
    if not blob:
        return out
    parts = blob.split(",")
    for p in parts:
        if "=" in p:
            k, v = p.split("=", 1)
            out[k.strip()] = v.strip()
    return out


@dataclass
class WindowCapture:
    kind: str  # "ML" or "THRESH"
    start_ms: int
    rows: Dict[int, Tuple[float, float, float, float, float, float]] = field(default_factory=dict)

    def is_complete(self) -> bool:
        return len(self.rows) >= 128

    def as_matrix(self) -> np.ndarray:
        """
        Return 6x128 matrix (features x time index)
        """
        mat = np.zeros((6, 128), dtype=np.float32)
        for i in range(128):
            if i in self.rows:
                ax, ay, az, gx, gy, gz = self.rows[i]
                mat[0, i] = ax
                mat[1, i] = ay
                mat[2, i] = az
                mat[3, i] = gx
                mat[4, i] = gy
                mat[5, i] = gz
        return mat


class SerialReader(QtCore.QThread):
    line_received = QtCore.Signal(str)
    status = QtCore.Signal(str)

    def __init__(self, port: str, baud: int = 115200, parent=None):
        super().__init__(parent)
        self.port = port
        self.baud = baud
        self._stop = False
        self.ser: Optional[serial.Serial] = None

    def stop(self):
        self._stop = True

    def run(self):
        try:
            self.ser = serial.Serial(self.port, self.baud, timeout=0.2)
            # Give ESP a moment (esp32 often resets on connect)
            time.sleep(0.3)
            self.status.emit(f"Connected: {self.port} @ {self.baud}")
        except Exception as e:
            self.status.emit(f"Connect failed: {e}")
            return

        try:
            while not self._stop:
                try:
                    raw = self.ser.readline()
                    if not raw:
                        continue
                    line = raw.decode("utf-8", errors="ignore").strip()
                    if line:
                        self.line_received.emit(line)
                except Exception as e:
                    self.status.emit(f"Serial error: {e}")
                    break
        finally:
            try:
                if self.ser and self.ser.is_open:
                    self.ser.close()
            except Exception:
                pass
            self.status.emit("Disconnected")


class TriggerWindow(QtWidgets.QDialog):
    """
    Pop-up window showing 6x128 window as 6 traces and an ML "scan line" animation.
    """

    def __init__(self, kind: str, purple_hex: str = PURPLE, parent=None):
        super().__init__(parent)
        self.kind = kind
        self.purple_hex = purple_hex
        self.setWindowTitle("RideSAFE Trigger Window")
        self.setModal(False)
        self.resize(980, 520)

        # ML animation + delayed result
        self._analyzing = False
        self._scan_x = 0
        self._pending_result: Optional[Tuple[bool, str]] = None  # (is_crash, extra)
        self._min_anim_ms = 650
        self._anim_elapsed_ms = 0

        self.anim_timer = QtCore.QTimer(self)
        self.anim_timer.setInterval(25)
        self.anim_timer.timeout.connect(self._step_animation)

        self._matrix = np.zeros((6, 128), dtype=np.float32)

        # UI
        layout = QtWidgets.QVBoxLayout(self)

        self.header = QtWidgets.QLabel("")
        self.header.setObjectName("Title")
        layout.addWidget(self.header)

        self.sub = QtWidgets.QLabel("")
        self.sub.setWordWrap(True)
        self.sub.setStyleSheet("color:#333; font-weight:600;")
        layout.addWidget(self.sub)

        # Line plot area (6 traces over the 128-sample window)
        self.glw = pg.GraphicsLayoutWidget()
        layout.addWidget(self.glw, 1)

        self.plot = self.glw.addPlot()
        self.plot.showAxis("top")
        self.plot.setLabel("left", "Value")
        self.plot.setLabel("bottom", "Sample index (0..127)")
        self.plot.setMouseEnabled(x=False, y=False)
        self.plot.setMenuEnabled(False)
        self.plot.showGrid(x=True, y=True, alpha=0.2)

        # 6 curves (same colors as main)
        self.win_curves = {}
        labels = ["ax", "ay", "az", "gx", "gy", "gz"]
        for i, name in enumerate(labels):
            pen = pg.mkPen(TRACE_COLORS[i], width=2)
            self.win_curves[name] = self.plot.plot([], [], pen=pen, name=name)

        legend = self.plot.addLegend(offset=(10, 10))
        for name in labels:
            legend.addItem(self.win_curves[name], name)

        # scan line overlay
        self.scan_line = pg.InfiniteLine(angle=90, movable=False, pen=pg.mkPen(purple_hex, width=2))
        self.scan_line.setVisible(False)
        self.plot.addItem(self.scan_line)

        # result label
        self.result = QtWidgets.QLabel("")
        self.result.setStyleSheet(
            f"border:1px solid {PURPLE}; border-radius:10px; padding:10px; font-size:14px; font-weight:800;"
        )
        layout.addWidget(self.result)

        self._set_kind_header(kind)

    def _set_kind_header(self, kind: str):
        if kind.upper() == "ML":
            self.header.setText("ML Triggered")
            self.sub.setText("Captured 6×128 window. Running model inference…")
        else:
            self.header.setText("Hard Threshold Triggered")
            self.sub.setText("Captured 6×128 window around the hard-threshold event.")

    def set_threshold_text(self, at_value: Optional[str]):
        if self.kind.upper() != "THRESH":
            return
        if at_value is not None:
            self.sub.setText(f"Hard Threshold Triggered, |a| > {at_value}g (AT). Captured 6×128 window.")

    def set_waiting_text(self, text: str):
        # helper for ML path while waiting for WEND/matrix
        self.result.setText(text)

    def set_matrix(self, mat_6x128: np.ndarray):
        self._matrix = mat_6x128.astype(np.float32, copy=True)

        x = np.arange(128, dtype=np.float32)

        self.win_curves["ax"].setData(x, self._matrix[0])
        self.win_curves["ay"].setData(x, self._matrix[1])
        self.win_curves["az"].setData(x, self._matrix[2])
        self.win_curves["gx"].setData(x, self._matrix[3])
        self.win_curves["gy"].setData(x, self._matrix[4])
        self.win_curves["gz"].setData(x, self._matrix[5])

        self.plot.setXRange(0, 127, padding=0.01)

        max_abs = float(np.max(np.abs(self._matrix))) if self._matrix.size else 0.0
        max_abs = max(max_abs, 0.01)
        pad = max_abs * 0.12
        self.plot.setYRange(-max_abs - pad, max_abs + pad)

    def is_animating(self) -> bool:
        return self._analyzing and self.anim_timer.isActive()

    def start_analyzing_animation(self):
        if self.kind.upper() != "ML":
            return
        if self.is_animating():
            return

        self._analyzing = True
        self._scan_x = 0
        self._anim_elapsed_ms = 0

        self.scan_line.setVisible(True)
        self.result.setText("Analyzing…")

        if not self.anim_timer.isActive():
            self.anim_timer.start()

    def queue_final_result(self, is_crash: bool, extra: str = ""):
        # Store result, but do not show it until animation finishes.
        self._pending_result = (is_crash, extra)

    def set_final_result(self, is_crash: bool, extra: str = ""):
        if is_crash:
            self.result.setText("CRASH DETECTED" + (f"\n{extra}" if extra else ""))
        else:
            self.result.setText("CRASH NOT DETECTED" + (f"\n{extra}" if extra else ""))

    def finish_animation_and_show_result(self):
        self._analyzing = False
        if self.anim_timer.isActive():
            self.anim_timer.stop()
        self.scan_line.setVisible(False)

        if self._pending_result is not None:
            is_crash, extra = self._pending_result
            self._pending_result = None
            self.set_final_result(is_crash, extra=extra)
        else:
            # If firmware never sent ML_INFER_DONE, don't stay on "Analyzing…"
            self.result.setText("Analyzing… (waiting for ML_INFER_DONE)")

    def _step_animation(self):
        if not self._analyzing:
            return

        self._anim_elapsed_ms += self.anim_timer.interval()

        self._scan_x += 4
        if self._scan_x > 127:
            self._scan_x = 0
        self.scan_line.setPos(self._scan_x)

        # End when result exists AND we animated long enough
        if self._pending_result is not None and self._anim_elapsed_ms >= self._min_anim_ms:
            self.finish_animation_and_show_result()


class MainWindow(QtWidgets.QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("RideSAFE Demo (Serial)")
        self.resize(1100, 700)

        # ---- ML animation scheduling / delay ----
        # Tune this: if the ML popup takes time to show/layout, add delay here.
        self.ML_ANIM_START_DELAY_MS = 250
        self._ml_anim_token = 0
        self._ml_waiting_for_wend = False
        self._ml_pending_result: Optional[Tuple[bool, str]] = None

        # serial
        self.reader: Optional[SerialReader] = None

        # rolling data: store (t_sec, ax, ay, az, gx, gy, gz)
        self.data = deque(maxlen=5000)
        self.latest_t = None  # seconds
        self.t0_ms = None

        # config values read from CFG lines
        self.cfg_thresh_at = None  # string
        self.cfg_ml_thr = None  # string

        # capture state
        self.active_capture: Optional[WindowCapture] = None
        self.pending_trigger_kind: Optional[str] = None  # "ML" or "THRESH"
        self.pending_trigger_kv: Dict[str, str] = {}
        self.trigger_window: Optional[TriggerWindow] = None

        # whether we recently received CRASHLINE
        self.last_crashline: Optional[str] = None

        self._build_ui()
        self._setup_plot()
        self._refresh_ports()

        # plot update timer
        self.ui_timer = QtCore.QTimer(self)
        self.ui_timer.setInterval(33)  # ~30fps UI updates
        self.ui_timer.timeout.connect(self._update_plot)
        self.ui_timer.start()

    def _build_ui(self):
        central = QtWidgets.QWidget()
        self.setCentralWidget(central)
        root = QtWidgets.QVBoxLayout(central)

        title = QtWidgets.QLabel("RideSAFE Serial Demonstration")
        title.setObjectName("Title")
        root.addWidget(title)

        # Controls
        ctrl = QtWidgets.QGroupBox("Serial Connection")
        ctrl_layout = QtWidgets.QHBoxLayout(ctrl)

        self.port_combo = QtWidgets.QComboBox()
        self.refresh_btn = QtWidgets.QPushButton("Refresh Ports")
        self.connect_btn = QtWidgets.QPushButton("Connect")
        self.disconnect_btn = QtWidgets.QPushButton("Disconnect")
        self.disconnect_btn.setEnabled(False)

        ctrl_layout.addWidget(QtWidgets.QLabel("Port:"))
        ctrl_layout.addWidget(self.port_combo, 1)
        ctrl_layout.addWidget(self.refresh_btn)
        ctrl_layout.addWidget(self.connect_btn)
        ctrl_layout.addWidget(self.disconnect_btn)

        root.addWidget(ctrl)

        self.status = QtWidgets.QLabel("Disconnected")
        self.status.setObjectName("Status")
        root.addWidget(self.status)

        # Plot area
        plot_box = QtWidgets.QGroupBox("Live IMU (last 5 seconds)")
        plot_layout = QtWidgets.QVBoxLayout(plot_box)
        self.plot_widget = pg.PlotWidget()
        plot_layout.addWidget(self.plot_widget, 1)
        root.addWidget(plot_box, 1)

        # Footer / info
        self.info = QtWidgets.QLabel("")
        self.info.setWordWrap(True)
        self.info.setStyleSheet("color:#333;")
        root.addWidget(self.info)

        # actions
        self.refresh_btn.clicked.connect(self._refresh_ports)
        self.connect_btn.clicked.connect(self._connect)
        self.disconnect_btn.clicked.connect(self._disconnect)

    def _setup_plot(self):
        pg.setConfigOptions(antialias=True)
        self.plot_widget.setBackground("w")

        self.plot_widget.showGrid(x=True, y=True, alpha=0.2)
        self.plot_widget.setLabel("bottom", "Time (s)")
        self.plot_widget.setLabel("left", "Value (auto-scaled)")

        self.curves = {}
        labels = ["ax", "ay", "az", "gx", "gy", "gz"]
        for i, name in enumerate(labels):
            pen = pg.mkPen(TRACE_COLORS[i], width=2)
            self.curves[name] = self.plot_widget.plot([], [], pen=pen, name=name)

        legend = self.plot_widget.addLegend(offset=(10, 10))
        for name in labels:
            legend.addItem(self.curves[name], name)

    def _refresh_ports(self):
        self.port_combo.clear()
        ports = list_ports.comports()
        for p in ports:
            label = f"{p.device} — {p.description}"
            self.port_combo.addItem(label, p.device)
        if not ports:
            self.port_combo.addItem("No ports found", "")

    def _connect(self):
        if self.reader is not None:
            return
        port = self.port_combo.currentData()
        if not port:
            self._set_status("Select a valid COM/serial port.")
            return

        self.reader = SerialReader(port=port, baud=115200)
        self.reader.line_received.connect(self._on_line)
        self.reader.status.connect(self._set_status)
        self.reader.start()

        self.connect_btn.setEnabled(False)
        self.disconnect_btn.setEnabled(True)
        self.refresh_btn.setEnabled(False)

        # reset data
        self.data.clear()
        self.latest_t = None
        self.t0_ms = None
        self.cfg_thresh_at = None
        self.cfg_ml_thr = None
        self.info.setText("")
        self.last_crashline = None

        # reset ML scheduling state
        self._ml_anim_token = 0
        self._ml_waiting_for_wend = False
        self._ml_pending_result = None

    def _disconnect(self):
        if self.reader is None:
            return
        self.reader.stop()
        self.reader.wait(1200)
        self.reader = None

        self.connect_btn.setEnabled(True)
        self.disconnect_btn.setEnabled(False)
        self.refresh_btn.setEnabled(True)

    def closeEvent(self, e: QtGui.QCloseEvent):
        self._disconnect()
        super().closeEvent(e)

    def _set_status(self, s: str):
        self.status.setText(s)

    def _schedule_ml_animation_start(self, win: TriggerWindow, token: int):
        # Important: bind to *this* window instance and *this* token.
        def delayed_start():
            if token != self._ml_anim_token:
                return
            # if window got replaced/closed, ignore
            if self.trigger_window is not win:
                return
            if not win.isVisible():
                return
            # Start animation on this window
            win.start_analyzing_animation()

        QtCore.QTimer.singleShot(self.ML_ANIM_START_DELAY_MS, delayed_start)

    # -------- serial parsing --------
    def _on_line(self, line: str):
        if line.startswith("T,"):
            self._handle_T(line)
            return
        if line.startswith("E,"):
            self._handle_E(line)
            return
        if line.startswith("WSTART,"):
            self._handle_WSTART(line)
            return
        if line.startswith("W,"):
            self._handle_W(line)
            return
        if line.startswith("WEND,"):
            self._handle_WEND(line)
            return
        if line.startswith("CRASHLINE,"):
            self._handle_CRASHLINE(line)
            return
        if line.startswith("CFG,"):
            self._handle_CFG(line)
            return

    def _handle_T(self, line: str):
        try:
            parts = line.split(",")
            ms = int(parts[1])
            ax, ay, az = float(parts[2]), float(parts[3]), float(parts[4])
            gx, gy, gz = float(parts[5]), float(parts[6]), float(parts[7])

            if self.t0_ms is None:
                self.t0_ms = ms
            t = (ms - self.t0_ms) / 1000.0
            self.latest_t = t

            self.data.append((t, ax, ay, az, gx, gy, gz))
        except Exception:
            return

    def _handle_CFG(self, line: str):
        try:
            parts = line.split(",", 2)
            if len(parts) < 3:
                return
            _, which, blob = parts
            kv = parse_kv_blob(blob)

            if which == "THRESH" and "AT" in kv:
                self.cfg_thresh_at = kv["AT"]
            if which == "MLTHR" and "PC_THR" in kv:
                self.cfg_ml_thr = kv["PC_THR"]

            bits = []
            if self.cfg_thresh_at is not None:
                bits.append(f"Hard AT={self.cfg_thresh_at}g")
            if self.cfg_ml_thr is not None:
                bits.append(f"ML pC thr={self.cfg_ml_thr}")
            self.info.setText(" • ".join(bits))
        except Exception:
            return

    def _handle_E(self, line: str):
        try:
            parts = line.split(",", 3)
            if len(parts) < 3:
                return
            etype = parts[2].strip()
            kv_blob = parts[3] if len(parts) >= 4 else ""
            kv = parse_kv_blob(kv_blob)

            if etype == "THRESH_TRIGGER":
                self.pending_trigger_kind = "THRESH"
                self.pending_trigger_kv = kv.copy()
                self._ensure_trigger_window(kind="THRESH")

                at = kv.get("AT") or self.cfg_thresh_at
                if self.trigger_window:
                    self.trigger_window.set_threshold_text(at_value=at)
                    self.trigger_window.set_final_result(True, extra="(Hard threshold path)")

            elif etype == "ML_TRIGGER":
                # If ML window is already animating, ignore this trigger entirely
                if self.trigger_window and self.trigger_window.kind.upper() == "ML" and self.trigger_window.is_animating():
                    return

                # Mark that we're expecting a WEND(ML) with the matrix
                self._ml_waiting_for_wend = True
                self._ml_pending_result = None

                # Create/show window now (but DO NOT animate yet).
                ok = self._ensure_trigger_window(kind="ML")
                if not ok or not self.trigger_window:
                    return

                # New token for this ML episode
                self._ml_anim_token += 1
                token = self._ml_anim_token

                # Make it obvious we're waiting for the matrix before animation
                self.trigger_window.set_waiting_text("Preparing window…")

                # We purposely do NOT start animation here.
                # Animation starts after WEND(ML) sets the matrix (with tunable delay).

            elif etype == "ML_INFER_DONE":
                dec = kv.get("dec", "")
                pC = kv.get("pC", "")
                thr = kv.get("thr", kv.get("PC_THR", self.cfg_ml_thr or ""))
                is_crash = (dec == "1")

                extra = ""
                if pC and thr:
                    extra = f"pC={pC} (thr={thr})"

                # Store result even if it arrives before WEND(ML)
                self._ml_pending_result = (is_crash, extra)

                # If ML window exists, queue it there too
                if self.trigger_window and self.trigger_window.kind.upper() == "ML":
                    self.trigger_window.queue_final_result(is_crash, extra=extra)

                    # If we already have the matrix (i.e., WEND happened) but animation
                    # hasn't started yet for some reason, start it (delayed).
                    if not self._ml_waiting_for_wend and not self.trigger_window.is_animating():
                        token = self._ml_anim_token
                        self._schedule_ml_animation_start(self.trigger_window, token)

        except Exception:
            return

    def _handle_CRASHLINE(self, line: str):
        try:
            parts = line.split(",", 2)
            if len(parts) < 3:
                return
            self.last_crashline = parts[2].strip()
            if self.trigger_window and self.last_crashline:
                self.trigger_window.set_final_result(True, extra=self.last_crashline)
        except Exception:
            return

    def _handle_WSTART(self, line: str):
        try:
            _, kind, ms_s = line.split(",", 2)
            ms = int(ms_s)
            self.active_capture = WindowCapture(kind=kind.strip(), start_ms=ms)
        except Exception:
            self.active_capture = None

    def _handle_W(self, line: str):
        if self.active_capture is None:
            return
        try:
            parts = line.split(",")
            if len(parts) < 9:
                return

            kind = parts[1].strip()
            if kind != self.active_capture.kind:
                return

            i = int(parts[2])
            ax, ay, az = float(parts[3]), float(parts[4]), float(parts[5])
            gx, gy, gz = float(parts[6]), float(parts[7]), float(parts[8])

            self.active_capture.rows[i] = (ax, ay, az, gx, gy, gz)
        except Exception:
            return

    def _handle_WEND(self, line: str):
        if self.active_capture is None:
            return
        try:
            _, kind = line.split(",", 1)
            kind = kind.strip()
            if kind != self.active_capture.kind:
                return

            # ensure popup for this kind
            ok = self._ensure_trigger_window(kind=kind)
            if not ok or not self.trigger_window:
                self.active_capture = None
                return

            # push matrix to window
            self.trigger_window.set_matrix(self.active_capture.as_matrix())

            if kind.upper() == "THRESH":
                at = self.pending_trigger_kv.get("AT") or self.cfg_thresh_at
                self.trigger_window.set_threshold_text(at_value=at)
                self.trigger_window.set_final_result(True, extra="(Hard threshold path)")

            elif kind.upper() == "ML":
                # Now we have the matrix; allow animation to start after delay
                self._ml_waiting_for_wend = False

                # If inference result arrived early, queue it into the window now
                if self._ml_pending_result is not None:
                    is_crash, extra = self._ml_pending_result
                    self.trigger_window.queue_final_result(is_crash, extra=extra)

                # Start animation (delayed) for the current token
                token = self._ml_anim_token
                self._schedule_ml_animation_start(self.trigger_window, token)

            # clear capture
            self.active_capture = None
        except Exception:
            self.active_capture = None

    def _ensure_trigger_window(self, kind: str) -> bool:
        # Don't load a new ML window if an existing ML animation is still running
        if kind.upper() == "ML" and self.trigger_window is not None:
            if self.trigger_window.kind.upper() == "ML" and self.trigger_window.is_animating():
                return False

        # If a window exists but is for different kind, close and make new
        if self.trigger_window is None or (self.trigger_window.kind.upper() != kind.upper()):
            if self.trigger_window is not None:
                try:
                    self.trigger_window.close()
                except Exception:
                    pass
            self.trigger_window = TriggerWindow(kind=kind, parent=self)

        self.trigger_window.show()
        self.trigger_window.raise_()
        self.trigger_window.activateWindow()
        return True

    # -------- plot update --------
    def _update_plot(self):
        if not self.data:
            return

        t_latest = self.latest_t if self.latest_t is not None else self.data[-1][0]
        t_min = t_latest - 5.0

        xs, ax, ay, az, gx, gy, gz = [], [], [], [], [], [], []
        for row in self.data:
            t = row[0]
            if t >= t_min:
                xs.append(t)
                ax.append(row[1])
                ay.append(row[2])
                az.append(row[3])
                gx.append(row[4])
                gy.append(row[5])
                gz.append(row[6])

        if len(xs) < 2:
            return

        xs_np = np.array(xs, dtype=np.float32)
        series = {
            "ax": np.array(ax, dtype=np.float32),
            "ay": np.array(ay, dtype=np.float32),
            "az": np.array(az, dtype=np.float32),
            "gx": np.array(gx, dtype=np.float32),
            "gy": np.array(gy, dtype=np.float32),
            "gz": np.array(gz, dtype=np.float32),
        }

        for k, y in series.items():
            self.curves[k].setData(xs_np, y)

        max_abs = 0.0
        for y in series.values():
            if y.size:
                m = float(np.max(np.abs(y)))
                if m > max_abs:
                    max_abs = m
        max_abs = max(max_abs, 0.01)
        pad = max_abs * 0.12
        self.plot_widget.setYRange(-max_abs - pad, max_abs + pad)
        self.plot_widget.setXRange(t_latest - 5.0, t_latest)


def main():
    app = QtWidgets.QApplication(sys.argv)
    app.setStyleSheet(APP_QSS)

    pg.setConfigOption("foreground", (30, 30, 30))
    pg.setConfigOption("background", "w")

    w = MainWindow()
    w.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
