# Metadata probe

A read-only check of how well live audiobook metadata sources identify specific recordings.

It looks up the titles in `cases.csv` on Audible's catalogue API (US and UK), then checks each
matched ASIN against Audnexus (runtime, chapters) and AudiobookDB. It reports:

- how often the intended recording (right narrator, abridged or not, dramatised or not) is found,
  and whether the naive top result is the right one
- how many editions of the same book come back, which is the ambiguity a matcher has to resolve
- runtime agreement between Audible, Audnexus and its chapter data
- whether the same book has the same ASIN in the US and UK stores
- response times, retries, throttling, and whether Audible's website blocks the machine while its API
  still answers (datacenter IPs are reported to get 503s from the website)

It sends only GET requests, needs no keys or accounts, waits at least one second between requests
to the same host, and writes only to its own `probe-results-<timestamp>/` folder.

## Run

Python 3.8 or newer, no packages needed.

```bash
python3 probe.py --label vps
```

Or with Docker if the host has no Python:

```bash
docker run --rm -v "$PWD":/w -w /w python:3.12-slim python probe.py --label vps
```

A run takes about 3 to 5 minutes.

Options:

- `--cases my.csv`: your own test set, same columns as `cases.csv`
- `--burst 20`: afterwards, send up to 20 unpaced requests to see when Audible starts throttling
  (off by default; it stops at the first 429 or 503)
- `--label home`: a note saved in the report, so runs from different machines can be told apart

## Your own titles

Edit `cases.csv` or copy it. Columns:

| column | meaning |
|---|---|
| `regions` | `us`, `uk` or `us;uk` |
| `expect_narrators` | names that must all be credited, separated by `;` |
| `expect_abridged` / `expect_dramatised` | `yes`, `no` or empty for "don't care" |
| `expect_series`, `expect_seq` | series name (partial match) and position |
| `known_runtime_min` | the runtime of your own known-good copy, in minutes; the report shows the difference |
| `known_asin` | if you know the right ASIN, the target must be exactly that one |

The default expectations are written from general knowledge, not verified against your files. A
"not found" may mean the expectation is wrong; the report lists the editions that did come back so
you can tell which.

## Output

`probe-results-<timestamp>/report.md` is the summary to read and send back. `results.json` has
every detail including each request's status and timing. `raw/` keeps the responses.
