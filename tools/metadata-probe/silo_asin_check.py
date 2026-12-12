#!/usr/bin/env python3
"""
Silo ASIN check (step S0 of the Spokarr-Silo plan). Read-only, Python standard library only.

Question: when Spokarr hands Silo a book with a verified ASIN, does Silo's audiobook plugin
(silo.audiobook-metadata 0.1.11) resolve it to the same recording?

The plugin asks Audnexus with region=us hard-coded:
  ASIN lookup:  GET https://api.audnex.us/books/<ASIN>?region=us
  title search: GET https://api.audnex.us/books/search?q=<title>&region=us   (used when the lookup fails)
This script makes exactly those calls, for the intended recording in each region of each case in
cases.csv, and compares the answers with what Audible itself says about that ASIN.

Verdicts per ASIN:
  OK            Silo's lookup returns this ASIN with the same title and narrators.
  DIFFERENT     Silo's lookup answers, but with other narrators or another title (dangerous).
  NOT_FOUND     Silo's lookup fails, so Silo would fall back to title search (see search_top).
  NO_TARGET     Audible search found no product matching the case in that region (nothing to test).

Run it from anywhere:  python3 -I silo_asin_check.py [--cases cases.csv] [--out folder]
It reuses probe.py from the same folder. It sends nothing anywhere except Audible's public catalogue
API and Audnexus, about 4 requests per case per region, paced one second apart per host.
"""
import argparse
import json
import os
import sys
import urllib.parse
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import probe  # noqa: E402  (probe.py in this folder)

VERSION = "1.0"


def nx_book(asin, region):
    s, d, _ = probe.get_json(f"{probe.AUDNEXUS}/books/{asin}?region={region}")
    if not d:
        return {"status": s}
    return {"status": s, "asin": d.get("asin"), "title": d.get("title") or "",
            "narrators": [n.get("name") for n in d.get("narrators") or []],
            "minutes": d.get("runtimeLengthMin")}


def nx_search_top(title):
    q = urllib.parse.urlencode({"q": title, "region": "us"})
    s, d, _ = probe.get_json(f"{probe.AUDNEXUS}/books/search?{q}")
    books = d if isinstance(d, list) else (d or {}).get("books") or []
    if not books:
        return {"status": s, "results": 0}
    b = books[0]
    return {"status": s, "results": len(books), "asin": b.get("asin"), "title": b.get("title") or "",
            "narrators": [n.get("name") for n in b.get("narrators") or []]}


def same_people(a, b):
    return sorted(map(probe.norm, a or [])) == sorted(map(probe.norm, b or []))


def check(case, region):
    row = {"case": case["id"], "region": region}
    status, prods, _ = probe.audible_search(region, case)
    target = next((p for p in prods if probe.is_target(case, p)), None)
    row["audible_status"] = status
    if not target:
        row["verdict"] = "NO_TARGET"
        return row
    row.update(asin=target["asin"], audible_title=target["title"], audible_narrators=target["narrators"],
               audible_minutes=target["minutes"])
    silo = nx_book(target["asin"], "us")          # exactly what Silo asks
    native = nx_book(target["asin"], region)       # what a region-aware lookup would get
    row["silo_lookup"] = silo
    row["native_lookup"] = native
    if silo["status"] != 200 or not silo.get("title"):
        row["verdict"] = "NOT_FOUND"
        top = nx_search_top(case["title"])
        row["search_top"] = top
        row["search_top_is_target"] = top.get("asin") == target["asin"]
    elif probe.tnorm(silo["title"]) != probe.tnorm(target["title"]) or not same_people(silo["narrators"], target["narrators"]):
        row["verdict"] = "DIFFERENT"
    else:
        row["verdict"] = "OK"
    return row


def main():
    ap = argparse.ArgumentParser(description="Does Silo's audiobook plugin resolve Spokarr's ASINs correctly?")
    ap.add_argument("--cases", default=os.path.join(HERE, "cases.csv"))
    ap.add_argument("--regions", default="us,uk", help="regions to test for every case (default us,uk)")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    regions = [r.strip() for r in a.regions.split(",") if r.strip()]
    for r in regions:
        if r not in probe.HOSTS:
            sys.exit(f"unknown region {r}; known: {', '.join(probe.HOSTS)}")
    cases = probe.load_cases(a.cases)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    out = a.out or os.path.join(os.getcwd(), f"silo-check-{stamp}")
    os.makedirs(out, exist_ok=True)

    rows = []
    for c in cases:
        for r in regions:
            row = check(c, r)
            rows.append(row)
            extra = ""
            if row["verdict"] == "NOT_FOUND":
                extra = f"  fallback search top hit is target: {row.get('search_top_is_target')}"
            print(f"{row['case']:<16} {r:<3} {row['verdict']:<10} {row.get('asin', '')}{extra}", flush=True)

    counts = {}
    for row in rows:
        key = (row["region"], row["verdict"])
        counts[key] = counts.get(key, 0) + 1
    lines = [f"# Silo ASIN check v{VERSION}", "", f"Run {stamp} UTC, {len(cases)} cases, regions {', '.join(regions)}.", "",
             "| Region | OK | DIFFERENT | NOT_FOUND | NO_TARGET |", "|---|---|---|---|---|"]
    for r in regions:
        lines.append(f"| {r} | " + " | ".join(str(counts.get((r, v), 0)) for v in ("OK", "DIFFERENT", "NOT_FOUND", "NO_TARGET")) + " |")
    lines += ["", "| Case | Region | Verdict | ASIN | Silo lookup | Native lookup | Fallback top hit is target |",
              "|---|---|---|---|---|---|---|"]
    for row in rows:
        lines.append(f"| {row['case']} | {row['region']} | {row['verdict']} | {row.get('asin', '')} | "
                     f"{row.get('silo_lookup', {}).get('status', '')} | {row.get('native_lookup', {}).get('status', '')} | "
                     f"{row.get('search_top_is_target', '')} |")
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as f:
        json.dump({"version": VERSION, "run": stamp, "rows": rows, "requests": probe.LOG}, f, indent=1)
    print(f"\nWrote {out}/report.md and results.json")


if __name__ == "__main__":
    main()
