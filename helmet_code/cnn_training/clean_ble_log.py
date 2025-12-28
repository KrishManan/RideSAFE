#!/usr/bin/env python3
"""Clean nRF Connect / BLE logger output into crash windows (batch / recursive).

Input:  directory (or single file) containing raw BLE logs with lines like:
  Application: "<payload...>" value received.

Output: for each input file, a cleaned file containing only:
  CRASH_BEGIN
  Index., ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw
  <rows...>
  CRASH_END

Keeps only rows inside CRASH_BEGIN..CRASH_END blocks.

Usage: python clean_ble_log.py /path/to/raw_logs /path/to/cleaned_logs
Multiple Extensions: python clean_ble_log.py raw_logs cleaned_logs --ext .txt --ext .log
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path
from typing import Iterable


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


def iter_input_files(inp: Path, exts: set[str]) -> Iterable[Path]:
    """Yield files to process."""
    if inp.is_file():
        if inp.suffix.lower() in exts:
            yield inp
        return

    # Directory: recurse
    for p in inp.rglob("*"):
        if p.is_file() and p.suffix.lower() in exts:
            yield p


def output_path_for(inp_file: Path, inp_root: Path, out_root: Path) -> Path:
    """
    Map input file -> output file path in out_root, preserving relative dirs.
    Adds '_cleaned' to filename stem.
    """
    if inp_root.is_file():
        rel = Path(inp_file.name)
    else:
        rel = inp_file.relative_to(inp_root)

    out_dir = out_root / rel.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    return out_dir / f"{inp_file.stem}_cleaned{inp_file.suffix}"


def process_one_file(inp_file: Path, out_file: Path) -> tuple[int, int]:
    """Process one file; returns (num_payloads, num_output_lines)."""
    lines = inp_file.read_text(errors="ignore").splitlines(True)
    payloads = extract_application_payloads(lines)
    cleaned = clean_payloads(payloads)

    out_text = "\n".join(cleaned) + ("\n" if cleaned else "")
    out_file.write_text(out_text, encoding="utf-8")
    return (len(payloads), len(cleaned))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("input", type=Path, help="Input BLE log file or directory (processed recursively)")
    ap.add_argument("output_dir", type=Path, help="Output directory for cleaned logs")
    ap.add_argument(
        "--ext",
        action="append",
        default=[".txt"],
        help="File extension(s) to include (repeatable). Default: .txt",
    )
    args = ap.parse_args()

    inp: Path = args.input
    out_root: Path = args.output_dir
    out_root.mkdir(parents=True, exist_ok=True)

    exts = {e.lower() if e.startswith(".") else f".{e.lower()}" for e in args.ext}

    files = list(iter_input_files(inp, exts))
    if not files:
        print(f"No input files found in {inp} for extensions: {sorted(exts)}")
        return 1

    total = 0
    for f in files:
        outp = output_path_for(f, inp, out_root)
        n_payloads, n_lines = process_one_file(f, outp)
        print(f"[OK] {f} -> {outp} | payloads={n_payloads}, lines={n_lines}")
        total += 1

    print(f"Done. Cleaned {total} file(s) into: {out_root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
