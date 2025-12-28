#!/usr/bin/env python3
"""
Merge all .txt files from a directory into one output .txt.

- Recursively finds *.txt under input_dir
- Appends file contents in a stable sorted order
- Ensures there's a newline between files to avoid line-joining

Usage: python merge_txt_dir.py /path/to/cleaned_logs /path/to/all_merged.txt
For only files with _clean: python merge_txt_dir.py /path/to/cleaned_logs /path/to/all_merged.txt --pattern "*_clean*.txt"
"""

from __future__ import annotations
from pathlib import Path
import argparse
import sys

def iter_txt_files(input_dir: Path, pattern: str, recursive: bool) -> list[Path]:
    if recursive:
        files = [p for p in input_dir.rglob(pattern) if p.is_file()]
    else:
        files = [p for p in input_dir.glob(pattern) if p.is_file()]
    files.sort(key=lambda p: str(p).lower())
    return files

def main() -> int:
    ap = argparse.ArgumentParser(description="Append all txt files in a directory into one txt file.")
    ap.add_argument("input_dir", type=Path, help="Directory containing .txt files (cleaned logs, etc.)")
    ap.add_argument("output_file", type=Path, help="Path to write the merged output .txt")
    ap.add_argument("--pattern", default="*.txt", help="Glob pattern to match files (default: *.txt)")
    ap.add_argument("--no-recursive", action="store_true", help="Only read files in the top-level directory")
    ap.add_argument("--encoding", default="utf-8", help="Text encoding to read/write (default: utf-8)")
    args = ap.parse_args()

    inp_dir: Path = args.input_dir
    out_file: Path = args.output_file
    recursive = not args.no_recursive

    if not inp_dir.exists() or not inp_dir.is_dir():
        print(f"Error: input_dir is not a directory: {inp_dir}", file=sys.stderr)
        return 2

    files = iter_txt_files(inp_dir, args.pattern, recursive)
    if not files:
        print(f"No files matched {args.pattern} under {inp_dir}", file=sys.stderr)
        return 1

    out_file.parent.mkdir(parents=True, exist_ok=True)

    merged_count = 0
    with out_file.open("w", encoding=args.encoding, errors="ignore", newline="\n") as out:
        for f in files:
            text = f.read_text(encoding=args.encoding, errors="ignore")
            out.write(text)
            if not text.endswith("\n"):
                out.write("\n")
            out.write("\n")  # separator newline between files
            merged_count += 1

    print(f"Merged {merged_count} files into {out_file}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
