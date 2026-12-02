#!/usr/bin/env bash
# Runs the stock skills and writes their JSON for the app. Each step may fail on its own
# SEC_USER_AGENT (name + email) comes from the repo secret; without it the analyst step is skipped.
# (Yahoo/House rate limits); a failure keeps the previous output.
set -u
cd "$(dirname "$0")"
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
  run analyst "${PY:-python3}" "$PWD/facts.py" NEM GOLD AEM TSLA NVDA AAPL --json
else
  echo '{"needs_user_agent": true}' > "$OUT/analyst.json"
fi
date -u +%FT%TZ > "$OUT/updated.txt"
