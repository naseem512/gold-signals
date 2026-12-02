#!/usr/bin/env bash
# Runs the stock skills and writes their JSON for the app. Each step may fail on its own
# SEC_USER_AGENT (name + email) comes from the repo secret; without it the analyst step is skipped.
# (Yahoo/House rate limits); a failure keeps the previous output.
set -u
cd "$(dirname "$0")"; SKDIR="$PWD"
WORK=$(mktemp -d); OUT="$PWD/out"; mkdir -p "$OUT"
GOLD="GC=F,GLD,IAU,NEM,GDX,AEM,GOLD"
STOCKS="TSLA,NVDA,AAPL,AMD,MSFT,META,AMZN,GOOGL,SPY,QQQ"
run() { # name, command...
  local name=$1; shift
  if (cd "$WORK" && "$@") > "$WORK/$name.json" 2> "$WORK/$name.err" && "${PY:-python3}" -c "import json,sys;json.load(open(sys.argv[1]))" "$WORK/$name.json"; then
    mv "$WORK/$name.json" "$OUT/$name.json"; echo "ok: $name"
  else
    echo "FAILED: $name"; tail -3 "$WORK/$name.err"
  fi
}
run scanner "${PY:-python3}" "$PWD/scan.py" daily --symbols "$GOLD,$STOCKS" --min-volume 0 --min-price 0 --json --no-write
run news    "${PY:-python3}" "$PWD/news.py" --tickers ${GOLD//,/ } TSLA NVDA AAPL --hours 48 --no-sec --json --all
run pelosi  "${PY:-python3}" "$PWD/ptr.py" index --since "$(date -u -d '45 days ago' +%F)" --json --limit 60
if [ -n "${SEC_USER_AGENT:-}" ]; then
  # facts.py may exit non-zero when one ticker fails; keep whatever valid JSON it printed,
  # otherwise record the error (with any e-mail address removed) so the app can show it.
  (cd "$WORK" && "${PY:-python3}" "$SKDIR/facts.py" NEM GOLD AEM TSLA NVDA AAPL --json --no-filings) > "$WORK/analyst.json" 2> "$WORK/analyst.err"
  echo "analyst exit $?"
  if "${PY:-python3}" -c "import json,sys;d=json.load(open(sys.argv[1]));sys.exit(0 if d else 1)" "$WORK/analyst.json" 2>/dev/null; then
    mv "$WORK/analyst.json" "$OUT/analyst.json"; echo "ok: analyst"
  else
    "${PY:-python3}" -c "import json,re,sys;e=open(sys.argv[1],errors='replace').read()[-600:];e=re.sub(r'\S+@\S+','<email>',e);json.dump({'error':e},open(sys.argv[2],'w'))" "$WORK/analyst.err" "$OUT/analyst.json"
    echo "FAILED: analyst"; sed -E 's/[^ ]+@[^ ]+/<email>/g' "$WORK/analyst.err" | tail -5
  fi
else
  echo '{"needs_user_agent": true}' > "$OUT/analyst.json"
fi
date -u +%FT%TZ > "$OUT/updated.txt"
