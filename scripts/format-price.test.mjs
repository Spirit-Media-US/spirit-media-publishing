// format-price.test.mjs — the page, the order form and the server give ONE price for an eBook (Kevin L5633 prices).
// BUILD-CHECK: the store tests cover the payment engine, never the word-count price shown on the page or form.
// NEAREST: scripts/store-webhook.test.mjs (same node:test pattern).
// NOT-REUSED-BECAUSE: this one also reads the BUILT page, so its page tests need dist/.
import { register } from 'tsx/esm/api';

register(); // the intake imports its JSON without an attribute, as store-checkout.test.mjs explains
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
	AUDIO_DOORS,
	agreementLive,
	agreementReady,
	orderLines,
	priceRows,
	psPrice,
	publicPricing,
} from '../src/lib/format-price.js';

const { psSelfServe } = await import('../functions/api/author-survey.js');
const P = JSON.parse(
	readFileSync(new URL('../src/data/publishing-service-pricing.json', import.meta.url)),
);
// Written by hand from Kevin's words, NOT computed: a wrong price file or a wrong rule must fail here.
const EXPECT = [
	[1, 149],
	[25000, 149],
	[25001, 199],
	[50000, 199],
	[50001, 249],
	[100000, 249],
	[100001, 299],
	[125000, 299],
	[125001, 349],
	[150001, 399],
	[200000, 449],
];
const ORDERABLE = [
	'audiobook-ai-voice',
	'audiobook-human-voice',
	'ebook',
	'ebook-audiobook',
	'ebook-audiobook-human',
	'ebook-picture',
	'ebook-picture-audiobook',
	'ebook-picture-audiobook-human',
];
// words, audiobook, eBook + audiobook (Kevin L6000; the same list as the signing side)
const AUDIO = [
	[1, 199, 348],
	[13000, 199, 348],
	[14000, 210, 359],
	[50000, 750, 949],
	[50001, 755, 1004],
	[100000, 1000, 1249],
	[120000, 1100, 1399],
];
// human narrator (Kevin note 249: $750 minimum, 50,000 words = $1,500): words, audiobook, eBook + audiobook
const HUMAN = [
	[1, 750, 899],
	[25000, 750, 899],
	[25001, 780, 979],
	[50000, 1500, 1699],
	[50001, 1530, 1779],
	[100000, 3000, 3249],
];
const server = (words, type = 'text') => {
	const f = {
		r1: 'yes',
		r2: 'yes',
		r3: 'yes',
		r4: 'yes',
		book_status: 'smp',
		has_ebook: 'no',
		book_type: type,
		words: String(words),
		name: 'A',
		email: 'a@example.com',
		book_title: 'T',
	};
	const fd = new FormData();
	fd.append('addons', 'Accessible eBook');
	return psSelfServe((k) => f[k] || '', fd, { prod: true, P }).payload?.total_usd;
};
const PAGE = new URL('../dist/additional-formats/index.html', import.meta.url);
const html = existsSync(PAGE) ? readFileSync(PAGE, 'utf8') : '';
const skip = !html && 'no dist/ yet';
const unesc = (s) =>
	s
		.replace(/&quot;|&#34;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');

test('server and browser data: approved price at every band edge, above 100,000 words, picture book', () => {
	const pub = publicPricing(P);
	for (const [w, d] of EXPECT) {
		assert.equal(psPrice(pub, 'ebook', w), d * 100, `browser ${w}`);
		assert.equal(server(w), d, `server ${w}`);
	}
	for (const w of [1, 900, 60000]) {
		assert.equal(psPrice(pub, 'ebook-picture', w), 19900);
		assert.equal(server(w, 'picture'), 199);
	}
});

test('built page: the price builder and form carry those same prices and nothing unpriced', { skip }, () => {
	for (const id of ['fo-root']) {
		const tag = html.match(new RegExp(`<div[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
		const data = JSON.parse(unesc(tag.match(/data-pricing="([^"]*)"/)?.[1] ?? 'null'));
		assert.ok(data, `${id} is on the page with its prices`);
		assert.deepEqual(Object.keys(data.doors).sort(), ORDERABLE, id);
		for (const [w, d] of EXPECT) assert.equal(psPrice(data, 'ebook', w), d * 100, `${id} ${w}`);
		assert.equal(psPrice(data, 'ebook-picture', 1), 19900, id);
	}
});

test('built page: every visible FAQ answer is the structured-data answer', { skip }, () => {
	const faq = [
		...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs),
	]
		.map((m) => JSON.parse(m[1]))
		.find((j) => j['@type'] === 'FAQPage');
	const body = unesc(html.replace(/<script.*?<\/script>/gs, ''));
	assert.ok(faq.mainEntity.length > 0);
	for (const q of faq.mainEntity)
		assert.ok(body.includes(q.name) && body.includes(q.acceptedAnswer.text), q.name);
});

test('audiobook and both formats: one price in the file, the browser data and the order lines', () => {
	const pub = publicPricing(P);
	assert.deepEqual(Object.keys(pub.doors).sort(), ORDERABLE);
	for (const data of [P, JSON.parse(JSON.stringify(pub))])
		for (const [w, audio, both] of AUDIO) {
			assert.equal(psPrice(data, 'audiobook-ai-voice', w), audio * 100, `audiobook ${w}`);
			assert.equal(psPrice(data, 'ebook-audiobook', w), both * 100, `both ${w}`);
			const l = orderLines(data, 'both', false, w);
			assert.deepEqual([l.door, l.total], ['ebook-audiobook', both * 100]);
			assert.deepEqual(l.rows, [
				['eBook', (both - audio) * 100],
				['Audiobook', audio * 100],
			]);
			assert.equal(orderLines(data, 'audiobook', true, w).total, audio * 100);
		}
	assert.equal(orderLines(P, 'both', true, 1200).total, 39800);
	assert.equal(orderLines(P, 'both', true, 1200).door, 'ebook-picture-audiobook');
	assert.equal(orderLines(P, 'ebook', true, 0).total, 19900, 'a picture eBook needs no word count');
	for (const [f, pic] of [
		['both', true],
		['both', false],
		['audiobook', true],
		['ebook', false],
		['', false],
	])
		assert.equal(orderLines(P, f, pic, 0).total, null, `${f}: no words, no price`);
	assert.deepEqual(
		priceRows(P, 'audiobook-ai-voice').map((x) => [x.label, x.cents / 100]),
		[
			['Up to 13,000 words', 199],
			['25,000 words', 375],
			['50,000 words', 750],
			['75,000 words', 875],
			['100,000 words', 1000],
		],
	);
});

test('human narrator: the price at every edge, both = the sum, the computer voice unchanged', () => {
	const pub = JSON.parse(JSON.stringify(publicPricing(P)));
	for (const data of [P, pub])
		for (const [w, audio, both] of HUMAN) {
			const one = orderLines(data, 'audiobook', false, w, 'human');
			assert.deepEqual([one.door, one.total], ['audiobook-human-voice', audio * 100], `${w}`);
			const l = orderLines(data, 'both', false, w, 'human');
			assert.deepEqual([l.door, l.total], ['ebook-audiobook-human', both * 100], `both ${w}`);
			assert.equal(psPrice(data, l.door, w), l.total);
			assert.deepEqual(l.rows, [
				['eBook', (both - audio) * 100],
				['Audiobook', audio * 100],
			]);
		}
	const pic = orderLines(P, 'both', true, 1200, 'human');
	assert.deepEqual([pic.door, pic.total], ['ebook-picture-audiobook-human', 94900]);
	assert.deepEqual(orderLines(P, 'both', false, 40000, 'computer'), orderLines(P, 'both', false, 40000));
	assert.equal(orderLines(P, 'ebook', false, 40000, 'human').total, 19900, 'an eBook has no voice');
	assert.equal(orderLines(P, 'audiobook', false, 0, 'human').total, null, 'no words, no price');
	for (const v of ['robot', '', 'toString'])
		for (const f of ['audiobook', 'both'])
			assert.equal(orderLines(P, f, false, 40000, v).total, null, `unknown voice ${v}`);
	assert.deepEqual(
		priceRows(P, AUDIO_DOORS.human).map((x) => [x.label, x.cents / 100]),
		[
			['Up to 25,000 words', 750],
			['50,000 words', 1500],
			['75,000 words', 2250],
			['100,000 words', 3000],
		],
	);
});

test('human narrator: its own agreement switch, not opened by the computer voice', () => {
	const human = ['audiobook-human-voice', 'ebook-audiobook-human', 'ebook-picture-audiobook-human'];
	const live = structuredClone(P);
	for (const a of ['audiobook', 'ebook-audiobook']) live.agreements[a] = { smp: true, new_author: true };
	for (const a of ['audiobook-human', 'ebook-audiobook-human']) live.agreements[a] = { smp: false, new_author: false };
	for (const d of human) {
		assert.equal(agreementLive(live, d), false, d);
		for (const s of ['smp', 'self']) assert.equal(agreementReady(live, d, s), false, `${d} ${s}`);
	}
	live.agreements['audiobook-human'].smp = true;
	assert.equal(agreementLive(live, 'audiobook-human-voice'), true);
	assert.equal(agreementLive(live, 'ebook-audiobook-human'), false);
});

test('failure path: no words, an unpriced audiobook and an unapproved door give no price', () => {
	assert.equal(psPrice(P, 'ebook', 0), null);
	for (const w of [0, -5, Number.NaN]) assert.equal(psPrice(P, 'audiobook-ai-voice', w), null);
	assert.equal(psPrice(P, 'audiobook-own-voice', 9000), null);
	const bad = structuredClone(P);
	bad.doors.ebook.approved = false;
	assert.equal(publicPricing(bad).doors.ebook, undefined);
	assert.equal(publicPricing(bad).doors['ebook-audiobook'], undefined, 'both needs both parts');
});
