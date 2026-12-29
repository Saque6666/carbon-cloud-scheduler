#!/bin/bash
# CarbonShift AWS price download driver.
# Downloads the 11 EC2 Price List region files (260-485 MB each, ~4.2 GB
# total) with curl resume + retry, two at a time, then streams each one
# through the memory-flat extractor, merging into src/prices.json after
# every region — so a killed run loses nothing and re-running it fetches
# only the regions still missing.
# Run in the background: nohup bash scripts/download-prices.sh > /tmp/download-prices.log 2>&1 &
set -u
cd "$(dirname "$0")/.."
CACHE=".price-cache"
OUT="src/prices.json"
LOG_PREFIX="[prices]"
REGIONS="ap-south-1 eu-west-1 us-east-1 eu-west-2 ap-southeast-1 us-west-1 us-west-2 eu-central-1 ap-northeast-1 ap-southeast-2 eu-west-3"
mkdir -p "$CACHE"

echo "$LOG_PREFIX downloading offer index..."
curl -sS --retry 5 --retry-all-errors --retry-delay 5 --max-time 300 \
  -o "$CACHE/index.json" \
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json" \
  || { echo "$LOG_PREFIX index download FAILED"; exit 1; }
echo "$LOG_PREFIX index OK ($(stat -c%s "$CACHE/index.json") bytes)"

# Regions already in prices.json are skipped (merge mode).
already_done() {
  [ -f "$OUT" ] && node -e "
const p = require('fs').readFileSync('$OUT', 'utf8');
const j = JSON.parse(p);
const types = ['t3.small','t3.medium','c5.large','m5.large','r5.large','g4dn.xlarge'];
process.exit(types.every(t => typeof j.prices?.[t]?.['$1'] === 'number') ? 0 : 1);
" 2>/dev/null
}

download_one() {
  local region="$1"
  local url="https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/${region}/index.json"
  local file="$CACHE/${region}.json"
  if already_done "$region"; then echo "$LOG_PREFIX $region already in $OUT — skipping"; return 0; fi
  echo "$LOG_PREFIX $region: downloading..."
  # -C - resumes a partial file; --retry retries transient failures.
  if ! curl -sS -C - --retry 5 --retry-all-errors --retry-delay 10 --max-time 1200 \
      -o "$file" "$url"; then
    echo "$LOG_PREFIX $region: DOWNLOAD FAILED"
    return 1
  fi
  echo "$LOG_PREFIX $region: downloaded $(stat -c%s "$file") bytes, extracting..."
  # flock serialises the merge into prices.json across the two workers.
  if ! flock "$OUT.lock" node scripts/extract-prices.mjs "$file" "$region" "$OUT"; then
    echo "$LOG_PREFIX $region: EXTRACTION FAILED"
    return 1
  fi
  echo "$LOG_PREFIX $region: complete"
  return 0
}

# Two concurrent downloads, in pairs (job control is off in scripts).
set -- $REGIONS
while [ $# -gt 0 ]; do
  download_one "$1" &
  pid1=$!
  if [ $# -gt 1 ]; then download_one "$2" & pid2=$!; else pid2=""; fi
  wait $pid1; s1=$?
  [ -n "$pid2" ] && wait $pid2
  shift; [ $# -gt 0 ] && shift
done
echo "$LOG_PREFIX all regions processed"
node -e "
const j = JSON.parse(require('fs').readFileSync('$OUT', 'utf8'));
const types = ['t3.small','t3.medium','c5.large','m5.large','r5.large','g4dn.xlarge'];
const regions = '$REGIONS'.split(' ');
let filled = 0;
for (const t of types) for (const r of regions) if (typeof j.prices?.[t]?.[r] === 'number') filled++;
console.log('$LOG_PREFIX FINAL: ' + filled + '/' + (types.length * regions.length) + ' prices in $OUT');
"
