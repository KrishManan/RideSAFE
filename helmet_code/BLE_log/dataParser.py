# simple_ble_log_to_csv_filtered_paths.py
import csv
import re
from pathlib import Path

# ---- Set your file paths here ----
txt_path = "HelmetCrashDev2.txt"
csv_path = "HelmetCrashDev2.csv"

# Lines (or prefixes) we want to ignore
IGNORE_PATTERNS = [
    "=== FIFO SNAPSHOT ===",
    "Bytes:",
    "Index,",
    "Resultant[g]",
    "=== END SNAPSHOT ===",
    "CRASH_END",
    "CRASH_BEGIN",
]

def extract_values_from_quotes(txt: str):
    # Grab everything inside quotes
    chunks = re.findall(r'"(.*?)"', txt, flags=re.DOTALL)
    combined = "\n".join(chunks)

    # Remove ignored patterns (line by line)
    cleaned_lines = []
    for line in combined.splitlines():
        if any(line.strip().startswith(p) for p in IGNORE_PATTERNS):
            continue
        cleaned_lines.append(line)

    # Now split the remaining by commas or newlines
    raw_values = re.split(r'[,\n]', "\n".join(cleaned_lines))
    return [v.strip() for v in raw_values if v.strip()]

def write_csv(values, csv_out):
    rows = [values[i:i+8] for i in range(0, len(values), 8)]
    with open(csv_out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Index", "Resultant[g]", "ax[g]", "ay[g]", "az[g]", "gx[dps]", "gy[dps]", "gz[dps]"])
        for r in rows:
            if len(r) == 8:
                w.writerow(r)

def main():
    txt = Path(txt_path).read_text(encoding="utf-8", errors="ignore")
    values = extract_values_from_quotes(txt)
    write_csv(values, csv_path)
    print(f"Wrote {len(values)//8} rows to {csv_path}")

if __name__ == "__main__":
    main()
