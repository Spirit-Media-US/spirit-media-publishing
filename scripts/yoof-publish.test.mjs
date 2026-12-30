// BUILD-CHECK: tool-inventory.py "nomination form turnstile" + "scheduled rebuild production daily" + scripts/*.test.mjs read
// NEAREST: scripts/do-not-publish.test.mjs (reads the BUILT dist/ to prove pages are absent)
// NOT-REUSED-BECAUSE: that test checks one fixed do-not-publish list; this checks a DATE rule (future honorees never
//   built) and the nomination validator, which no existing test covers
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 5)
//
// node --test scripts/yoof-publish.test.mjs — 2027 The Year of Our Father daily publish (src/lib/yoof.mjs):
//  1. the rule: as-of day is US Eastern; production ignores the preview flag + YOOF_AS_OF; published() drops future days.
//  2. the BUILT site (dist/): every honoree in src/content/honorees is built IFF its date <= this build's as-of day, and
//     the hub links no future honoree. Runs inside `npm run build` after astro build, so every build proves it.
//  3. the nomination validator (functions/api/yoof-nomination.js) refuses missing/invalid input.
// Failure paths are asserted (a future item must be dropped, a bad body must be refused).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { asOfDate, BASE, easternToday, LAUNCH, PREVIEW_INDEX_PATH, PREVIEW_THROUGH, published } from '../src/lib/yoof.mjs';
import { validate } from '../functions/api/yoof-nomination.js';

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
const SRC = path.resolve('src/content/honorees');
const honorees = fs
	.readdirSync(SRC)
	.filter((f) => f.endsWith('.md'))
	.map((f) => {
		const t = fs.readFileSync(path.join(SRC, f), 'utf8');
		return { file: f, date: t.match(/^date:\s*"?(\d{4}-\d{2}-\d{2})"?/m)?.[1], slug: t.match(/^slug:\s*"?([a-z0-9-]+)"?/m)?.[1] };
	});

test('the real honoree files: production before launch builds NONE; preview shows every day through PREVIEW_THROUGH', () => {
	const now = new Date('2026-12-23T15:00:00Z');
	const prod = asOfDate({ YOOF_AS_OF: '2027-12-31' }, now);
	assert.equal(published(honorees, prod).length, 0, `production as of ${prod} would publish a future honoree`);
	// Production on Jan 5 publishes exactly Days 1-5, never Day 6+.
	const jan5 = asOfDate({}, new Date('2027-01-05T17:00:00Z'));
	assert.ok(published(honorees, jan5).every((h) => h.date <= '2027-01-05'));
	assert.equal(published(honorees, jan5).length, honorees.filter((h) => h.date <= '2027-01-05').length);
	const prev = asOfDate({ PUBLIC_PREVIEW_DRAFTS: '1' }, now);
	assert.equal(published(honorees, prev).length, honorees.filter((h) => h.date <= PREVIEW_THROUGH).length);
});

test('Kevin review index exists IFF this is a preview build, and is noindex', { skip: !fs.existsSync(path.join(DIST, 'index.html')) && 'no dist/' }, () => {
	const f = path.join(DIST, PREVIEW_INDEX_PATH, 'index.html');
	if (process.env.PUBLIC_PREVIEW_DRAFTS === '1') {
		assert.ok(fs.existsSync(f), 'preview index missing on a preview build');
		const t = fs.readFileSync(f, 'utf8');
		assert.match(t, /<meta name="robots" content="noindex, nofollow"/);
		const asOf = asOfDate(process.env);
		for (const h of honorees.filter((x) => x.date <= asOf)) assert.ok(t.includes(`${BASE}${h.slug}/`), `index misses ${h.slug}`);
	} else assert.ok(!fs.existsSync(f), 'preview index was built on a PRODUCTION build');
});

test('built site: an honoree page exists IFF its date is on or before this build\'s as-of day', { skip: !fs.existsSync(path.join(DIST, 'index.html')) && 'no dist/' }, () => {
	const asOf = asOfDate(process.env);
	const hub = fs.readFileSync(path.join(DIST, BASE, 'index.html'), 'utf8');
	// the request page's name list (data-names, pm2027 Jan 1 proof 19:27Z) holds no later day's honoree either
	const recvFile = path.join(DIST, BASE, 'receive', 'index.html');
	const recv = fs.existsSync(recvFile) ? fs.readFileSync(recvFile, 'utf8') : '';
	assert.ok(honorees.length > 0, 'no honoree files');
	for (const h of honorees) {
		assert.ok(h.date && h.slug, `${h.file}: date/slug unreadable`);
		const built = fs.existsSync(path.join(DIST, BASE, h.slug, 'index.html'));
		const linked = hub.includes(`${BASE}${h.slug}/`);
		if (h.date <= asOf) assert.ok(built, `${h.slug} (${h.date}) should be built as of ${asOf}`);
		else {
			assert.ok(!built, `FUTURE honoree ${h.slug} (${h.date}) was built as of ${asOf}`);
			assert.ok(!linked, `hub links FUTURE honoree ${h.slug} (${h.date}) as of ${asOf}`);
			assert.ok(!recv.includes(h.slug), `request page names FUTURE honoree ${h.slug} (${h.date}) as of ${asOf}`);
		}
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
