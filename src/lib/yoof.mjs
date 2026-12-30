// 2027 The Year of Our Father — campaign constants + the daily-publish rule (pmbuilder 2026-12-23,
// T-20261223-YOOF-PAGES; Kevin kevin-decisions L5589-L5593; plan jobs/year-of-our-father/plan-body-20261223.md).
// BUILD-CHECK: searched nomination form turnstile / scheduled rebuild production daily (tool-inventory.py) + src/lib, src/data
// NEAREST: src/data/translate-release.ts (one release switch + preview bar pattern, ported here as YOOF_PREVIEW)
// NOT-REUSED-BECAUSE: translate-release.ts is the translate offer's own switch; this campaign needs its own switch plus a date rule (no publish-date logic exists in SMP)
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 5 daily publish)
// Pure JS (no astro:content) so scripts/yoof-publish.test.mjs can test the rule directly.
//
// DAILY PUBLISH: every honoree file carries `date` (YYYY-MM-DD, US Eastern day). A build emits ONLY the honorees whose
// date is on or before the build's as-of day; a future honoree is never built (no page, no hub card, no sitemap row,
// no prev/next link). The as-of day = today in America/New_York at build time, so a production rebuild just after
// 00:00 US Eastern makes that day's page appear (proposed daily rebuild: deploy-live.sh --rebuild-main, see RESULT).
//
// PREVIEW ONLY (PUBLIC_PREVIEW_DRAFTS=1, set by git pushd / deploy-preview.sh on dev; production builds never set it):
// before PREVIEW_THROUGH the as-of day is held at PREVIEW_THROUGH, so the dev preview shows every day Kevin is reviewing
// (first batch: Days 1-14). YOOF_AS_OF=YYYY-MM-DD may move it, again on preview builds only. A production build can
// never be time-shifted: both are ignored without the flag (proved in scripts/yoof-publish.test.mjs).

/** ONE release switch: true = every campaign page is noindex,nofollow, out of the sitemap, with the preview bar.
 * Flip to false only when Kevin approves the campaign release (dev -> main). */
export const YOOF_PREVIEW = true;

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
/** In production a page is built only on or after its date, so go-live = that date; a preview build (date ahead) uses the build day. */
export function goLiveDate(iso, now = new Date()) {
	const today = easternToday(now);
	return ISO.test(iso) && iso <= today ? iso : today;
}

// {First} in Kevin's gift + invitation wording (pm2027 brief 2026-12-30 item 7): the first word of the name, except these.
const FIRST_EXCEPT = { 'Jonathan David Helser': 'Jonathan David', Covie: 'Covie' };
/** "Gloria Gaither" -> "Gloria"; "Jonathan David Helser" -> "Jonathan David". */
export function firstName(full) {
	const name = String(full ?? '').trim();
	return FIRST_EXCEPT[name] ?? name.split(/\s+/)[0];
}
