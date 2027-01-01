// 2027 The Year of Our Father — campaign constants + what is public (pmbuilder 2026-12-23,
// T-20261223-YOOF-PAGES; Kevin kevin-decisions L5589-L5593; plan jobs/year-of-our-father/plan-body-20261223.md).
// BUILD-CHECK: searched nomination form turnstile / scheduled rebuild production daily (tool-inventory.py) + src/lib, src/data
// NEAREST: src/data/translate-release.ts (one release switch + preview bar pattern, ported here as YOOF_PREVIEW)
// NOT-REUSED-BECAUSE: translate-release.ts is the translate offer's own switch; this campaign needs its own switch plus a date rule (no publish-date logic exists in SMP)
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 5 daily publish)
// Pure JS (no astro:content) so scripts/yoof-publish.test.mjs can test the rule directly.
//
// WHAT IS PUBLIC (Kevin 2026-12-31: a month is released together, each page live as soon as he approves it): a production
// build shows exactly the pages listed in src/data/yoof-approved.mjs, before their day too. Everything else about a
// production build with an empty list (redirects, llms files, headers) is undone in src/lib/yoof-release.mjs.
//
// PREVIEW BUILDS (PUBLIC_PREVIEW_DRAFTS=1, set by git pushd / deploy-preview.sh on dev; production builds never set it) show
// every honoree through PREVIEW_THROUGH and ignore the list. YOOF_AS_OF=YYYY-MM-DD shifts the day, on previews only.
//
// THE DAY ITSELF: a page read before its day says "will be honored on <date>" (US Eastern). DayTurn.astro changes the words
// in the reader's browser at 00:00 Eastern without a rebuild; the next build writes them into the HTML itself.

import { APPROVED } from '../data/yoof-approved.mjs';

/** Kevin's reflection section while his words are missing: 'show' = the marked placeholder on previews (a production build
 * that would publish it FAILS); 'hide' = the section is left out everywhere until his words are in. */
export const REFLECTION_WITHOUT_WORDS = 'show';

export const BASE = '/2027-the-year-of-our-father/';
export const CAMPAIGN = '2027 The Year of Our Father';
/** The name of the daily honor (Kevin 2026-12-26, L5716): exactly this wording wherever the honor is named. */
export const DAY_NAME = 'Worship Leaders of the Day';
/** In a sentence about one person: "the Worship Leader of the Day for January 2, 2027". */
export const dayNameFor = (dayText) => `the Worship Leader of the Day for ${dayText}`;
export const LAUNCH = '2027-01-01';
/** Preview builds only: the last day Kevin's review batch covers (first batch = Days 1-14, T-20261223-YOOF-FIRST14).
 * Move it forward with each new batch. Production ignores it. */
export const PREVIEW_THROUGH = '2027-01-31';
export const TZ = 'America/New_York';
/** Paths under BASE that are not honorees (nomination form now, private claim page later). */
export const RESERVED_SLUGS = ['nominate', 'receive', 'preview'];
/** Kevin's review index: built on preview builds only (PUBLIC_PREVIEW_DRAFTS=1), never on production. */
export const PREVIEW_INDEX_PATH = `${BASE}preview/`;
/** Link target for "Request {First}'s Bible" / "Request an honoree's Worship Leader's Bible" (Kevin 2026-12-30: request it FOR the honoree) (claim page: built LAST, separate task T-20261223-YOOF-CLAIM). */
export const RECEIVE_PATH = `${BASE}receive/`;
export const NOMINATE_PATH = `${BASE}nominate/`;

/** Revelation 7:9-10, Father's Heart Bible — copied EXACTLY from plan-body-20261223.md section 1. */
export const REV_7_9_10 =
	'After this I saw a huge crowd no one could count, from every nation, tribe, people, and language, standing before the throne and before the Lamb, in white robes, palm branches in hand. They cried out loudly, "Salvation belongs to our Father, seated on the throne, and to the Lamb!"';
export const REV_REF = "Revelation 7:9-10, Father's Heart Bible";

export const ORG = {
	'@type': 'Organization',
	'@id': 'https://spiritmediapublishing.com/#organization',
	name: 'Spirit Media Publishing',
	url: 'https://spiritmediapublishing.com',
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date (YYYY-MM-DD) in US Eastern. */
export function easternToday(now = new Date()) {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone: TZ,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(now);
}

/** The build's as-of day. env = { PUBLIC_PREVIEW_DRAFTS, YOOF_AS_OF }. */
export function asOfDate(env = {}, now = new Date()) {
	const today = easternToday(now);
	if (env.PUBLIC_PREVIEW_DRAFTS !== '1') return today; // production: the real day, never shifted
	if (env.YOOF_AS_OF && ISO.test(env.YOOF_AS_OF)) return env.YOOF_AS_OF;
	return today < PREVIEW_THROUGH ? PREVIEW_THROUGH : today;
}

/** Honorees published on or before asOf, oldest first. Items: { date, slug, ... } (dates as YYYY-MM-DD strings). */
export function published(items, asOf) {
	return items
		.filter((h) => ISO.test(h.date) && h.date <= asOf)
		.sort((a, b) => a.date.localeCompare(b.date));
}

export const isPreview = (env = {}) => env.PUBLIC_PREVIEW_DRAFTS === '1';
/** True when this build publishes the campaign: a production build with at least one approved page. */
export const isOpen = (env = {}, approved = APPROVED) => !isPreview(env) && approved.length > 0;

/** Throws on any entry that is not a real page with a ruling and a live date that has come. */
export function checkApproved(items, now = new Date(), approved = APPROVED) {
	const seen = new Set();
	for (const a of approved) {
		const stop = (why) => {
			throw new Error(`[yoof] src/data/yoof-approved.mjs: ${a?.slug ?? JSON.stringify(a)} ${why}`);
		};
		if (!items.some((h) => h.slug === a?.slug)) stop('is not an honoree page');
		if (seen.has(a.slug)) stop('is listed twice');
		if (!/^L\d+$/.test(a.ruling ?? '')) stop('has no ruling (the kevin-decisions.md line, e.g. L6001)');
		if (!ISO.test(a.live ?? '') || a.live > easternToday(now)) stop('needs a live date that is not ahead');
		seen.add(a.slug);
	}
}

/** The honorees whose pages THIS build contains, oldest first. */
export function shownHonorees(items, env = {}, now = new Date(), approved = APPROVED) {
	if (isPreview(env)) return published(items, asOfDate(env, now));
	checkApproved(items, now, approved);
	const ok = new Set(approved.map((a) => a.slug));
	return published(items, '9999-12-31').filter((h) => ok.has(h.slug));
}

/** The calendar: every day of each month that has a page, so a day still waiting shows its name without a link. */
export function calendarDays(items, shown) {
	const live = new Set(shown.map((h) => h.slug));
	const months = new Set(shown.map((h) => h.date.slice(0, 7)));
	return published(items, '9999-12-31').filter(
		(h) => live.has(h.slug) || (!h.sample && months.has(h.date.slice(0, 7))),
	);
}

/** The Eastern day the WORDS are written for: today, or YOOF_AS_OF on a preview. */
export function wordingDay(env = {}, now = new Date()) {
	return isPreview(env) && ISO.test(env.YOOF_AS_OF ?? '') ? env.YOOF_AS_OF : easternToday(now);
}
/** "X is honored on January 5" -> "X will be honored on January 5" while that day is ahead. */
export const beforeDay = (text) => text.replace(' is honored on ', ' will be honored on ');
export const summaryOn = (h, today) => (h.date > today ? beforeDay(h.summary) : h.summary);

/** Replaces each [before, after] pair found in a piece of text. */
export const turnWords = (text, pairs) => pairs.reduce((t, [before, after]) => t.replace(before, () => after), text);

/** The day line in the hero and on the hub, before the date. */
export const HERO_AHEAD = `${DAY_NAME} · Will be honored on `;
export const HERO_TODAY = `${DAY_NAME} · `;

/** Hub: today's honoree; else the latest one already honored; else the first one coming. */
export function pickHonoree(shown, today) {
	const h = shown.findLast((x) => x.date <= today);
	return h ? { h, ahead: false } : { h: shown[0], ahead: true };
}

const PLACEHOLDER = /^\s*\[.*\]\s*$/s;
/** What the reflection section shows: Kevin's words, the preview placeholder, or null (no section). */
export function reflectionFor(h, env = {}, mode = REFLECTION_WITHOUT_WORDS) {
	const words = h.onBehalf;
	if (words && !words.paragraphs.some((p) => PLACEHOLDER.test(p))) return words;
	if (mode === 'hide') return null;
	if (!isPreview(env))
		throw new Error(
			`[yoof] ${h.slug} has no words from Kevin in its reflection section: add them, or set REFLECTION_WITHOUT_WORDS to 'hide' (src/lib/yoof.mjs)`,
		);
	return (
		words ?? {
			paragraphs: ["[Kevin's personal reflection goes here]"],
			signature: 'Kevin White, Spirit Media Publishing',
		}
	);
}

/** "January 1" from YYYY-MM-DD (no timezone drift). */
export function monthDay(iso) {
	return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
		month: 'long',
		day: 'numeric',
		timeZone: 'UTC',
	});
}

/** Page title: name first, then the daily honor's name where 60 characters allow (Kevin L5716). `iso` stays for callers. */
export function honoreeTitle(name, iso) {
	const t = `${name} | ${DAY_NAME}`;
	return t.length <= 60 ? t : `${name} | ${CAMPAIGN}`;
}
/** Hub title, same 60-character rule. */
export const HUB_TITLE = `${DAY_NAME} | ${CAMPAIGN}`.length <= 60 ? `${DAY_NAME} | ${CAMPAIGN}` : `${CAMPAIGN} | Spirit Media Publishing`;

// ── TRUE DATES (pm2027 Jan 1 brief item 3, 2026-12-24): datePublished is the real go-live day, never a future honor
// date (the honor date stays in the page text); dateModified is the last git commit to the page's own files, never
// before go-live. The sitemap's lastmod reads dateModified from the built HTML (astro.config.mjs lastmodFor).
/** datePublished: the approved page's own live date (it is public before its day); a preview uses the build day. */
export function goLiveDate(slug, now = new Date(), approved = APPROVED) {
	return approved.find((a) => a.slug === slug)?.live ?? easternToday(now);
}
/** The hub went public with the first approved page. */
export function hubLiveDate(now = new Date(), approved = APPROVED) {
	return approved.map((a) => a.live).sort()[0] ?? easternToday(now);
}

// {First} in Kevin's gift + invitation wording (pm2027 brief 2026-12-30 item 7): the first word of the name, except these.
const FIRST_EXCEPT = { 'Jonathan David Helser': 'Jonathan David', Covie: 'Covie' };
/** "Gloria Gaither" -> "Gloria"; "Jonathan David Helser" -> "Jonathan David". */
export function firstName(full) {
	const name = String(full ?? '').trim();
	return FIRST_EXCEPT[name] ?? name.split(/\s+/)[0];
}
