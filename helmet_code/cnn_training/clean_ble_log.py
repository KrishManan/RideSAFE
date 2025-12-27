#!/usr/bin/env python3
"""Clean nRF Connect / BLE logger output into crash windows.

Input:  log file that contains lines like:
  Application: "<payload...>" value received.

Output: file containing only:
  CRASH_BEGIN
  Index., ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw
  <rows...>
  CRASH_END

Keeps only rows inside CRASH_BEGIN..CRASH_END blocks.
"""

from __future__ import annotations
import re
from pathlib import Path
import argparse

START_PAT = re.compile(r'Application:\s*"')
END_PAT   = re.compile(r'"\s*value received\.')

HEADER_NORM = "Index., ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw"
DATA_PAT = re.compile(
    r'^\s*(\d+)\s*(?:\.\s*)?,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,?\s*$'
)

def extract_application_payloads(lines: list[str]) -> list[str]:
    """Extract payload strings that appear inside Application: "<...>" value received."""
    payloads: list[str] = []
    capturing = False
    buf: list[str] = []

    for line in lines:
        if not capturing:
            m = START_PAT.search(line)
            if not m:
                continue
            capturing = True
            rest = line[m.end():]
            endm = END_PAT.search(rest)
            if endm:
                payloads.append(rest[:endm.start()])
                capturing = False
                buf = []
            else:
                buf = [rest]
        else:
            endm = END_PAT.search(line)
            if endm:
                buf.append(line[:endm.start()])
                payloads.append("".join(buf))
                capturing = False
                buf = []
            else:
                buf.append(line)

    return payloads

def clean_payloads(payloads: list[str]) -> list[str]:
    """Keep only CRASH_BEGIN/END and CSV-ish data rows inside crash blocks."""
    out_lines: list[str] = []
    in_crash = False

    for payload in payloads:
        payload = payload.replace("\r\n", "\n").replace("\r", "\n")
        for raw_line in payload.split("\n"):
            line = raw_line.strip()
            if not line:
                continue

            if line.startswith("CRASH_BEGIN"):
                out_lines.append("CRASH_BEGIN")
                in_crash = True
                continue

            if line.startswith("CRASH_END"):
                out_lines.append("CRASH_END")
                in_crash = False
                continue

            if not in_crash:
                continue

            if line.lower().startswith("index"):
                out_lines.append(HEADER_NORM)
                continue

            m = DATA_PAT.match(line)
            if m:
                idx, ax, ay, az, gx, gy, gz = m.groups()
                out_lines.append(f"{idx}., {ax}, {ay}, {az}, {gx}, {gy}, {gz}")

    return out_lines

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("input", type=Path, help="Raw BLE log file")
    ap.add_argument("-o", "--output", type=Path, default=None, help="Output cleaned file")
    args = ap.parse_args()

    inp: Path = args.input
    outp: Path = args.output or inp.with_name(inp.stem + "_clean.txt")

    lines = inp.read_text(errors="ignore").splitlines(True)
    payloads = extract_application_payloads(lines)
    cleaned = clean_payloads(payloads)

    outp.write_text("\n".join(cleaned) + ("\n" if cleaned else ""), encoding="utf-8")
    print(f"Wrote {len(cleaned)} lines to {outp}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
