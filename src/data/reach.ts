// Countries reached: the number in the FHB + DVC bar (YouVersionBanner.astro), which fhb-analytics-daily.sh updates
// Mon + Thu. Read at build so a page never types it by hand (Kevin 2026-12-30 L5874; replaces 163, 200+, 222, 223).
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve('src/components/YouVersionBanner.astro'), 'utf8');
const n = Number(/\{ n: (\d+), dec: 0, suffix: '', label: 'countries'/.exec(src)?.[1]);
// fail closed: no number, no build
if (!(n >= 100 && n <= 250))
	throw new Error(`reach.ts: countries number not readable in YouVersionBanner.astro (got ${n})`);
export const COUNTRIES_REACHED = String(n);

// Languages: the same bar, the same rule (Kevin note 253, 2026-12-31).
const langs = Number(/\{ n: (\d+), dec: 0, suffix: '', label: 'languages'/.exec(src)?.[1]);
if (!(langs >= 80 && langs <= 500))
	throw new Error(
		`reach.ts: languages number not readable in YouVersionBanner.astro (got ${langs})`,
	);
export const LANGUAGES_REACHED = String(langs);
