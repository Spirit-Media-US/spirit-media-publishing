#!/bin/bash
# 2027 visual gate (Kevin L5637; deploy OPS 2026-12-25): the built 2027 pages must pass the visual rules BEFORE upload.
# The rules live in ONE place, claude-config/jobs/year-of-our-father/check-jan1-preview.py (--dist reads dist/). On Bethel
# that file is present: run it and let it fail the build. Elsewhere (a Cloudflare build, another machine) it is absent:
# say SKIPPED and go on, so the site build never fails for a missing file.
CHECK="${YOOF_CHECK:-/home/deploy/claude-config/jobs/year-of-our-father/check-jan1-preview.py}"
if [ -f "$CHECK" ]; then
	exec python3 "$CHECK" --dist "${1:-dist/2027-the-year-of-our-father}"
fi
echo "SKIPPED: 2027 visual check, not on Bethel ($CHECK absent)"
