#!/usr/bin/env python3
"""
Read-only audiobook metadata probe.

Looks up a test set of audiobooks (cases.csv) on:
  - Audible's catalogue API (api.audible.<tld>, no login)
  - Audnexus (api.audnex.us), for runtime and chapters
  - AudiobookDB (api.audiobookdb.org), ASIN lookup
and reports how often the intended recording is found, whether the naive top result is the right
one, how runtimes agree between sources, response times, and any throttling or blocking.

It only sends GET requests, needs no keys or accounts, and writes nothing outside its own
output folder (probe-results-<timestamp>/ next to where you run it).

Python 3.8+, standard library only.

  python3 probe.py                  # default test set, polite pacing (about 3-5 minutes)
  python3 probe.py --cases my.csv   # your own titles
  python3 probe.py --burst 20       # also send 20 quick requests to see when Audible throttles
"""
import argparse
import csv
import json
import os
import re
import statistics
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

VERSION = "1.1"
UA = f"metadata-probe/{VERSION} (personal read-only research)"
HOSTS = {
    "us": "api.audible.com", "uk": "api.audible.co.uk", "ca": "api.audible.ca",
    "au": "api.audible.com.au", "de": "api.audible.de", "fr": "api.audible.fr",
}
WEB = {"us": "www.audible.com", "uk": "www.audible.co.uk"}
AUDNEXUS = "https://api.audnex.us"
ABDB = "https://api.audiobookdb.org/api"
RG = "contributors,media,product_attrs,product_desc,series"
MIN_GAP = 1.0           # seconds between requests to the same host
RETRY_STATUS = (429, 500, 502, 503, 504)
DRAMA = re.compile(r"dramati[sz]|full[- ]cast|radio (play|drama|series)|bbc radio|audio drama|radio 4", re.I)

# ---------------------------------------------------------------------------------------------
# HTTP with per-host pacing, retries and a log of every request
# ---------------------------------------------------------------------------------------------
LOG = []            # one entry per HTTP attempt
_last = {}          # host -> time of last request


def http_get(url, accept="application/json", retries=3, pace=True):
    """GET with polite pacing. Returns (status, body_text or None, elapsed_ms). Never raises."""
    host = urllib.parse.urlsplit(url).hostname
    status, body, ms = None, None, None
    for attempt in range(retries + 1):
        if pace:
            wait = MIN_GAP - (time.monotonic() - _last.get(host, 0))
            if wait > 0:
                time.sleep(wait)
        _last[host] = time.monotonic()
        t0 = time.monotonic()
        err = None
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
            with urllib.request.urlopen(req, timeout=30) as r:
                status, body = r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            status = e.code
            try:
                body = e.read().decode("utf-8", "replace")
            except Exception:
                body = None
        except Exception as e:  # timeouts, DNS, TLS, connection reset
            status, body, err = 0, None, f"{type(e).__name__}: {e}"
        ms = round((time.monotonic() - t0) * 1000)
        LOG.append({"host": host, "path": urllib.parse.urlsplit(url).path, "status": status,
                    "ms": ms, "attempt": attempt + 1, "error": err})
        if status in RETRY_STATUS or status == 0:
            if attempt < retries:
                time.sleep(2 * 2 ** attempt)
                continue
        break
    return status, body, ms


def get_json(url):
    status, body, ms = http_get(url)
    data = None
    if body and status == 200:
        try:
            data = json.loads(body)
        except ValueError:
            data = None
    return status, data, ms


# ---------------------------------------------------------------------------------------------
# Matching helpers
# ---------------------------------------------------------------------------------------------
def norm(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s.lower()).split())


def name_in(want, names):
    """Every word of `want` appears in one credited name ("R. C. Bray" matches "R.C. Bray")."""
    w = norm(want).replace(" ", "")
    words = norm(want).split()
    for n in names:
        nn = norm(n)
        if w and w == nn.replace(" ", ""):
            return True
        have = set(nn.split())
        if words and all(x in have for x in words):
            return True
    return False


ARTICLE = re.compile(r"^(the|a|an) ")
BOOK_SUFFIX = re.compile(r"\s*[,(:-]?\s*\b(book|volume|vol|part)\s+\d+(\.\d+)?\)?\s*$", re.I)
BUNDLE = re.compile(r"\b(albums|collection|box ?set|omnibus|anthology|books? \d+\s*(-|to|and|&)\s*\d+)\b", re.I)


def tnorm(s):
    """Normalised title: no trailing "Book 1", no leading article, no punctuation."""
    s = BOOK_SUFFIX.sub("", str(s or "")).strip()
    return ARTICLE.sub("", norm(s))


def title_kind(want, title, subtitle="", series=()):
    """How a product title matches the wanted title: 'exact', 'variant' or None.

    exact:   same normalised title, e.g. "The Hitchhiker's Guide..." = "Hitchhiker's Guide...",
             "...Sorcerer's Stone, Book 1" = "...Sorcerer's Stone"
    variant: the wanted title split at a colon ("Mistborn: The Final Empire") where one half is the
             title and the other half is in the subtitle or a series name, or the product title with
             an edition label after a colon ("World War Z: The Complete Edition")
    A different book in the same series ("Dune Messiah" for "Dune") is never a match, and bundles
    ("...: The Original Albums") are never a match unless the wanted title names one.
    """
    w, t = tnorm(want), tnorm(title)
    if not w or not t:
        return None
    if BUNDLE.search(title or "") and not BUNDLE.search(want or ""):
        return None
    if w == t:
        return "exact"
    context = norm(" ".join([subtitle or ""] + [s.get("title", "") for s in series or []]))
    if ":" in want:
        a, b = (tnorm(x) for x in want.split(":", 1))
        if (t == b and a and a in context) or (t == a and b and b in context):
            return "variant"
    if ":" in (title or "") and tnorm(title.split(":", 1)[0]) == w:
        return "variant"
    return None


def title_match(want, title, subtitle="", series=()):
    return title_kind(want, title, subtitle, series) is not None


def yes(v):
    return str(v or "").strip().lower() in ("yes", "y", "true", "1")


def no(v):
    return str(v or "").strip().lower() in ("no", "n", "false", "0")


def product_view(p):
    return {
        "asin": p.get("asin"),
        "title": p.get("title") or "",
        "subtitle": p.get("subtitle") or "",
        "authors": [a.get("name", "") for a in p.get("authors") or []],
        "narrators": [a.get("name", "") for a in p.get("narrators") or []],
        "minutes": p.get("runtime_length_min") or 0,
        "format_type": p.get("format_type") or "",
        "delivery": p.get("content_delivery_type") or "",
        "language": p.get("language") or "",
        "release": p.get("release_date") or p.get("issue_date") or "",
        "publisher": p.get("publisher_name") or "",
        "series": [{"title": s.get("title", ""), "seq": str(s.get("sequence") or "")} for s in p.get("series") or []],
    }


def looks_dramatised(v):
    """Audible flags radio dramatisations as unabridged. What works: a "Full Cast" credit, the
    original_recording format, or the words in the title. A large cast alone does not (Lincoln in the
    Bardo has 166 readers and is a plain reading)."""
    text = " ".join([v["title"], v["subtitle"], v["publisher"]])
    full_cast = any(norm(n) == "full cast" for n in v["narrators"])
    return bool(DRAMA.search(text)) or full_cast or v["format_type"] == "original_recording"


def is_target(case, v):
    """Does this Audible product match the recording the case describes?"""
    if not title_match(case["title"], v["title"], v["subtitle"], v["series"]):
        return False
    # wrong-book guard: with a series position given, the product must carry it
    if case["expect_series"] and not series_ok(case, v):
        return False
    if case["author"] and not any(name_in(a.strip(), v["authors"]) for a in case["author"].split(";")):
        return False
    for n in filter(None, (x.strip() for x in case["expect_narrators"].split(";"))):
        if not name_in(n, v["narrators"]):
            return False
    if yes(case["expect_abridged"]) and v["format_type"] != "abridged":
        return False
    if no(case["expect_abridged"]) and v["format_type"] == "abridged":
        return False
    if yes(case["expect_dramatised"]) and not looks_dramatised(v):
        return False
    if case["known_asin"] and v["asin"] != case["known_asin"].strip():
        return False
    return True


def same_seq(have, want):
    """Series positions compared as numbers: "1" = "1.0", but "1.5" is not "1" and "Book 2" is "2"."""
    def num(x):
        m = re.search(r"\d+(\.\d+)?", str(x or ""))
        return float(m.group()) if m else None
    a, b = num(have), num(want)
    return a is not None and a == b


def series_ok(case, v):
    want = case["expect_series"].strip()
    if not want:
        return None
    seq = case["expect_seq"].strip()
    for s in v["series"]:
        if norm(want) in norm(s["title"]) and (not seq or same_seq(s["seq"], seq)):
            return True
    return False


def pct(a, b):
    if not a or not b:
        return None
    return round((a - b) / b * 100, 2)


# ---------------------------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------------------------
def audible_search(region, case):
    q = urllib.parse.urlencode({
        "title": case["title"], "author": case["author"].split(";")[0].strip(),
        "num_results": 25, "products_sort_by": "Relevance", "response_groups": RG,
    })
    status, data, ms = get_json(f"https://{HOSTS[region]}/1.0/catalog/products?{q}")
    prods = [product_view(p) for p in (data or {}).get("products", [])]
    if status == 200 and not prods:
        # a structured title+author search can be too strict; fall back to keywords
        q = urllib.parse.urlencode({"keywords": f"{case['title']} {case['author'].split(';')[0]}",
                                    "num_results": 25, "products_sort_by": "Relevance", "response_groups": RG})
        status, data, ms = get_json(f"https://{HOSTS[region]}/1.0/catalog/products?{q}")
        prods = [product_view(p) for p in (data or {}).get("products", [])]
    return status, prods, ms


def audnexus(asin, region):
    out = {}
    s, d, _ = get_json(f"{AUDNEXUS}/books/{asin}?region={region}")
    out["book_status"] = s
    if d:
        out["minutes"] = d.get("runtimeLengthMin")
        out["narrators"] = [n.get("name") for n in d.get("narrators") or []]
        out["title"] = d.get("title")
    s, d, _ = get_json(f"{AUDNEXUS}/books/{asin}/chapters?region={region}")
    out["chapters_status"] = s
    if d:
        out["chapters"] = len(d.get("chapters") or [])
        ms = d.get("runtimeLengthMs")
        out["chapters_minutes"] = round(ms / 60000, 1) if ms else None
    return out


def find_keys(obj, keys, found=None, depth=0):
    """Best-effort: AudiobookDB's response shape is not documented in detail, so look for
    likely fields anywhere in the JSON."""
    found = {} if found is None else found
    if depth > 6:
        return found
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = k.lower()
            for want in keys:
                if want in kl and want not in found and isinstance(v, (int, float, str)) and v not in ("", None):
                    found[want] = v
            find_keys(v, keys, found, depth + 1)
    elif isinstance(obj, list):
        for v in obj[:20]:
            find_keys(v, keys, found, depth + 1)
    return found


def audiobookdb(asin, raw_dir):
    s, body, ms = http_get(f"{ABDB}/audiobooks/external/audible/{asin}")
    out = {"status": s, "ms": ms}
    if body:
        with open(os.path.join(raw_dir, f"abdb-{asin}.json"), "w", encoding="utf-8") as f:
            f.write(body)
    if s == 200 and body:
        try:
            d = json.loads(body)
            out["fields"] = find_keys(d, ["title", "runtime", "duration", "length", "narrator", "release", "id"])
        except ValueError:
            out["fields"] = {"note": "not JSON"}
    return out


# ---------------------------------------------------------------------------------------------
# Main run
# ---------------------------------------------------------------------------------------------
def run_case(case, raw_dir):
    res = {"id": case["id"], "title": case["title"], "note": case["note"], "regions": {}}
    for region in [r.strip() for r in case["regions"].replace(",", ";").split(";") if r.strip()]:
        if region not in HOSTS:
            res["regions"][region] = {"error": "unknown region"}
            continue
        status, prods, ms = audible_search(region, case)
        r = {"search_status": status, "search_ms": ms, "results": len(prods)}
        with open(os.path.join(raw_dir, f"audible-{case['id']}-{region}.json"), "w", encoding="utf-8") as f:
            json.dump(prods, f, indent=1)
        # how many results are "the same book" (title + author) - the ambiguity a matcher has to resolve
        same_book = [p for p in prods if title_match(case["title"], p["title"], p["subtitle"], p["series"])
                     and any(name_in(a.strip(), p["authors"]) for a in case["author"].split(";"))]
        r["same_book_results"] = len(same_book)
        r["same_book_editions"] = [{"asin": p["asin"], "title": p["title"], "narrators": p["narrators"][:4], "min": p["minutes"],
                                    "format": p["format_type"]} for p in same_book[:8]]
        rank = next((i + 1 for i, p in enumerate(prods) if is_target(case, p)), None)
        r["target_rank"] = rank
        r["top1_is_target"] = rank == 1
        r["top_same_book_is_target"] = bool(same_book) and is_target(case, same_book[0])
        if rank:
            t = prods[rank - 1]
            r["target"] = t
            r["title_match"] = title_kind(case["title"], t["title"], t["subtitle"], t["series"])
            r["series_ok"] = series_ok(case, t)
            r["dramatised_flag"] = looks_dramatised(t)
            nx = audnexus(t["asin"], region)
            r["audnexus"] = nx
            r["audnexus_runtime_delta_pct"] = pct(nx.get("minutes"), t["minutes"])
            r["chapters_runtime_delta_pct"] = pct(nx.get("chapters_minutes"), t["minutes"])
            r["audnexus_narrators_agree"] = (sorted(map(norm, nx.get("narrators") or [])) == sorted(map(norm, t["narrators"]))) if nx.get("narrators") is not None else None
            r["audiobookdb"] = audiobookdb(t["asin"], raw_dir)
            if case["known_runtime_min"].strip():
                r["known_runtime_delta_pct"] = pct(t["minutes"], float(case["known_runtime_min"]))
        res["regions"][region] = r
        mark = f"rank {rank}: {prods[rank - 1]['title']}" if rank else "NOT FOUND"
        print(f"  {case['id']:<16} {region}: {status} {len(prods):>2} results, target {mark}", flush=True)
    regs = [v for v in res["regions"].values() if v.get("target")]
    if len(regs) > 1:
        res["same_asin_across_regions"] = len({v["target"]["asin"] for v in regs}) == 1
    return res


def datacenter_check():
    """Audible's website is reported to answer 503 to datacenter IPs while the API works."""
    out = {}
    for region, host in WEB.items():
        s, _, ms = http_get(f"https://{host}/search?keywords=project+hail+mary", accept="text/html", retries=0)
        out[f"web_{region}"] = {"status": s, "ms": ms}
        q = urllib.parse.urlencode({"keywords": "project hail mary", "num_results": 1})
        s, _, ms = http_get(f"https://{HOSTS[region]}/1.0/catalog/products?{q}", retries=0)
        out[f"api_{region}"] = {"status": s, "ms": ms}
    return out


def burst(n):
    """n back-to-back searches without pacing or retries, to see where throttling starts."""
    out = []
    for i in range(n):
        q = urllib.parse.urlencode({"keywords": "sanderson", "num_results": 5, "page": i % 5})
        s, _, ms = http_get(f"https://{HOSTS['us']}/1.0/catalog/products?{q}", retries=0, pace=False)
        out.append({"i": i + 1, "status": s, "ms": ms})
        if s == 429 or s == 503:
            print(f"  throttled at request {i + 1} ({s}), stopping burst", flush=True)
            break
    return out


def endpoint_stats():
    by = {}
    for e in LOG:
        by.setdefault(e["host"], []).append(e)
    out = {}
    for host, es in sorted(by.items()):
        ms = sorted(e["ms"] for e in es if e["ms"] is not None)
        codes = {}
        for e in es:
            codes[str(e["status"])] = codes.get(str(e["status"]), 0) + 1
        out[host] = {"requests": len(es), "retries": sum(1 for e in es if e["attempt"] > 1),
                     "status_counts": codes,
                     "median_ms": round(statistics.median(ms)) if ms else None,
                     "p95_ms": ms[min(len(ms) - 1, int(len(ms) * 0.95))] if ms else None,
                     "errors": sorted({e["error"] for e in es if e["error"]})[:5]}
    return out


def fmt(v):
    if v is None:
        return "-"
    if v is True:
        return "yes"
    if v is False:
        return "NO"
    return str(v)


def write_report(path, meta, results, stats, dc, burst_res):
    rows = [(c, reg, r) for c in results for reg, r in c["regions"].items() if "search_status" in r]
    found = [x for x in rows if x[2]["target_rank"]]
    top1 = [x for x in rows if x[2]["top1_is_target"]]
    topsb = [x for x in rows if x[2]["top_same_book_is_target"]]
    deltas = [abs(x[2]["audnexus_runtime_delta_pct"]) for x in found if x[2].get("audnexus_runtime_delta_pct") is not None]
    cdeltas = [abs(x[2]["chapters_runtime_delta_pct"]) for x in found if x[2].get("chapters_runtime_delta_pct") is not None]
    abdb_ok = [x for x in found if (x[2].get("audiobookdb") or {}).get("status") == 200]
    L = []
    L.append(f"# Metadata probe report\n")
    L.append(f"Run {meta['started']} to {meta['finished']} (UTC), probe v{VERSION}, Python {meta['python']}, "
             f"label: {meta['label'] or '-'}\n")
    L.append("## Summary\n")
    L.append(f"- Lookups (case x region): {len(rows)}")
    L.append(f"- Intended recording found in Audible results: {len(found)}/{len(rows)}")
    L.append(f"- Naive top result was the intended recording: {len(top1)}/{len(rows)}")
    L.append(f"- First result for the right book was the intended recording: {len(topsb)}/{len(rows)}"
             " (shows how often edition choice needs narrator/runtime, not just title)")
    if deltas:
        L.append(f"- Audnexus vs Audible runtime: max |delta| {max(deltas)}%, median {statistics.median(deltas)}% ({len(deltas)} books)")
    if cdeltas:
        L.append(f"- Audnexus chapter total vs Audible runtime: max |delta| {max(cdeltas)}%, median {statistics.median(cdeltas)}%")
    L.append(f"- AudiobookDB knew the ASIN: {len(abdb_ok)}/{len(found)}")
    multi = [c for c in results if "same_asin_across_regions" in c]
    if multi:
        same = sum(1 for c in multi if c["same_asin_across_regions"])
        L.append(f"- Same ASIN in every region tested: {same}/{len(multi)} books")
    L.append("\n## Datacenter check (website vs API)\n")
    for k, v in dc.items():
        L.append(f"- {k}: HTTP {v['status']} in {v['ms']} ms")
    L.append("\n## Per lookup\n")
    L.append("| case | region | results | same-book | target rank | top1 ok | matched title | match | ASIN | min | format | series ok | dramatised? | Audnexus delta % | chapters delta % | ABDB | known delta % |")
    L.append("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for c, reg, r in rows:
        t = r.get("target") or {}
        L.append("| " + " | ".join(map(fmt, [
            c["id"], reg, r["results"], r["same_book_results"], r["target_rank"], r["top1_is_target"],
            (t.get("title") or "-").replace("|", "/"), r.get("title_match"), t.get("asin"), t.get("minutes"), t.get("format_type"), r.get("series_ok"), r.get("dramatised_flag"),
            r.get("audnexus_runtime_delta_pct"), r.get("chapters_runtime_delta_pct"),
            (r.get("audiobookdb") or {}).get("status"), r.get("known_runtime_delta_pct")])) + " |")
    L.append("\n## Not found or ambiguous\n")
    for c, reg, r in rows:
        if not r["target_rank"] or not r["top_same_book_is_target"]:
            eds = "; ".join(f"{e['asin']} {e.get('title', '')} / {', '.join(e['narrators'][:2])} {e['min']}m {e['format']}" for e in r["same_book_editions"])
            L.append(f"- **{c['id']} ({reg})**: rank {fmt(r['target_rank'])}. Same-book results: {eds or 'none'}")
    L.append("\n## Endpoints\n")
    L.append("| host | requests | retries | statuses | median ms | p95 ms |")
    L.append("|---|---|---|---|---|---|")
    for h, s in stats.items():
        L.append(f"| {h} | {s['requests']} | {s['retries']} | {json.dumps(s['status_counts'])} | {s['median_ms']} | {s['p95_ms']} |")
    errs = {h: s["errors"] for h, s in stats.items() if s["errors"]}
    if errs:
        L.append("\nNetwork errors: " + json.dumps(errs))
    if burst_res:
        L.append("\n## Burst test (api.audible.com, no pacing)\n")
        codes = {}
        for b in burst_res:
            codes[str(b["status"])] = codes.get(str(b["status"]), 0) + 1
        L.append(f"- {len(burst_res)} requests, statuses {json.dumps(codes)}")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")


def load_cases(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    need = ["id", "title", "author", "regions", "expect_narrators", "expect_abridged", "expect_dramatised",
            "expect_series", "expect_seq", "known_runtime_min", "known_asin", "note"]
    for r in rows:
        for k in need:
            r[k] = (r.get(k) or "").strip()
    return [r for r in rows if r["id"] and r["title"]]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="Read-only audiobook metadata probe")
    ap.add_argument("--cases", default=os.path.join(here, "cases.csv"))
    ap.add_argument("--out", default=None, help="output folder (default probe-results-<timestamp>)")
    ap.add_argument("--burst", type=int, default=0, help="extra unpaced Audible requests to test throttling (max 60)")
    ap.add_argument("--label", default="", help="free text saved in the report, e.g. 'vps' or 'home'")
    a = ap.parse_args()
    cases = load_cases(a.cases)
    started = datetime.now(timezone.utc)
    out = a.out or f"probe-results-{started.strftime('%Y%m%d-%H%M%S')}"
    raw = os.path.join(out, "raw")
    os.makedirs(raw, exist_ok=True)
    print(f"{len(cases)} cases, writing to {out}/", flush=True)
    print("Datacenter check...", flush=True)
    dc = datacenter_check()
    print("Lookups...", flush=True)
    results = []
    for c in cases:
        try:
            results.append(run_case(c, raw))
        except Exception as e:  # one bad case must not lose the run
            print(f"  {c['id']}: probe error {type(e).__name__}: {e}", flush=True)
            results.append({"id": c["id"], "title": c["title"], "note": c["note"], "regions": {}, "error": str(e)})
    burst_res = []
    if a.burst:
        print(f"Burst test ({min(a.burst, 60)} requests)...", flush=True)
        burst_res = burst(min(a.burst, 60))
    stats = endpoint_stats()
    meta = {"started": started.isoformat(timespec="seconds"),
            "finished": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "python": sys.version.split()[0], "version": VERSION, "label": a.label}
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "datacenter_check": dc, "endpoints": stats, "burst": burst_res,
                   "results": results, "requests": LOG}, f, indent=1)
    write_report(os.path.join(out, "report.md"), meta, results, stats, dc, burst_res)
    print(f"\nDone. Send back: {out}/report.md and {out}/results.json", flush=True)


if __name__ == "__main__":
    main()
