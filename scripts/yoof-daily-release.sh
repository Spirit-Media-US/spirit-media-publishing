#!/bin/bash
# BUILD-CHECK: tool-inventory.py "scheduled rebuild production daily" + "indexnow sitemap resubmit" (2026-12-24, pmbuilder);
#   read bin/deploy-live.sh (--rebuild-main), bin/fhb-index-submit.py (--site=smp --indexnow-urls), bin/aeo-gsc-submit-sitemap.py,
#   bin/alert.sh, scripts/yoof-publish.test.mjs.
# NEAREST: bin/deploy-live.sh --rebuild-main — it rebuilds + uploads SMP origin/main AS-IS (no merge), which is exactly what the
#   day's words need (src/lib/yoof.mjs wordingDay).
# NOT-REUSED-BECAUSE: nothing runs that rebuild once a day, checks the new day's page answers 200 live, and pings IndexNow +
#   Google for it. This file is ONLY that glue: every step CALLS the existing tool; it has no build, upload or submit code.
# APPROVED-BY: pm2027 brief jobs/year-of-our-father/brief-pmbuilder-jan1-preview-fixes-20261224.md item 8 (Kevin L5589-L5593,
#   L5621): "WRITE it ... Do NOT enable it." Go-live needs Kevin's separate yes.
#
# 2027 The Year of Our Father — daily release (NOT ENABLED: no cron, no timer. Enable only on Kevin's go-live yes.)
#   scripts/yoof-daily-release.sh            run once (as the deploy user, from anywhere)
#   scripts/yoof-daily-release.sh --dry-run  print the plan for today, change nothing
#   YOOF_RELEASE_DAY=2027-01-06 ...          act as if today were that Eastern day (dry runs / tests only)
# The page is already public before its day; this rebuild only writes the day's words into its HTML, description and schema
#   (readers already see them from 00:00 Eastern: src/components/yoof/DayTurn.astro).
# Steps: lock -> today's honoree (none, or not in the approved list = exit 0)
#   -> deploy-live.sh --rebuild-main (clean: it builds origin/main detached; refuses a dirty tree or production not on main),
#   up to 3 tries with backoff -> live 200 check of the day's page + hub (cache-busted, retried) -> IndexNow (day page + hub)
#   -> Google sitemap resubmit. Any failure: alert.sh + exit 1. Log: /home/deploy/aeo-logs/yoof-daily-release.log
set -uo pipefail
# The cron uses its OWN clean clone (nobody edits there): deploy-live --rebuild-main refuses a dirty tree, so one
# stray edit in the shared /srv/sites checkout would skip a day. The folder must be named spirit-media-publishing
# (deploy-live checks the folder name against origin) and needs its own node_modules (npm ci).
SMP=${YOOF_SMP_DIR:-/home/deploy/release-checkouts/spirit-media-publishing}
OPS_SEAT=${YOOF_OPS_SEAT:-main-pmdecisiondesk-2}
LOG=${YOOF_RELEASE_LOG:-/home/deploy/aeo-logs/yoof-daily-release.log}
LIVE=https://spiritmediapublishing.com/2027-the-year-of-our-father
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
case "${1:-}" in ''|--dry-run) ;; *) echo "usage: yoof-daily-release.sh [--dry-run]" >&2; exit 2 ;; esac
say() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
fail() { say "FAILED: $*"; [ $DRY = 1 ] || {
    /home/deploy/bin/alert.sh "YOOF daily release FAILED" "$* (log: $LOG)" high dev >/dev/null 2>&1
    SEAT=yoof-daily-release /usr/bin/python3 /home/deploy/bin/seat-channel.py send --to "$OPS_SEAT" --kind alert \
      --body "YOOF daily release FAILED: $* (log: $LOG). Today's 2027 page may not be live." >/dev/null 2>&1 \
      || say "seat-channel alert to $OPS_SEAT also failed"; }
  exit 1; }

exec 9>/tmp/yoof-daily-release.lock
flock -n 9 || { say "another release run holds the lock — exiting"; exit 0; }

cd "$SMP" || fail "no SMP repo at $SMP"
git fetch -q origin || fail "git fetch failed"
[ -z "$(git status --porcelain --untracked-files=normal | grep -vE '^.. (canon-state\.json|src/data/rev-slides\.json)$')" ] || fail "release checkout $SMP is dirty (deploy-live --rebuild-main would refuse): $(git status --porcelain | head -3 | tr '\n' ' ')"
# The build reads the git-ignored .env (PUBLIC_SITE_URL fails the build without it; YOUTUBE_API_KEY does NOT:
# portfolio.astro would quietly lose its videos). The release clone links the shared one.
for k in PUBLIC_SITE_URL YOUTUBE_API_KEY; do
  grep -qE "^$k=." "$SMP/.env" 2>/dev/null || fail "$SMP/.env lacks $k (link it: ln -s /srv/sites/spirit-media-publishing/.env $SMP/.env)"
done
# node_modules must match origin/main's package-lock.json: npm ci again whenever it changed (stamp = lock's blob id).
LOCK_ID=$(git rev-parse origin/main:package-lock.json) || fail "cannot read package-lock.json on origin/main"
if [ "$(cat node_modules/.yoof-lock-id 2>/dev/null)" != "$LOCK_ID" ]; then
  if [ $DRY = 1 ]; then say "DRY RUN: package-lock changed: would npm ci at origin/main"
  else
    say "package-lock changed ($LOCK_ID): npm ci at origin/main"
    HERE=$(git rev-parse --abbrev-ref HEAD)
    git checkout -q --detach origin/main || fail "cannot check out origin/main for npm ci"
    npm ci --no-audit --no-fund >> "$LOG" 2>&1; rc=$?
    git checkout -q "$HERE" || fail "cannot return to $HERE after npm ci"
    [ $rc = 0 ] || fail "npm ci failed (rc $rc)"
    echo "$LOCK_ID" > node_modules/.yoof-lock-id
  fi
fi


DAY=${YOOF_RELEASE_DAY:-$(TZ=America/New_York date +%F)}
F=$(git ls-tree --name-only origin/main src/content/honorees/ | grep "/${DAY}-" | head -1)
[ -n "$F" ] || { say "no honoree dated $DAY on origin/main — nothing to release"; exit 0; }
SLUG=$(basename "$F" .md); SLUG=${SLUG#"$DAY"-}
URL="$LIVE/$SLUG/"
git show origin/main:src/data/yoof-approved.mjs | grep -v '^ *//' | grep -qF "slug: '$SLUG'" || {
  say "$SLUG ($DAY) is not in the approved list (src/data/yoof-approved.mjs) on SMP origin/main — nothing to release"; exit 0; }
say "release $DAY: $SLUG ($URL)"
[ $DRY = 1 ] && { say "DRY RUN: would run deploy-live.sh --rebuild-main, check $URL + hub = 200, IndexNow both, resubmit the smp sitemap"; exit 0; }

ok=0
for i in 1 2 3; do
  if /home/deploy/bin/deploy-live.sh --rebuild-main "YOOF daily release $DAY ($SLUG)" >> "$LOG" 2>&1; then ok=1; break; fi
  say "rebuild-main try $i failed"; [ $i -lt 3 ] && sleep $((i * 600))
done
[ $ok = 1 ] || fail "deploy-live --rebuild-main failed 3 times for $DAY"

for u in "$URL" "$LIVE/"; do
  c=000
  for i in 1 2 3 4 5; do
    c=$(curl -s -o /dev/null -w '%{http_code}' "$u?c=$(date +%s%N)")
    [ "$c" = 200 ] && break; sleep 60
  done
  [ "$c" = 200 ] || fail "$u answered $c after the rebuild"
  say "live 200: $u"
done

/usr/bin/python3 /home/deploy/bin/fhb-index-submit.py --site=smp --indexnow-urls="$URL,$LIVE/" >> "$LOG" 2>&1 \
  || fail "IndexNow submit failed for $URL"
/usr/bin/python3 /home/deploy/bin/aeo-gsc-submit-sitemap.py smp >> "$LOG" 2>&1 || fail "Google sitemap resubmit failed"
say "DONE $DAY: $SLUG live, IndexNow + Google sitemap sent"
