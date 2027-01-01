// BUILD-CHECK: tool-inventory.py "nomination form turnstile" + "scheduled rebuild production daily" + scripts/*.test.mjs read
// NEAREST: scripts/do-not-publish.test.mjs (reads the BUILT dist/ to prove pages are absent)
// NOT-REUSED-BECAUSE: that test checks one fixed do-not-publish list; this checks the approved list and the nomination validator, which no existing test covers
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 5)
//
// node --test scripts/yoof-publish.test.mjs — 2027 The Year of Our Father: what is public, and what the pages say when.
//  1. production shows exactly the approved list (src/data/yoof-approved.mjs); a bad entry stops the build.
//  2. words before and from the day, US Eastern; Kevin's reflection section without his words.
//  3. the files around the pages (redirects, headers, llms, sitemap) and the closed form routes.
//  4. the BUILT site (dist/) agrees with the list. Runs inside `npm run build` after astro build, so every build proves it.
//  5. the nomination validator (functions/api/yoof-nomination.js) refuses missing/invalid input.
// Each rule has a failure case.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { yoofApiClosed } from '../functions/_lib/yoof-closed.js';
import { validate } from '../functions/api/yoof-nomination.js';
import { APPROVED } from '../src/data/yoof-approved.mjs';
import {
	asOfDate, BASE, beforeDay, calendarDays, checkApproved, easternToday, goLiveDate, hubLiveDate, isOpen, isPreview, LAUNCH,
	PREVIEW_INDEX_PATH, PREVIEW_THROUGH, pickHonoree, published, reflectionFor, shownHonorees, summaryOn, turnWords, wordingDay,
} from '../src/lib/yoof.mjs';
import { applyRelease, inSitemap, readDrafts, readHonorees, readReflections } from '../src/lib/yoof-release.mjs';

const PREVIEW = { PUBLIC_PREVIEW_DRAFTS: '1' };
const NOW = new Date('2026-12-31T15:00:00Z');
const GLORIA = { slug: 'gloria-gaither', live: '2026-12-31', ruling: 'L6001' };
const DON = { slug: 'don-moen', live: '2026-12-31', ruling: 'L6002' };

test('as-of day: US Eastern, production never time-shifted', () => {
	// 2027-01-01 04:30Z is still Dec 31 in New York; 05:30Z is Jan 1.
	assert.equal(easternToday(new Date('2027-01-01T04:30:00Z')), '2026-12-31');
	assert.equal(easternToday(new Date('2027-01-01T05:30:00Z')), '2027-01-01');
	const now = new Date('2026-12-23T15:00:00Z');
	assert.equal(asOfDate({}, now), '2026-12-23');
	assert.equal(asOfDate({ YOOF_AS_OF: '2027-06-01' }, now), '2026-12-23', 'YOOF_AS_OF ignored on production');
	assert.equal(asOfDate({ PUBLIC_PREVIEW_DRAFTS: '1' }, now), PREVIEW_THROUGH, 'preview holds at PREVIEW_THROUGH');
	assert.ok(PREVIEW_THROUGH >= LAUNCH, 'PREVIEW_THROUGH is on or after LAUNCH');
	assert.equal(asOfDate({ PUBLIC_PREVIEW_DRAFTS: '0', YOOF_AS_OF: '2027-06-01' }, now), '2026-12-23', 'flag must be exactly 1');
	assert.equal(asOfDate({ PUBLIC_PREVIEW_DRAFTS: '1', YOOF_AS_OF: '2027-02-03' }, now), '2027-02-03');
	assert.equal(asOfDate({ PUBLIC_PREVIEW_DRAFTS: '1' }, new Date('2027-03-10T15:00:00Z')), '2027-03-10');
});

test('published() drops every future day (failure path: a future item injected is not returned)', () => {
	const items = [
		{ date: '2027-01-02', slug: 'b' },
		{ date: '2027-01-01', slug: 'a' },
		{ date: '2027-01-03', slug: 'future' },
		{ date: 'bad', slug: 'x' },
	];
	assert.deepEqual(
		published(items, '2027-01-02').map((h) => h.slug),
		['a', 'b'],
	);
	assert.equal(published(items, '2026-12-31').length, 0);
});

const DIST = path.resolve('dist');
const honorees = readHonorees();

test('production shows exactly the approved pages, before their day too; previews show all and ignore the list', () => {
	assert.equal(shownHonorees(honorees, {}, NOW, []).length, 0);
	assert.deepEqual(shownHonorees(honorees, {}, NOW, [DON, GLORIA]).map((h) => h.slug), ['gloria-gaither', 'don-moen']);
	// a day that has come does not open an unapproved page
	assert.deepEqual(shownHonorees(honorees, {}, new Date('2027-01-20T15:00:00Z'), [GLORIA]).map((h) => h.slug), ['gloria-gaither']);
	assert.equal(shownHonorees(honorees, PREVIEW, NOW, []).length, 31);
	assert.equal(isOpen({}, []), false);
	assert.equal(isOpen({}, [GLORIA]), true);
	assert.equal(isOpen(PREVIEW, [GLORIA]), false);
});

test('a bad approved entry stops the build', () => {
	const bad = (list, re) => assert.throws(() => shownHonorees(honorees, {}, NOW, list), re);
	bad([{ ...GLORIA, slug: 'gloria-gaithr' }], /not an honoree page/);
	bad([GLORIA, GLORIA], /listed twice/);
	bad([{ slug: 'don-moen', live: '2026-12-31' }], /no ruling/);
	bad([{ ...GLORIA, live: '2027-01-01' }], /not ahead/);
	bad([{ ...GLORIA, live: undefined }], /live date/);
	bad(['gloria-gaither'], /not an honoree page/);
	checkApproved(honorees); // the real list
});

test('calendar: every day of a month with a page, no other month', () => {
	const items = [...honorees, { slug: 'feb', date: '2027-02-01' }];
	const days = calendarDays(items, shownHonorees(honorees, {}, NOW, [DON]));
	assert.equal(days.length, 31);
	assert.ok(!days.some((h) => h.slug === 'feb'));
	assert.equal(calendarDays(items, []).length, 0);
});

test('live dates come from the approved entry, not from the honor date', () => {
	assert.equal(goLiveDate('don-moen', new Date('2027-02-10T15:00:00Z'), [DON]), '2026-12-31');
	assert.equal(goLiveDate('don-moen', NOW, []), '2026-12-31'); // preview: the build day
	assert.equal(hubLiveDate(NOW, [{ live: '2027-01-05' }, { live: '2027-01-02' }]), '2027-01-02');
});

test('words: "will be honored on" until 00:00 Eastern of the day', () => {
	const h = { date: '2027-01-05', summary: 'Jenn Johnson is honored on January 5, 2027. She is honored for "Our Father".' };
	const at = (t) => summaryOn(h, wordingDay({}, new Date(t)));
	assert.match(at('2027-01-05T04:59:00Z'), /^Jenn Johnson will be honored on January 5, 2027\. She is honored for/);
	assert.equal(at('2027-01-05T05:00:00Z'), h.summary);
	assert.equal(wordingDay({ YOOF_AS_OF: '2027-01-05' }, NOW), '2026-12-31', 'production never time-shifted');
	assert.equal(wordingDay({ ...PREVIEW, YOOF_AS_OF: '2027-01-05' }, NOW), '2027-01-05');
	// the browser's change gives exactly the words of the day
	assert.equal(turnWords(beforeDay(h.summary), [[beforeDay(h.summary), h.summary]]), h.summary);
	assert.equal(turnWords('other text', [['x y', 'z']]), 'other text');
	assert.equal(turnWords('a b', [['a', "$& $'"]]), "$& $' b");
	for (const { file } of honorees) {
		const t = fs.readFileSync(`src/content/honorees/${file}`, 'utf8').match(/^summary:.*$/m)[0];
		assert.notEqual(beforeDay(t), t, `${file}: summary has no " is honored on " to change`);
	}
});

test('hub honoree: the first one coming, then the day itself, then the latest', () => {
	const shown = [{ date: '2027-01-02' }, { date: '2027-01-04' }];
	assert.deepEqual(pickHonoree(shown, '2026-12-31'), { h: shown[0], ahead: true });
	assert.deepEqual(pickHonoree(shown, '2027-01-02'), { h: shown[0], ahead: false });
	assert.deepEqual(pickHonoree(shown, '2027-01-03'), { h: shown[0], ahead: false });
	assert.deepEqual(pickHonoree(shown, '2027-01-04'), { h: shown[1], ahead: false });
});

test('reflection: his words always show; without them, a preview shows the placeholder and production fails', () => {
	const words = { paragraphs: ['Thank you.'], signature: 'Kevin White' };
	const typed = { slug: 'x', onBehalf: { paragraphs: ['Thank you.', ' [more here] '], signature: 'Kevin White' } };
	for (const mode of ['show', 'hide']) assert.equal(reflectionFor({ slug: 'x', onBehalf: words }, {}, mode), words);
	assert.match(reflectionFor({ slug: 'x' }, PREVIEW, 'show').paragraphs[0], /^\[Kevin's personal reflection/);
	assert.throws(() => reflectionFor({ slug: 'x' }, {}, 'show'), /x has no words from Kevin/);
	assert.throws(() => reflectionFor(typed, {}, 'show'), /x has no words from Kevin/);
	for (const h of [{ slug: 'x' }, typed]) for (const env of [{}, PREVIEW]) assert.equal(reflectionFor(h, env, 'hide'), null);
});

test('reflections file: pasted words become paragraphs; a wrong, repeated or doubled heading stops the build', () => {
	const r = readReflections('intro\n## don-moen\n\nFirst "line"\nwraps.\n\nSecond.\n\n## jenn-johnson\n\n\n', honorees);
	assert.deepEqual(r, { 'don-moen': { paragraphs: ['First "line" wraps.', 'Second.'], signature: 'Kevin White, Spirit Media Publishing' } });
	assert.equal(reflectionFor({ slug: 'don-moen', onBehalf: r['don-moen'] }, {}), r['don-moen']);
	assert.throws(() => readReflections('## don-moan\n\nx', honorees), /not an honoree page/);
	assert.throws(() => readReflections('## don-moen\n\nx\n## don-moen\n', honorees), /two headings/);
	assert.throws(() => readReflections('## gloria-gaither\n\nx', honorees), /already has words/);
	// the real file: every page without words of its own has its heading ready
	const heads = fs.readFileSync('src/data/yoof-reflections.md', 'utf8').match(/^## .*$/gm).map((x) => x.slice(3));
	assert.deepEqual(heads, honorees.filter((h) => !h.hasWords).map((h) => h.slug));
	readReflections();
});

test('recommended drafts: previews only; any other build never opens the file and no draft word is in its dist', () => {
	const boom = () => { throw new Error('draft file opened'); };
	for (const env of [{}, { PUBLIC_PREVIEW_DRAFTS: '0' }, { PUBLIC_PREVIEW_DRAFTS: 'true' }]) assert.deepEqual(readDrafts(env, boom), {});
	assert.throws(() => readDrafts(PREVIEW, boom), /draft file opened/);
	// a person with only a draft still has no words: a release build stops exactly as without the file
	assert.throws(() => reflectionFor({ slug: 'ryan-ellis', onBehalf: readReflections('', honorees)['ryan-ellis'] }, {}, 'show'), /no words from Kevin/);
	const drafts = readDrafts(PREVIEW);
	for (const [slug, d] of Object.entries(drafts)) {
		assert.ok(honorees.some((h) => h.slug === slug), `${slug} is not a page`);
		assert.ok(d.paragraphs.length && !d.paragraphs.some((p) => /[[\]]/.test(p)), `${slug}: prompt inside the copy`);
	}
	// the built site
	if (!fs.existsSync('dist')) return;
	const words = (t) => t.replace(/<[^>]*>/g, ' ').replace(/&#39;|&#x27;|&apos;|’/g, "'").replace(/&quot;|&#34;|[“”]/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
	const approvedText = words(fs.readFileSync('src/data/yoof-reflections.md', 'utf8'));
	const has = readReflections();
	const pages = fs.globSync('dist/**/*.{html,txt,xml,json,js,mjs}').filter((f) => fs.statSync(f).isFile());
	const preview = isPreview(process.env);
	const needles = Object.entries(drafts).flatMap(([slug, d]) => [...d.paragraphs, ...d.prompts].map((p) => [slug, words(p)]));
	if (preview) {
		for (const [slug, p] of needles) {
			const f = `dist${BASE}${slug}/index.html`;
			if (fs.existsSync(f)) assert.equal(words(fs.readFileSync(f, 'utf8')).includes(p), !has[slug] || approvedText.includes(p), `${slug}: ${p.slice(0, 40)}`);
		}
		return;
	}
	for (const f of pages) {
		const raw = fs.readFileSync(f, 'utf8');
		assert.ok(!raw.includes('Recommended draft for Kevin'), `${f}: draft label`);
		const t = words(raw);
		for (const [slug, p] of needles) if (!approvedText.includes(p)) assert.ok(!t.includes(p), `${f}: draft for ${slug}`);
	}
});

test('files around the pages: closed = as before the campaign, open = approved pages only, preview = redirects off', () => {
	const src = (f) => fs.readFileSync(`public/${f}`, 'utf8');
	const run = (env, approved) => {
		const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yoof-'));
		fs.mkdirSync(path.join(d, BASE, 'nominate'), { recursive: true });
		for (const f of ['_redirects', '_headers', 'llms.txt', 'llms-full.txt']) fs.writeFileSync(path.join(d, f), src(f));
		const state = applyRelease(d, { env, approved, now: NOW, honorees });
		const read = (f) => fs.readFileSync(path.join(d, f), 'utf8');
		const out = { state, pages: fs.existsSync(path.join(d, BASE)), redirects: read('_redirects'), headers: read('_headers'), llms: read('llms.txt'), full: read('llms-full.txt') };
		fs.rmSync(d, { recursive: true });
		return out;
	};
	const closed = run({}, []);
	assert.equal(closed.state, 'closed');
	assert.equal(closed.pages, false);
	assert.equal(closed.redirects, src('_redirects'));
	assert.equal(closed.redirects.match(/^\/2027-.* \/publishing\/ 302$/gm).length, 3);
	for (const k of ['headers', 'llms', 'full']) assert.doesNotMatch(closed[k], /2027-the-year/);
	const open = run({}, [GLORIA]);
	assert.equal(open.pages, true);
	assert.doesNotMatch(open.redirects, /2027-the-year/);
	assert.match(open.redirects, /^\/publish-your-book \/publish-your-new-book\/ 301$/m);
	assert.equal(open.headers, src('_headers'));
	for (const k of ['llms', 'full']) {
		assert.match(open[k], /2027-the-year-of-our-father\/gloria-gaither\/ — Gloria Gaither, honored January 1, 2027/);
		assert.doesNotMatch(open[k], /don-moen/);
	}
	assert.doesNotMatch(run(PREVIEW, []).redirects, /2027-the-year/);
});

test('sitemap: nothing while closed or on a preview; hub, nominate and approved pages when open', () => {
	const u = (p) => `https://spiritmediapublishing.com${BASE}${p}`;
	const o = (env, approved) => ({ env, approved, now: NOW, honorees });
	for (const x of [o({}, []), o(PREVIEW, [GLORIA])]) for (const p of ['', 'gloria-gaither/']) assert.equal(inSitemap(u(p), x), false);
	for (const p of ['', 'nominate/', 'gloria-gaither/']) assert.equal(inSitemap(u(p), o({}, [GLORIA])), true);
	for (const p of ['receive/', 'don-moen/', 'preview/']) assert.equal(inSitemap(u(p), o({}, [GLORIA])), false);
	assert.equal(inSitemap('https://spiritmediapublishing.com/about/', o({}, [])), true);
});

test('form routes answer 404 on the real domain until a page is approved', () => {
	const u = 'https://spiritmediapublishing.com/api/yoof-nomination';
	assert.equal(yoofApiClosed(u, []), true);
	assert.equal(yoofApiClosed(u, [GLORIA]), false);
	assert.equal(yoofApiClosed('https://yoof-flow.spirit-media-publishing.pages.dev/api/yoof-nomination', []), false);
	assert.equal(yoofApiClosed('https://spiritmediapublishing.com/api/author-survey', []), false);
});

const built = { skip: !fs.existsSync(path.join(DIST, 'index.html')) && 'no dist/' };
const readDist = (...p) => fs.readFileSync(path.join(DIST, ...p), 'utf8');

test('built site: exactly the pages this build may show, and no link to any other', built, () => {
	const shown = new Set(shownHonorees(honorees, process.env).map((h) => h.slug));
	for (const h of honorees) assert.equal(fs.existsSync(path.join(DIST, BASE, h.slug, 'index.html')), shown.has(h.slug), h.slug);
	assert.equal(fs.existsSync(path.join(DIST, PREVIEW_INDEX_PATH, 'index.html')), isPreview(process.env), 'review index');
	const files = execFileSync('grep', ['-rlE', '2027-the-year-of-our-father', DIST, '--include=*.html', '--include=*.xml', '--include=*.txt', '--include=_*'], { encoding: 'utf8' }).trim().split('\n');
	if (!isPreview(process.env) && !APPROVED.length) {
		assert.ok(!fs.existsSync(path.join(DIST, BASE)), 'a 2027 folder in a closed production build');
		assert.deepEqual(files.map((f) => path.relative(DIST, f)).filter((f) => !f.endsWith('_redirects')), [], 'files that mention the campaign');
		return;
	}
	for (const f of files.filter((x) => !path.basename(x).startsWith('_')))
		for (const [, slug] of fs.readFileSync(f, 'utf8').matchAll(/2027-the-year-of-our-father\/([a-z][a-z-]*)\//g))
			assert.ok(shown.has(slug) || ['nominate', 'receive', 'preview'].includes(slug), `${path.relative(DIST, f)} links ${slug}`);
	const hub = readDist(BASE, 'index.html');
	for (const h of honorees) assert.ok(hub.includes(h.name), `hub does not name ${h.name}`);
	const today = wordingDay(process.env);
	for (const h of honorees.filter((x) => shown.has(x.slug))) {
		const t = readDist(BASE, h.slug, 'index.html');
		assert.equal(/name="robots" content="noindex/.test(t), isPreview(process.env), `${h.slug}: noindex`);
		assert.equal(t.includes('Preview for Kevin'), isPreview(process.env), `${h.slug}: preview bar`);
		if (!isPreview(process.env)) assert.doesNotMatch(t, /personal reflection goes here/, h.slug);
		const claims = t.replace(/<script[^>]*id="day-turn".*?<\/script>/s, '');
		assert.equal(/ will be honored on /.test(claims), h.date > today, `${h.slug}: words`);
		assert.equal(/ is honored on /.test(claims), h.date <= today, `${h.slug}: claims a day that has not come`);
	}
});

test('nomination validator refuses bad input and accepts a complete one', () => {
	const good = {
		nominee: 'A Songwriter',
		songs: 'A Song',
		line: 'one line',
		link: 'https://www.youtube.com/watch?v=V4RGpOWr1qs',
		why: 'because',
		name: 'Test Nominator',
		email: 'Test@Example.com',
	};
	assert.equal(validate(good).values.email, 'test@example.com');
	assert.match(validate({ ...good, email: 'nope' }).error, /valid email/);
	assert.match(validate({ ...good, link: 'not a link' }).error, /full link/);
	assert.match(validate({ ...good, nominee: '' }).error, /Please add/);
	assert.match(validate({ ...good, why: 'x'.repeat(2001) }).error, /too long/);
	assert.match(validate({}).error, /Please add/);
});
