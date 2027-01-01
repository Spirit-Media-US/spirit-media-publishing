// node --test scripts/store-webhook.test.mjs — SMP /store-webhook, MOVED from FHB functions/print-webhook.ts with its
// tests (FHB scripts/window-confirmations.test.mjs: one-store subjects, Contact-us Reply-To, the 7-line signature, the
// eBook link, the RIAB gift receipt). Map smp-store-one-home-v1 §4 moves 1+2 (Kevin 2026-11-20 ~18:51Z).
// BUILD-CHECK: searched store webhook test, window confirmations (tool-inventory.py) + ls scripts/ in FHB and SMP
// NEAREST: FHB scripts/window-confirmations.test.mjs (its webhook tests are ported here verbatim in substance)
// NOT-REUSED-BECAUSE: those tests import FHB's endpoint; the endpoint MOVED to SMP, so its tests move with it.
// APPROVED-BY: Kevin 2026-11-20 ~18:51Z "2 this needs to be moved. You are inheriting OLD instead of making it new" (brief jobs/smp-store-one-home-brief.md)
// NEW here: DUPLICATE SAFETY. During the switch Stripe sends every event to BOTH this endpoint and FHB /print-webhook;
// the fake Stripe below implements Stripe's idempotency rules (same key + same body = replay; same key + other body =
// 400 idempotency_error; same key while the first is in flight = 409), and the tests prove exactly ONE set of emails.
// No real Stripe, Mailgun or card is touched.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
const {
	buyerBrand,
	CLAIM_BY,
	claimKey,
	claimSession,
	NOTIFY_FROM,
	SIGNATURE,
	onRequestPost: webhook,
} = await import('../functions/store-webhook.ts');
const { verifyEbookLink, windowOrigin } = await import('../src/lib/ebookLink.ts');
const bookSkus = (await import('../src/store-engine/data/book-skus.json')).default;
const { EBOOK_SKUS, ebookCheckoutForm, ebookForBook, ebookOnSale, familyOf, storeTagErrors, storeTags } = await import('../src/store-engine/lib/storeEngine.ts');

const secret = 'whsec_test';
const FHB_BY = 'fhb-print-webhook'; // what FHB /print-webhook writes when it claims (the same claimSession, ported back)

// ---- a fake Stripe with Stripe's idempotency semantics + a Mailgun recorder ------------------------------------------
// holdKey: the first request on that Idempotency-Key stays IN FLIGHT until a second one on it has been refused (409).
// An event, not a delay: a fixed 15 ms was shorter than a busy build server's pause (2 failed builds, 2026-12-26).
function fakeStripe({ holdKey = null } = {}) {
	let contended;
	const second = new Promise((r) => (contended = r));
	const sessions = {}; // sid -> metadata
	const idem = new Map(); // key -> { body, done, status, json }
	const mail = [];
	const calls = [];
	const handle = async (url, init = {}) => {
		const u = String(url);
		if (u.includes('mailgun')) {
			mail.push(Object.fromEntries(init.body));
			return new Response('{}', { status: 200 });
		}
		const m = /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/([^/?]+)/.exec(u);
		if (!m) throw new Error(`unexpected fetch ${u}`);
		const sid = decodeURIComponent(m[1]);
		calls.push(`${init.method ?? 'GET'} ${sid}`);
		sessions[sid] ??= {};
		if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ id: sid, metadata: { ...sessions[sid] } }));
		const body = String(init.body);
		const key = init.headers?.['Idempotency-Key'];
		if (key) {
			const prior = idem.get(key);
			if (prior && !prior.done) {
				contended();
				return new Response(JSON.stringify({ error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } }), { status: 409 });
			}
			if (prior && prior.body !== body)
				return new Response(JSON.stringify({ error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } }), { status: 400 });
			if (prior) return new Response(prior.json, { status: prior.status, headers: { 'idempotent-replayed': 'true' } });
			idem.set(key, { body, done: false });
		}
		if (key && key === holdKey) await second;
		for (const [k, v] of new URLSearchParams(body)) {
			const mk = /^metadata\[(.+)\]$/.exec(k);
			if (mk) sessions[sid][mk[1]] = v;
		}
		const json = JSON.stringify({ id: sid, metadata: { ...sessions[sid] } });
		if (key) idem.set(key, { body, done: true, status: 200, json });
		return new Response(json, { status: 200 });
	};
	return { sessions, idem, mail, calls, handle };
}

function signed(event) {
	const raw = JSON.stringify(event);
	const t = Math.floor(Date.now() / 1000);
	const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
	return new Request('https://spiritmediapublishing.com/store-webhook', { method: 'POST', body: raw, headers: { 'stripe-signature': `t=${t},v1=${v1}` } });
}
const ENV = { STRIPE_STORE_WEBHOOK_SECRET: secret, STRIPE_STORE_SECRET_KEY: 'rk_test_stub', MAILGUN_API_KEY: 'k', PRINT_ORDER_NOTIFY_TO: 'orders@test' };
function printEvent(metadata, { email = 'buyer@test', amount = 3198, kind = 'dvc_print', id = 'cs_test_window000001', name, created } = {}) {
	return {
		type: 'checkout.session.completed',
		data: { object: { id, created, amount_total: amount, currency: 'usd', customer_details: { email, name, phone: '+15555550123' },
			metadata: { kind, total: '2', pct_off: '0', offer: 'none', breakdown: 'moms-pb:2', ...metadata },
			collected_information: { shipping_details: { name: name ?? 'Ann Reader', address: { line1: '1 Main St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } } } },
	};
}
async function run(event, { env = ENV, stripe = fakeStripe() } = {}) {
	const real = globalThis.fetch;
	globalThis.fetch = stripe.handle;
	try {
		const res = await webhook({ request: signed(event), env });
		return { status: res.status, sent: stripe.mail, stripe };
	} finally {
		globalThis.fetch = real;
	}
}
export async function confirm(metadata, opts = {}) {
	const r = await run(printEvent(metadata, opts));
	const email = opts.email ?? 'buyer@test';
	return { status: r.status, kevin: r.sent.find((m) => m.to === 'orders@test'), buyer: r.sent.find((m) => m.to === email), sent: r.sent, stripe: r.stripe };
}

// ---- ONE STORE (Kevin 2026-11-20 ~16:07Z "the store is NOW Spirit Media Publishing whether it is FHB or not") ----
test('one store: FHB-window AND SMP-window orders both -> Spirit Media Publishing subject, no window line', async () => {
	const fhb = await confirm({ site: 'fhb', window: 'fhb', family: 'bible' });
	assert.equal(fhb.status, 200);
	const smp = await confirm({ site: 'smp', window: 'smp', family: 'smp_book' });
	const riab = await confirm({});
	for (const r of [fhb, smp, riab]) {
		assert.equal(r.buyer.subject, 'Your Spirit Media Publishing order — $31.98');
		assert.ok(r.buyer.text.endsWith(`straight to us — please include your order reference above.\n\n${SIGNATURE}\n`), 'no window line');
		assert.doesNotMatch(`${r.buyer.subject}\n${r.buyer.text.split('What you ordered:')[0]}`, /Father.s Heart Bible/, 'FHB never named as the seller');
	}
	assert.equal(fhb.buyer.text, smp.buyer.text, 'same body from both windows');
});

test('item 8: a session from before the tags is branded by its site (smp/vaneure -> SMP; fhb or none -> FHB)', () => {
	assert.equal(buyerBrand({ site: 'smp' }, '$1').window, 'smp');
	assert.equal(buyerBrand({ site: 'vaneure' }, '$1').window, 'smp');
	assert.equal(buyerBrand({ site: 'fhb' }, '$1').window, 'fhb');
	assert.equal(buyerBrand({}, '$1').window, 'fhb');
	assert.equal(buyerBrand({ site: 'smp', window: 'fhb' }, '$1').window, 'fhb', 'the window tag wins');
});

test('item 9: buyer emails Reply-To hello@; Kevin’s notice (his inbox, Reply-To the buyer, SMP heading, shop window line)', async () => {
	const r = await confirm({ site: 'fhb', window: 'fhb', family: 'bible' });
	assert.equal(r.buyer['h:Reply-To'], 'hello@spiritmediapublishing.com');
	assert.equal(r.kevin['h:Reply-To'], 'buyer@test');
	assert.match(r.kevin.subject, /^📚 Print order — 2 copies · \$31\.98$/);
	assert.ok(r.kevin.text.startsWith('New print order — Spirit Media Publishing\n\nShop window: fathersheartbible.com\n'));
	const smp = await confirm({ site: 'vaneure', window: 'smp', family: 'book' });
	assert.ok(smp.kevin.text.startsWith('New print order — Spirit Media Publishing\n\nShop window: spiritmediapublishing.com\n'));
	const e = await confirm({ site: 'fhb', window: 'fhb', family: 'bible_ebook' }, { kind: 'ebook_direct', amount: 749, id: 'cs_test_bibleEbook0001' });
	assert.equal(e.buyer['h:Reply-To'], 'hello@spiritmediapublishing.com');
	assert.equal(e.buyer.subject, 'Your eBook — Father’s Heart Bible', 'product named, not the store');
	assert.match(e.buyer.text, /https:\/\/fathersheartbible\.com\/ebook-download\?s=cs_test_bibleEbook0001\n/, 'the Bible eBook keeps its session link (FHB forwards to SMP)');
	assert.equal(e.kevin['h:Reply-To'], 'buyer@test');
});

// Kevin's CORPORATE signature (L3292 2026-11-28; templates/kevin-signature-corporate.txt), on every buyer email.
const SEVEN = [
	'Spirit Media Publishing', 'Tel. 1-888-800-3744', 'kevin@spiritmediapublishing.com',
	'', "Spirit Media Publishing publishes Christian books and the Father's Heart Bible™ in Divine Voice™ Color. We deliver them through The Believer's Library: one app for every believer worldwide providing free Bibles and access to all Christian books.",
	'', 'spiritmediapublishing.com', 'fathersheartbible.com', 'thebelieverslibrary.com',
];
const endsWithSeven = (text) => text.trimEnd().split('\n').slice(-SEVEN.length).join('\n') === SEVEN.join('\n');
test('item 10: every order email is From "SMP Orders"; every buyer email ends with the identity footer (Kevin 2026-11-24)', async () => {
	assert.equal(NOTIFY_FROM, 'SMP Orders <orders@send.spiritmediapublishing.com>');
	const all = [
		await confirm({ site: 'fhb', window: 'fhb', family: 'bible' }),
		await confirm({ site: 'smp', window: 'smp', family: 'smp_book' }),
		await confirm({ site: 'fhb', window: 'fhb', family: 'bible_ebook' }, { kind: 'ebook_direct', amount: 749 }),
	];
	for (const r of all) {
		for (const m of [r.buyer, r.kevin]) assert.match(m.from, /^SMP Orders </, `${m.subject}: From name`);
		assert.ok(endsWithSeven(r.buyer.text), `${r.buyer.subject}: signature`);
		assert.ok(r.buyer.html.includes('Tel. 1-888-800-3744<br>kevin@spiritmediapublishing.com'), `${r.buyer.subject}: html part too`);
		assert.equal(r.buyer.text.split('Tel. 1-888-800-3744').length, 2, 'the signature once');
	}
	assert.equal(endsWithSeven('Thanks\n\nSpirit Media Publishing\n'), false, 'the check rejects a partial signature');
});

test('Ingram lines: a book SKU prints its ISBN line; a Bible SKU and a signed (AUTOGRAPHED) key never do', async () => {
	const skus = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).skus;
	const bookSku = Object.keys(skus).find((k) => k.startsWith('raised-in-a-barn-hb'));
	assert.ok(bookSku, 'RIAB hardback is in the registry');
	const r = await confirm({ site: 'vaneure', window: 'smp', brand: 'riab', breakdown: `${bookSku}:1,Raised-in-a-Barn-Hardback-AUTOGRAPHED-by-Van-Eure:2` });
	assert.match(r.kevin.text, /Ingram order lines \(non-Bible books\):\n {2}ISBN \d{13} × 1 /);
	assert.equal((r.kevin.text.match(/ {2}ISBN /g) ?? []).length, 1, 'the signed copies are listed, never sent to Ingram');
	assert.match(r.kevin.text, /2 × Raised-in-a-Barn-Hardback-AUTOGRAPHED-by-Van-Eure/);
	const bible = await confirm({ site: 'fhb', window: 'fhb', family: 'bible' });
	assert.doesNotMatch(bible.kevin.text, /Ingram order lines/);
	assert.match(bible.buyer.text, /2 × Mom’s Bible — Divine Voice Color, Paperback/);
});

// ---- RIAB GIFT (Kevin 2026-11-20 ~16:15Z "Each order with donation receives 2 emails ...") — FHB 31554c93 logic ----
const GIFT_META = { donation_cents: '10000', designation: 'split', fee_covered: 'true', donation_fee_cover_cents: '299', donation_total_cents: '10299', donation_transfer_cents: '10000' };
const giftOrder = (meta, amount = 3198 + 10299) =>
	run(printEvent({ brand: 'riab', site: 'vaneure', window: 'smp', family: 'smp_book', total: '1', breakdown: 'raised-in-a-barn-hb:1', ...meta }, { email: 'donor@test', name: 'Ann Donor', amount, created: 1795190400, id: 'cs_test_gift00000001' }));

test('RIAB gift: an order WITH a gift sends TWO buyer emails (SMP purchase + SMC tax receipt) and the notice shows the designation', async () => {
	const r = await giftOrder(GIFT_META);
	assert.equal(r.status, 200);
	const buyer = r.sent.filter((m) => m.to === 'donor@test');
	assert.equal(buyer.length, 2, 'two separate buyer emails');
	const [purchase, receipt] = buyer;
	assert.equal(purchase.from, NOTIFY_FROM);
	assert.match(purchase.subject, /^Your Spirit Media Publishing order/);
	assert.match(purchase.text, /This includes your \$102\.99 gift to charity; Spirit Media Charities is emailing you its receipt separately\./);
	assert.doesNotMatch(purchase.text, /501\(c\)\(3\)|EIN|tax-deductible|No goods or services/);
	assert.equal(receipt.from, 'Spirit Media Charities <receipts@send.spiritmediapublishing.com>');
	assert.equal(receipt.bcc, 'orders@test');
	assert.equal(receipt.subject, 'Your gift receipt from Spirit Media Charities — $102.99');
	for (const re of [/Donor: Ann Donor/, /Date of gift: November \d+, 2026/, /Amount of gift: \$102\.99 \(your gift of \$100\.00 plus \$2\.99/, /Designation: Split 50\/50/, /Cheyenne Foundation: \$51\.50/, /Foundation of Hope: \$51\.49/, /EIN 88-4352701/, /501\(c\)\(3\)/, /No goods or services were provided in exchange for this gift/, /100% of the amount Spirit Media Charities receives goes to the charity you choose/])
		assert.match(receipt.text, re);
	assert.doesNotMatch(`${receipt.subject}\n${receipt.text}`, /Father|FHB/);
	const notice = r.sent.find((m) => m.to === 'orders@test');
	assert.match(notice.text, /Designation: split = Split 50\/50/);
	assert.match(notice.text, /Transferred to Spirit Media Charities: \$100\.00/);
	assert.match(notice.text, /Books total \(Total minus the gift\): \$31\.98/);
	if (process.env.SHOW_MESSAGE) for (const m of [notice, purchase, receipt]) console.log(`\n--- to ${m.to} from ${m.from ?? ''} | ${m.subject} ---\n${m.text}`);
});

test('RIAB gift: a gift-free order sends ONE buyer email and no gift lines anywhere', async () => {
	const r = await giftOrder({}, 2999);
	const buyer = r.sent.filter((m) => m.to === 'donor@test');
	assert.equal(buyer.length, 1);
	assert.doesNotMatch(buyer[0].text, /gift to charity|Spirit Media Charities/i);
	assert.doesNotMatch(r.sent.find((m) => m.to === 'orders@test').text, /GIFT TO CHARITY/);
});

test('RIAB gift: uncovered fee and a single designation print the right charity and transfer', async () => {
	const r = await giftOrder({ donation_cents: '2500', designation: 'cf', fee_covered: 'false', donation_fee_cover_cents: '0', donation_total_cents: '2500', donation_transfer_cents: '2428' }, 5499);
	const receipt = r.sent.find((m) => m.subject?.startsWith('Your gift receipt'));
	assert.match(receipt.text, /Amount of gift: \$25\.00\n/);
	assert.match(receipt.text, /Designation: Cheyenne Foundation\n {2}Cheyenne Foundation: \$25\.00/);
	assert.match(r.sent.find((m) => m.to === 'orders@test').text, /\(fee not covered\)\nTransferred to Spirit Media Charities: \$24\.28/);
});

// ---- eBook (recorded fixture, moved from FHB) ----
const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/ebook-session-completed.json', import.meta.url), 'utf8'));
const SESSION = FIX.data.object;
const SKU = 'fixture-book-ebook';
EBOOK_SKUS[SKU] = { title: 'Fixture Book', isbn: '9790000000000', listCents: 599, bookSlug: 'fixture-book', img: null, selectUntil: null };
const deps = (first = false) => ({ enabled: true, isFirstOrder: async () => first, firstOrderPromo: async () => (first ? 'promo_WELCOME15' : null) });

test('EBOOK fixture is EXACTLY what the engine sends Stripe for its order (it cannot drift)', async () => {
	const o = FIX._order;
	const r = await ebookCheckoutForm(o, 'https://spiritmediapublishing.com/store-checkout', deps(o.firstOrder), new Date(o.now));
	assert.ok('form' in r, JSON.stringify(r));
	Object.assign(r.form, storeTags(o.site, familyOf(o.counts)));
	const meta = Object.fromEntries(Object.entries(r.form).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), String(v)]));
	assert.deepEqual(meta, SESSION.metadata);
	assert.equal(r.form.success_url, SESSION.success_url);
});

test('EBOOK WEBHOOK: with SMP’s signing secret the email carries a v2 SIGNED link on the SMP window', async () => {
	const r = await run(FIX, { env: { ...ENV, EBOOK_LINK_SECRET: 'smp_link_secret_test' } });
	assert.equal(r.status, 200);
	const buyer = r.sent.find((m) => m.to === 'buyer@example.com');
	assert.equal(buyer.subject, 'Your eBook — Fixture Book');
	const link = buyer.text.match(/https:\/\/\S+/)[0];
	assert.match(link, /^https:\/\/spiritmediapublishing\.com\/ebook-download\?s=cs_test_[^&]+&e=fixture-book-ebook&t=[A-Za-z0-9_-]{43}&v=2$/);
	const u = new URL(link);
	assert.equal(await verifyEbookLink('smp_link_secret_test', u.searchParams.get('s'), u.searchParams.get('e'), u.searchParams.get('t')), true);
	assert.ok(endsWithSeven(buyer.text));
	assert.match(r.sent.find((m) => m.to === 'orders@test').text, /eBook SKU: fixture-book-ebook · window: smp/);
	assert.equal(windowOrigin('smp'), 'https://spiritmediapublishing.com');
});

test('EBOOK WEBHOOK: no signing secret bound -> the session link (re-signed on click), never an unworkable link', async () => {
	const r = await run(FIX);
	const link = r.sent.find((m) => m.to === 'buyer@example.com').text.match(/https:\/\/\S+/)[0];
	assert.equal(link, `https://spiritmediapublishing.com/ebook-download?s=${SESSION.id}`);
	const bad = await run({ ...FIX, data: { object: { ...SESSION, id: 'cs_bad' } } });
	assert.equal(bad.status, 500, 'a malformed session is never emailed a link');
	assert.equal(bad.sent.filter((m) => m.to === 'buyer@example.com').length, 0);
});

// ---- DUPLICATE SAFETY: old FHB endpoint + new SMP endpoint both receive the event --------------------------------------
test('DUPLICATE-SAFE: the same event delivered to BOTH endpoints at once sends exactly one set of emails (either wins)', async () => {
	for (const fhbFirst of [false, true]) {
		const sid = fhbFirst ? 'cs_test_dup000000001b' : 'cs_test_dup000000001a';
		const stripe = fakeStripe({ holdKey: claimKey(sid) });
		const ev = printEvent({ site: 'fhb', window: 'fhb', family: 'bible' }, { id: sid });
		const real = globalThis.fetch;
		globalThis.fetch = stripe.handle;
		try {
			// FHB's endpoint runs the identical claim under its own name (FHB functions/print-webhook.ts claimSession)
			// deterministic interleaving: the second endpoint starts its claim while the first one's is IN FLIGHT
			const inFlight = async () => {
				while (!stripe.idem.has(claimKey(sid))) await new Promise((r) => setTimeout(r, 1));
			};
			const fhbClaim = async () => {
				if (!fhbFirst) await inFlight();
				return claimSession('rk_fhb_stub', sid, FHB_BY);
			};
			const smpRun = async () => {
				if (fhbFirst) await inFlight();
				return webhook({ request: signed(ev), env: ENV });
			};
			const [smp, fhb] = await Promise.all([smpRun(), fhbClaim()]);
			const winners = [smp.status === 200 && stripe.mail.length === 2, fhb === 'ours'].filter(Boolean).length;
			assert.equal(winners, 1, `exactly one endpoint owns the session (fhbFirst=${fhbFirst})`);
			if (fhbFirst) {
				assert.equal(smp.status, 503, 'SMP lost while FHB was in flight: Stripe is asked to redeliver, nothing sent');
				assert.equal(stripe.mail.length, 0);
				stripe.sessions[sid].notified_at = '2026-11-20T00:00:00Z'; // FHB sent its two emails and stamped the session
				assert.equal((await webhook({ request: signed(ev), env: ENV })).status, 200, 'the redelivery is acknowledged');
				assert.equal(stripe.mail.length, 0, 'and still sends nothing');
				assert.equal(stripe.sessions[sid].notify_claim, FHB_BY);
			} else {
				assert.equal(fhb, 'retry', 'FHB, in flight behind SMP, is told to retry (409), never to send');
				assert.equal(stripe.mail.length, 2, 'one notice + one buyer email');
				assert.equal(await claimSession('rk_fhb_stub', sid, FHB_BY), 'done', 'FHB redelivery: already notified');
				assert.equal(stripe.sessions[sid].notify_claim, CLAIM_BY);
				assert.ok(stripe.sessions[sid].notified_at, 'stamped for the reconciler');
			}
		} finally {
			globalThis.fetch = real;
		}
	}
});

test('DUPLICATE-SAFE: FHB claimed first -> SMP acknowledges and sends NOTHING (both before and after FHB finishes)', async () => {
	const stripe = fakeStripe();
	const real = globalThis.fetch;
	globalThis.fetch = stripe.handle;
	try {
		assert.equal(await claimSession('rk_fhb_stub', 'cs_test_dup0000000002', FHB_BY), 'ours');
	} finally {
		globalThis.fetch = real;
	}
	const ev = printEvent({ site: 'smp', window: 'smp', family: 'smp_book' }, { id: 'cs_test_dup0000000002' });
	const r = await run(ev, { stripe });
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 0, 'no email from the endpoint that lost the claim');
	// the claim metadata alone (Stripe's 24h idempotency window long gone) still says it is FHB's
	stripe.idem.clear();
	const later = await run(ev, { stripe });
	assert.equal(later.sent.length, 0);
});

test('DUPLICATE-SAFE: the lost claim is Stripe’s idempotency_error (same key, other body), even with no metadata read', async () => {
	const stripe = fakeStripe();
	const real = globalThis.fetch;
	globalThis.fetch = stripe.handle;
	try {
		assert.equal(await claimSession('k', 'cs_test_dup0000000003', FHB_BY), 'ours');
		stripe.sessions.cs_test_dup0000000003 = {}; // simulate a read that has not seen the write yet
		assert.equal(await claimSession('k', 'cs_test_dup0000000003', CLAIM_BY), 'theirs');
		assert.equal(stripe.idem.get(claimKey('cs_test_dup0000000003')).body, 'metadata%5Bnotify_claim%5D=fhb-print-webhook');
	} finally {
		globalThis.fetch = real;
	}
});

test('DUPLICATE-SAFE: a Stripe REdelivery to the endpoint that owns the claim re-sends (a failed email is retried, as before)', async () => {
	const stripe = fakeStripe();
	let fail = true;
	const real = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		if (String(url).includes('mailgun') && fail) return new Response('down', { status: 500 });
		return stripe.handle(url, init);
	};
	try {
		const ev = printEvent({ site: 'smp', window: 'smp' }, { id: 'cs_test_dup0000000004' });
		assert.equal((await webhook({ request: signed(ev), env: ENV })).status, 500, 'Mailgun down: Stripe is asked to retry');
		assert.equal(await claimSession('k', 'cs_test_dup0000000004', FHB_BY), 'theirs', 'the other endpoint still stays out');
		fail = false;
		assert.equal((await webhook({ request: signed(ev), env: ENV })).status, 200);
		assert.equal(stripe.mail.length, 2, 'sent on the retry');
		assert.equal((await webhook({ request: signed(ev), env: ENV })).status, 200);
		assert.equal(stripe.mail.length, 2, 'a stray third delivery after success sends nothing (notified_at)');
	} finally {
		globalThis.fetch = real;
	}
});

test('DUPLICATE-SAFE failure path: WITHOUT the claim both endpoints would send (the test can fail)', async () => {
	const stripe = fakeStripe();
	const ev = printEvent({}, { id: 'cs_test_dup0000000005' });
	await run(ev, { stripe, env: { ...ENV, STRIPE_STORE_SECRET_KEY: undefined } });
	await run(ev, { stripe, env: { ...ENV, STRIPE_STORE_SECRET_KEY: undefined } });
	assert.equal(stripe.mail.length, 4, 'no key = no coordination: proves the claim is what dedupes');
});

test('signature: a bad signature is refused (400) and an unconfigured endpoint only acknowledges', async () => {
	const ev = printEvent({});
	const bad = new Request('https://spiritmediapublishing.com/store-webhook', { method: 'POST', body: JSON.stringify(ev), headers: { 'stripe-signature': 't=1,v1=00' } });
	const stripe = fakeStripe();
	const real = globalThis.fetch;
	globalThis.fetch = stripe.handle;
	try {
		assert.equal((await webhook({ request: bad, env: ENV })).status, 400);
		assert.equal((await webhook({ request: signed(ev), env: { ...ENV, STRIPE_STORE_WEBHOOK_SECRET: undefined } })).status, 200);
		assert.equal(stripe.mail.length, 0);
	} finally {
		globalThis.fetch = real;
	}
});

// ---- eBook ENGINE + REGISTRY tests, MOVED from FHB scripts/window-confirmations.test.mjs (store move 5): the engine's
// master and the eBook registry live in SMP, so their tests do too.
test('EBOOK ENGINE: no shipping, carries the tags, NO first-order 15% (books are list price, 315 Kevin L5692)', async () => {
	const r = await ebookCheckoutForm({ counts: { [SKU]: 1 }, email: 'new@example.com', returnPath: '/books/fixture-book/' }, 'https://spiritmediapublishing.com/store-checkout', deps(true));
	assert.ok('form' in r);
	const f = { ...r.form, ...storeTags('smp', familyOf({ [SKU]: 1 })) };
	assert.deepEqual(storeTagErrors(f), [], 'tagged');
	assert.equal(f['metadata[family]'], 'smp_ebook');
	assert.equal(f['metadata[kind]'], 'ebook_direct');
	assert.equal(f['discounts[0][promotion_code]'], undefined, 'first order of a book eBook: no code (315)');
	assert.equal(f['metadata[offer]'], 'none');
	assert.match(f['metadata[book_1]'], /unit_cents=599\|/, 'list 5.99 recorded for author reporting');
	assert.ok(!Object.keys(f).some((k) => /shipping|phone_number/.test(k)), 'no shipping, no phone: nothing ships');
	assert.equal(f['line_items[0][price_data][product_data][tax_code]'], 'txcd_10302000', 'e-book tax code: Digital Books, permanent rights');
	assert.equal(f.billing_address_collection, 'required');
	const rep = await ebookCheckoutForm({ counts: { [SKU]: 1 }, email: 'old@example.com' }, 'https://x.pages.dev/store-checkout', deps(false));
	assert.equal(rep.form['discounts[0][promotion_code]'], undefined, 'repeat buyer: list price');
	assert.equal(rep.form.cancel_url, 'https://x.pages.dev/bookstore/?order=canceled', 'unknown return path: the bookstore, never an open redirect');
	const prod = await ebookCheckoutForm({ counts: { [SKU]: 1 } }, 'https://spirit-media-publishing.pages.dev/store-checkout', deps());
	assert.match(prod.form.success_url, /^https:\/\/spiritmediapublishing\.com\/ebook-download\?s=/, 'the production Pages host returns to the .com');
});

test('EBOOK ENGINE REFUSES: a mixed cart, two copies, an unknown SKU, an eBook in an active KDP Select term', async () => {
	const url = 'https://spiritmediapublishing.com/store-checkout';
	const pb = Object.keys(bookSkus.skus)[0];
	assert.equal((await ebookCheckoutForm({ counts: { [SKU]: 1, [pb]: 1 } }, url, deps())).body.error, 'ebook_separate');
	assert.equal((await ebookCheckoutForm({ counts: { [SKU]: 2 } }, url, deps())).body.error, 'invalid_selection');
	assert.equal((await ebookCheckoutForm({ counts: { 'no-such-ebook': 1 } }, url, deps())).body.error, 'invalid_selection');
	assert.equal((await ebookCheckoutForm({ counts: {} }, url, deps())).body.error, 'invalid_selection');
	EBOOK_SKUS['select-book-ebook'] = { ...EBOOK_SKUS[SKU], bookSlug: 'select-book', selectUntil: '2026-12-20' };
	try {
		const before = new Date('2026-12-19T23:00:00Z');
		assert.equal(ebookOnSale('select-book-ebook', before), false, 'in its Select term: not on sale');
		assert.equal(ebookForBook('select-book', before), null, 'its page keeps the Amazon button');
		assert.equal((await ebookCheckoutForm({ counts: { 'select-book-ebook': 1 } }, url, deps(), before)).body.error, 'not_on_sale');
		const after = new Date('2026-12-20T00:00:01Z');
		assert.equal(ebookOnSale('select-book-ebook', after), true, 'the day the term ends it joins our store');
		assert.ok('form' in (await ebookCheckoutForm({ counts: { 'select-book-ebook': 1 } }, url, deps(), after)));
	} finally {
		delete EBOOK_SKUS['select-book-ebook'];
	}
	const off = await ebookCheckoutForm({ counts: { [SKU]: 1 } }, url, { ...deps(), enabled: false });
	assert.equal(off.body.disabled, true, 'no Stripe key: disabled, never a session');
});

// Price provenance: a live Kindle ASIN, OR (a book with no Kindle edition / off SMP's KDP shelf, SMP batch 3 2026-11-20
// "Find them. Add them for sale now.") asin null with the recorded basis of the live-listing read and its date.
const priceProven = (r) => {
	const p = r.price_source ?? {};
	if (/^B0[A-Z0-9]{8}$/.test(p.asin ?? '')) return true;
	return p.asin === null && typeof p.basis === 'string' && p.basis.trim().length >= 10 && /^\d{4}-\d{2}-\d{2}T/.test(p.checked ?? '');
};
test('EBOOK REGISTRY: price provenance refuses a row with no ASIN and no recorded basis (failure path)', () => {
	assert.equal(priceProven({ price_source: { asin: 'B0BT9ZBSQF', checked: '2026-11-20T00:00:00Z' } }), true);
	assert.equal(priceProven({ price_source: { asin: null, basis: 'off-shelf live listing read (amazon-book.mjs)', checked: '2026-11-20T16:12:03+00:00' } }), true);
	assert.equal(priceProven({ price_source: { asin: null, checked: '2026-11-20T16:12:03+00:00' } }), false, 'no basis');
	assert.equal(priceProven({ price_source: { asin: null, basis: 'off-shelf live listing read' } }), false, 'no check date');
	assert.equal(priceProven({ price_source: { asin: 'not-an-asin', basis: 'x'.repeat(20), checked: '2026-11-20T00:00:00Z' } }), false, 'bad ASIN is never excused');
	assert.equal(priceProven({}), false, 'no provenance');
});

test('EBOOK REGISTRY: every committed eBook row is complete, priced, has its private file, never sits in skus', () => {
	const rows = bookSkus.ebooks ?? {};
	const files = JSON.parse(fs.readFileSync(new URL('../src/data/ebook-files.json', import.meta.url), 'utf8')).files;
	for (const [sku, r] of Object.entries(rows)) {
		assert.equal(r.format, 'eBook', sku);
		assert.ok(Number.isInteger(r.list_cents) && r.list_cents > 0, `${sku}: a price`);
		assert.ok(priceProven(r), `${sku}: priced from a live Kindle listing (or a recorded no-Kindle basis + check date)`);
		assert.ok(r.book && r.checkout_name, `${sku}: book + title`);
		assert.ok(files[sku]?.key && /\.epub$/.test(files[sku].key), `${sku}: a private EPUB on R2`);
		assert.ok(!bookSkus.skus[sku], `${sku}: never a print sku`);
		if (r.select_until) assert.match(r.select_until, /^\d{4}-\d{2}-\d{2}$/, `${sku}: Select term end date`);
	}
	for (const sku of Object.keys(files)) assert.ok(rows[sku], `${sku}: a file with no registry row`);
	for (const sku of Object.keys(bookSkus.skus)) assert.equal(EBOOK_SKUS[sku], undefined, `${sku}: a print sku is never an eBook`);
});


// ---- the paid order becomes an Ingram order: MOVED from FHB scripts/beloved-identity.test.mjs (store move 5) ----
test('webhook (Beloved Identity): the fulfilment email carries ISBN, quantity, address, phone and the Ingram print site', async () => {
	const r = await confirm({ site: 'fhb', window: 'fhb', family: 'book', total: '3', breakdown: 'beloved-identity-pb:3' }, { amount: 2997 });
	assert.equal(r.status, 200);
	for (const want of ['ISBN 9798893072396 × 3', 'Beloved Identity', '96pp, 5 x 8 in', 'Ann Reader', '1 Main St', 'Austin, TX 78701', '+15555550123', 'Ingram print site for US: US', 'Copies: 3'])
		assert.ok(r.kevin.text.includes(want), want);
	assert.ok(!r.kevin.text.includes('MISSING'));
	assert.match(r.kevin.subject, /3 copies/);
	const bible = await confirm({ breakdown: 'teen-pb:1', total: '1' });
	assert.ok(!bible.kevin.text.includes('Ingram order lines'), 'a Bible-only order has no Ingram book lines');
});

// ---- TBL audiobooks (I22 item 7, 2026-11-23): a TBL audiobook_direct sale reaches this shared webhook ----------------
// TBL's own /api/library/stripe-webhook DELIVERS it (My Library entitlement); this endpoint only tells Kevin, ONCE, and
// sends the buyer nothing (TBL owns that email). It is also a store order, so it ends the buyer's first order.
test('TBL audiobook_direct: Kevin gets one sale notice, the buyer gets no SMP email; it ends the first order', async () => {
	const r = await confirm(
		{ audiobook_sku: 'invisible-wounds-audiobook', library_slug: 'invisible-wounds-audiobook', book_1: 'title=Invisible Wounds|isbn=none|format=Audiobook|qty=1|unit_cents=1499' },
		{ kind: 'audiobook_direct', amount: 1499, id: 'cs_test_tblAudio00001' },
	);
	assert.equal(r.status, 200);
	assert.ok(r.kevin, 'Kevin is told');
	assert.match(r.kevin.subject, /^🎧 Audiobook sale — \$14\.99$/);
	assert.match(r.kevin.text, /Invisible Wounds/);
	assert.match(r.kevin.text, /Audiobook SKU: invisible-wounds-audiobook/);
	assert.match(r.kevin.text, /Delivered by The Believer's Library \(My Library\)/);
	assert.equal(r.buyer, undefined, 'no buyer email from SMP');
	assert.equal(r.sent.length, 1);
	const { STORE_ORDER_KINDS } = await import('../src/store-engine/lib/storeEngine.ts');
	assert.ok(STORE_ORDER_KINDS.includes('audiobook_direct'), 'a TBL audiobook ends the first order on every window');
});

test('TBL language eBook (tbl_ebook) + series bundle (ebook_bundle): one Kevin notice each, no buyer email, both end the first order', async () => {
	const e = await confirm({ ebook_sku: 'lang-ar-ebook', book_1: 'title=Father’s Heart Bible — Arabic|isbn=none|format=eBook|qty=1|unit_cents=999' }, { kind: 'tbl_ebook', amount: 999, id: 'cs_test_tblLangEb0001' });
	assert.equal(e.status, 200);
	assert.match(e.kevin.subject, /^📖 eBook sale — \$9\.99$/);
	assert.match(e.kevin.text, /eBook SKU: lang-ar-ebook/);
	assert.equal(e.buyer, undefined);
	assert.equal(e.sent.length, 1);
	const b = await confirm({ bundle_sku: 'the-blessing-trail-ebook-bundle', book_1: 'title=The Blessing Trail: 3-Book eBook Bundle|isbn=none' }, { kind: 'ebook_bundle', amount: 2078, id: 'cs_test_tblBundle0001' });
	assert.match(b.kevin.subject, /^📖 eBook bundle sale — \$20\.78$/);
	assert.equal(b.sent.length, 1);
	const { STORE_ORDER_KINDS } = await import('../src/store-engine/lib/storeEngine.ts');
	for (const k of ['tbl_ebook', 'ebook_bundle']) assert.ok(STORE_ORDER_KINDS.includes(k), k);
});

// ---- TBL ORDERS (Kevin D99 2026-11-23 "Make sure order emails are worded as Spirit Media Publishing Order through The Believer's Library.") ----
test('TBL order: a print order sold through The Believer\u2019s Library is worded "Spirit Media Publishing Order through The Believer\u2019s Library"', async () => {
	const line = "Spirit Media Publishing Order through The Believer's Library";
	for (const host of ['thebelieverslibrary.com', 'www.thebelieverslibrary.com', 'tbl.community-cm1.pages.dev']) {
		const r = await confirm({ site: 'smp', window: 'smp', family: 'smp_book', utm_source: host });
		assert.equal(r.status, 200);
		assert.equal(r.buyer.subject, `${line} — $31.98`, host);
		assert.ok(r.buyer.text.startsWith(`${line}\n\nThank you for your order.`), host);
		assert.ok(endsWithSeven(r.buyer.text), 'signature unchanged');
		assert.equal(r.buyer.from, 'SMP Orders <orders@send.spiritmediapublishing.com>', 'From stays SMP Orders');
	}
	// not TBL: SMP's own utm, FHB, a look-alike host -> the one-store wording, no TBL line
	for (const meta of [{ site: 'smp', window: 'smp', utm_source: 'google' }, { site: 'fhb', window: 'fhb' }, { site: 'smp', window: 'smp', utm_source: 'thebelieverslibrary.com.evil.example' }]) {
		const r = await confirm(meta);
		assert.equal(r.buyer.subject, 'Your Spirit Media Publishing order — $31.98', JSON.stringify(meta));
		assert.doesNotMatch(r.buyer.text.split(SIGNATURE)[0], /Believer/, 'no TBL line outside the identity footer');
	}
});

test('TBL order: an eBook sold through The Believer\u2019s Library gets the TBL subject + first line; SMP eBooks unchanged', async () => {
	const line = "Spirit Media Publishing Order through The Believer's Library";
	const tbl = { ...FIX, data: { object: { ...SESSION, metadata: { ...SESSION.metadata, utm_source: 'thebelieverslibrary.com' } } } };
	const r = await run(tbl);
	const buyer = r.sent.find((m) => m.to === 'buyer@example.com');
	assert.equal(buyer.subject, `${line} — Fixture Book`);
	assert.ok(buyer.text.startsWith(`${line}\n\nThank you — your eBook is ready.`));
	assert.ok(endsWithSeven(buyer.text));
	const plain = (await run(FIX)).sent.find((m) => m.to === 'buyer@example.com');
	assert.equal(plain.subject, 'Your eBook — Fixture Book');
});

// Lockup A-70 (Kevin 2026-12-19 "A-70 please"): ONLY a TBL-sale buyer email opens with the TBL lockup image.
test('TBL lockup A-70: TBL-sale buyer emails (print + eBook) open with the lockup; Kevin\u2019s notice and FHB/SMP orders never', async () => {
	const IMG = 'https://assets.spiritmediapublishing.com/TBL/brand/lockup-a70-black-2x.png';
	const print = await confirm({ site: 'smp', window: 'smp', family: 'smp_book', utm_source: 'thebelieverslibrary.com' });
	assert.ok(print.buyer.html.startsWith(`<p style="margin:0 0 16px;"><img src="${IMG}" width="300" height="46" alt="The Believer's Library by Spirit Media Publishing"`), 'print buyer');
	assert.ok(!print.kevin.html.includes(IMG), 'Kevin notice has no lockup');
	const tbl = { ...FIX, data: { object: { ...SESSION, metadata: { ...SESSION.metadata, utm_source: 'thebelieverslibrary.com' } } } };
	const eb = (await run(tbl)).sent.find((m) => m.to === 'buyer@example.com');
	assert.ok(eb.html.startsWith(`<p style="margin:0 0 16px;"><img src="${IMG}"`), 'eBook buyer');
	for (const meta of [{ site: 'smp', window: 'smp', family: 'smp_book' }, { site: 'fhb', window: 'fhb' }, { site: 'smp', window: 'smp', utm_source: 'thebelieverslibrary.com.evil.example' }]) {
		const r = await confirm(meta);
		assert.ok(!r.buyer.html.includes(IMG), JSON.stringify(meta));
		assert.ok(r.buyer.html.includes('spirit-media-publishing/smp-logo.png'), `${JSON.stringify(meta)}: the one email standard`);
	}
	const plain = (await run(FIX)).sent.find((m) => m.to === 'buyer@example.com');
	assert.ok(!plain.html.includes(IMG), 'SMP eBook unchanged');
});

// PRE-ORDER (Kevin 2026-11-24 MMFI): the buyer email says when the book ships IN PLACE of the in-stock estimate; Kevin's
// notice says not to place it with Ingram early. An ordinary order is unchanged (failure path: the line is not everywhere).
test('pre-order: buyer email carries the release-date line (not 7-10 days); notice says do not place before ship_after', async () => {
	const pre = await confirm({ site: 'smp', window: 'smp', family: 'smp_book', breakdown: 'make-me-feel-important-pb:1', total: '1', preorder: 'true', ship_after: '2027-01-07', preorder_skus: 'make-me-feel-important-pb' });
	assert.equal(pre.status, 200);
	assert.match(pre.buyer.text, /^Thank you for your order\.\n/);
	assert.ok(pre.buyer.text.includes('This is a pre-order. Your book ships at release. Releasing January 7, 2027. Shipping is free.\n\n'));
	assert.doesNotMatch(pre.buyer.text, /7–10 days/);
	assert.ok(pre.buyer.text.endsWith(`${SIGNATURE}\n`));
	assert.match(pre.kevin.subject, /^📚 PRE-ORDER Print order/);
	assert.ok(pre.kevin.text.includes('Do NOT place with Ingram before 2027-01-07 minus the print lead time.'));
	const plain = await confirm({ site: 'smp', window: 'smp', family: 'smp_book' });
	assert.doesNotMatch(plain.buyer.text, /pre-order/i);
	assert.match(plain.buyer.text, /most orders arrive within 7–10 days/);
	assert.doesNotMatch(plain.kevin.subject, /PRE-ORDER/);
	// a malformed ship_after is never shown as a date
	const bad = await confirm({ preorder: 'true', ship_after: 'soon' });
	assert.doesNotMatch(bad.buyer.text, /pre-order/i);
});

// ---- RIAB RESELLER -> GHL CRM (Kevin 2026-12-04, pmseoaeo): upsert + tag on a PAID reseller order, FAIL-SOFT. GHL mocked.
const RESELLER_META = { site: 'vaneure', window: 'smp', brand: 'riab', reseller: 'true', reseller_business: "Taylor's Wine Shop", reseller_state: 'NC', reseller_number: '600123456', reseller_cert: 'missing', reseller_shipping_cents: '6200', total: '24', breakdown: 'raised-in-a-barn-hb:24' };
async function resellerRun(meta, { ghl = 'ok', token = 'pit-test' } = {}) {
	const stripe = fakeStripe();
	const ghlCalls = [];
	const handle = async (url, init = {}) => {
		const u = String(url);
		if (u.startsWith('https://services.leadconnectorhq.com/')) {
			ghlCalls.push({ url: u, headers: init.headers, body: JSON.parse(init.body) });
			if (ghl === 'throw') throw new Error('network down');
			if (ghl === '500') return new Response('boom', { status: 500 });
			return new Response(JSON.stringify(u.endsWith('/upsert') ? { contact: { id: 'ghl_c1' } } : { tags: [] }), { status: 200 });
		}
		return stripe.handle(url, init);
	};
	const real = globalThis.fetch;
	globalThis.fetch = handle;
	try {
		const ev = printEvent({ ...RESELLER_META, ...meta }, { amount: 50376, name: 'Pat Taylor', id: 'cs_test_reseller0001' });
		ev.data.object.customer_details.name = 'Pat Taylor';
		const res = await webhook({ request: signed(ev), env: { ...ENV, ...(token ? { GHL_API_TOKEN: token } : {}) } });
		return { status: res.status, ghlCalls, mail: stripe.mail, stripe };
	} finally {
		globalThis.fetch = real;
	}
}

test('RIAB reseller paid -> GHL upsert in SMP main (company, name, email, phone, address) + tags incl. cert missing', async () => {
	const r = await resellerRun({});
	assert.equal(r.status, 200);
	assert.equal(r.ghlCalls.length, 2);
	const [up, tg] = r.ghlCalls;
	assert.equal(up.url, 'https://services.leadconnectorhq.com/contacts/upsert');
	assert.equal(up.headers.Version, '2021-07-28');
	assert.equal(up.headers.Authorization, 'Bearer pit-test');
	assert.equal(up.body.locationId, 'oPP9m0hKJpU6cFB7yD9w');
	assert.equal(up.body.companyName, "Taylor's Wine Shop");
	assert.equal(up.body.email, 'buyer@test');
	assert.equal(up.body.firstName, 'Pat');
	assert.equal(up.body.lastName, 'Taylor');
	assert.equal(up.body.phone, '+15555550123');
	assert.equal(up.body.address1, '1 Main St');
	assert.equal(up.body.city, 'Austin');
	assert.equal(up.body.state, 'TX');
	assert.equal(up.body.postalCode, '78701');
	assert.equal(up.body.tags, undefined, 'tags never ride the upsert (it would replace existing tags)');
	assert.equal(tg.url, 'https://services.leadconnectorhq.com/contacts/ghl_c1/tags');
	assert.deepEqual(tg.body.tags, ['RIAB Reseller', 'Resale cert missing']);
	assert.equal(r.mail.length, 2, 'notice + buyer confirmation still sent');
	const kevin = r.mail.find((m) => m.to === 'orders@test');
	assert.match(kevin.text, /Shipping charged: \$62\.00 \(Ground\) \(Ingram Ground \+ 10%\)/);
	const buyer = r.mail.find((m) => m.to === 'buyer@test');
	assert.match(buyer.text, /Shipping: \$62\.00 \(Ground\)/);
	assert.doesNotMatch(buyer.text, /Shipping is free/, 'a reseller is never told shipping is free');
});

test('RIAB reseller with certificate on file -> only the "RIAB Reseller" tag', async () => {
	const r = await resellerRun({ reseller_cert: 'on_file', reseller_cert_key: 'resale-certificates/riab/x.pdf' });
	assert.deepEqual(r.ghlCalls[1].body.tags, ['RIAB Reseller']);
});

test('GHL fail-soft: a 500 or a thrown network error never breaks the order (200, both emails, notified_at stamped)', async () => {
	for (const ghl of ['500', 'throw']) {
		const r = await resellerRun({}, { ghl });
		assert.equal(r.status, 200, ghl);
		assert.equal(r.mail.length, 2, ghl);
		assert.ok(r.stripe.sessions.cs_test_reseller0001.notified_at, `${ghl}: order still marked notified`);
	}
});

test('GHL: no token bound -> no GHL call, order fine; a non-reseller order never calls GHL', async () => {
	const a = await resellerRun({}, { token: '' });
	assert.equal(a.status, 200);
	assert.equal(a.ghlCalls.length, 0);
	const b = await resellerRun({ reseller: undefined, reseller_business: undefined });
	assert.equal(b.status, 200);
	assert.equal(b.ghlCalls.length, 0);
});

// ---- Translation Edition (Kevin 2026-12-20 00:15Z: sign + pay -> the project starts automatically) ------------------
function translationEvent({ paid = true, id = 'cs_test_translation001' } = {}) {
	return {
		type: 'checkout.session.completed',
		data: { object: { id, amount_total: 240000, currency: 'usd', payment_status: paid ? 'paid' : 'unpaid',
			customer_details: { email: 'author@test', name: 'Angel Tester' },
			metadata: { kind: 'translation_edition', envelope: '11111111-2222-3333-4444-555555555555', site: 'smp', window: 'smp', family: 'translation_edition' } } },
	};
}
test('translation_edition PAID: one team notice "PROJECT STARTED", stamped notified, no email to the author', async () => {
	const r = await run(translationEvent());
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].to, 'orders@test');
	assert.match(r.sent[0].subject, /Translation Edition PROJECT STARTED — \$2,400\.00/);
	assert.match(r.sent[0].text, /11111111-2222-3333-4444-555555555555/);
	// Kevin 2026-12-31: the 30 days start when we have the payment and the book file, not at signing.
	assert.match(r.sent[0].text, /within 30 days of receiving the payment and the book file/);
	assert.doesNotMatch(r.sent[0].text, /signing and payment/);
	assert.ok(!r.sent.some((m) => m.to === 'author@test'));
	assert.ok(r.stripe.sessions.cs_test_translation001.notified_at, 'notified_at stamped');
});
test('translation_edition NOT paid: nothing starts (no notice, no claim, no stamp)', async () => {
	const r = await run(translationEvent({ paid: false, id: 'cs_test_translation002' }));
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 0);
	assert.equal(r.stripe.calls.length, 0);
});

// ONE CHECKOUT FOR PRINT + EBOOK (plan s8d #3, engine mixedCheckoutForm): a print order carrying ebook_sku sends the eBook
// link in its own buyer email ONCE (ebook_sent_at), then the print confirmation exactly as any print order.
test('mixed order: eBook email once with a working link, then the usual print confirmation', async () => {
	const now = new Date('2030-01-01T00:00:00Z');
	const eb = Object.keys(EBOOK_SKUS).find((k) => EBOOK_SKUS[k].ownerSite === 'smp' && ebookOnSale(k, now));
	assert.ok(eb);
	const meta = { site: 'smp', window: 'smp', family: 'smp_book', ebook_sku: eb, ebook_cents: String(EBOOK_SKUS[eb].listCents) };
	const r = await confirm(meta, { id: 'cs_test_mixedEbook0001' });
	assert.equal(r.status, 200);
	const toBuyer = r.sent.filter((m) => m.to === 'buyer@test');
	assert.equal(toBuyer.length, 2, toBuyer.map((m) => m.subject).join(' | '));
	const ebm = toBuyer.find((m) => m.subject === `Your eBook — ${EBOOK_SKUS[eb].title}`);
	assert.ok(ebm, 'the eBook email');
	assert.match(ebm.text, /\/ebook-download\?/, 'carries a download link');
	assert.match(ebm.text, /printed copies ship separately/);
	assert.ok(toBuyer.some((m) => /^Your Spirit Media Publishing order/.test(m.subject)), 'the print confirmation still goes');
	const again = await confirm({ ...meta, ebook_sent_at: '2030-01-01T00:00:00Z' }, { id: 'cs_test_mixedEbook0002' });
	assert.equal(again.sent.filter((m) => m.to === 'buyer@test' && /eBook/.test(m.subject)).length, 0, 'never twice');
});

// ---- ONE CHECKOUT, END TO END, ALL MOCKED (deploy 03:55Z, master plan M10, Kevin L5607; option A 04:01Z) -------------
// Kevin L5478: no real or test Stripe checkout is ever opened. This walks 908ffc9's print + eBook order through the code
// with Stripe, Mailgun and the shipper desk faked: (1) store-checkout makes exactly ONE Stripe session; (2) the desk's
// intake (desk.py resolve_lines reads metadata.breakdown, the book_N records only enrich) sees ONLY the print line;
// (3) the eBook is delivered once: the paid session grants its download, the eBook email goes once, and a redelivered
// webhook (after success, or after a print-email failure) never sends it again.
const deskLines = (m) =>
	// the desk's intake rule (shipper-desk/desk.py resolve_lines): every "sku:qty" token of breakdown is one Ingram line
	String(m.breakdown ?? '').replace(/,/g, ' ').split(/\s+/).filter(Boolean).map((p) => {
		const i = p.lastIndexOf(':');
		return { sku: i < 0 ? p : p.slice(0, i), qty: Number(i < 0 ? 1 : p.slice(i + 1)) || 1 };
	});
const printOnlyErrs = (m, ebookSku) => {
	const errs = [];
	if (m.kind !== 'dvc_print') errs.push(`kind ${m.kind}: the desk ingests dvc_print only`);
	const lines = deskLines(m);
	if (!lines.length) errs.push('no print line for the desk');
	for (const l of lines) {
		if (l.sku === ebookSku || /ebook/i.test(l.sku)) errs.push(`eBook ${l.sku} reached the desk/Ingram lines`);
		else if (!bookSkus.skus[l.sku]) errs.push(`${l.sku}: not a print SKU`);
	}
	return errs;
};
async function mixedSession(ebookSku, printSku) {
	const calls = [];
	let body = '';
	const real = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
		if (init?.method === 'POST') {
			body = init.body;
			return new Response(JSON.stringify({ id: 'cs_test_m10mixed00001', url: 'https://stripe.test/s' }));
		}
		return new Response(JSON.stringify({ data: [] }));
	};
	try {
		const { onRequestPost } = await import('../functions/store-checkout.ts');
		const res = await onRequestPost({
			request: new Request('https://spiritmediapublishing.com/store-checkout', {
				method: 'POST',
				body: JSON.stringify({ counts: { [ebookSku]: 1, [printSku]: 1 }, country: 'US', email: 'buyer@y.co', site: 'smp' }),
			}),
			env: { STRIPE_STORE_SECRET_KEY: 'sk_test_stub' },
		});
		const form = new URLSearchParams(body);
		const meta = {};
		for (const [k, v] of form) {
			const mk = /^metadata\[(.+)\]$/.exec(k);
			if (mk) meta[mk[1]] = v;
		}
		return { status: res.status, calls, form, meta };
	} finally {
		globalThis.fetch = real;
	}
}

test('M10 ONE CHECKOUT (mocked): one Stripe session, the desk gets only the print line, the eBook is delivered once', async () => {
	const EB = 'm10-fixture-ebook';
	const PRINT = 'gods-dream-pb';
	assert.ok(bookSkus.skus[PRINT], 'the print SKU exists');
	EBOOK_SKUS[EB] = { title: 'M10 Fixture Book', isbn: '', listCents: 599, bookSlug: 'm10-fixture', img: null, selectUntil: null, ownerSite: 'smp' };
	try {
		// (1) exactly one payment: one POST, to Stripe's checkout-session endpoint, carrying both lines
		const co = await mixedSession(EB, PRINT);
		assert.equal(co.status, 200);
		const posts = co.calls.filter((c) => c.startsWith('POST '));
		assert.deepEqual(posts, ['POST https://api.stripe.com/v1/checkout/sessions'], 'ONE checkout session, nothing else POSTed');
		assert.ok([...co.form.values()].includes('M10 Fixture Book — eBook'), 'the eBook is a line of that same session');
		assert.equal(co.meta.ebook_sku, EB);

		// (2) the shipper desk: print line only (the eBook never reaches Ingram)
		assert.deepEqual(printOnlyErrs(co.meta, EB), []);
		assert.deepEqual(deskLines(co.meta), [{ sku: PRINT, qty: 1 }], 'exactly the print line');
		// INJECT-DEFECT: break the split (the eBook added to breakdown, or the kind changed) and the check must fail
		assert.ok(printOnlyErrs({ ...co.meta, breakdown: `${co.meta.breakdown},${EB}:1` }, EB).length, 'eBook in breakdown must fail');
		assert.ok(printOnlyErrs({ ...co.meta, kind: 'ebook_direct' }, EB).length, 'a non-print kind must fail');
		assert.ok(printOnlyErrs({ ...co.meta, breakdown: '' }, EB).length, 'a session with no print line must fail');

		// (3) delivery: the paid session grants exactly this eBook's download
		const { sessionGrantsEbook } = await import('../src/lib/ebookLink.ts');
		const sid = 'cs_test_m10mixed00001';
		assert.equal(sessionGrantsEbook({ id: sid, payment_status: 'paid', metadata: co.meta }, sid, EB), true);
		assert.equal(sessionGrantsEbook({ id: sid, payment_status: 'unpaid', metadata: co.meta }, sid, EB), false);

		// the webhook, with the session's REAL metadata, delivered; then redelivered (Stripe resends the same payload)
		const ebookMails = (stripe) => stripe.mail.filter((x) => x.to === 'buyer@test' && /eBook/.test(x.subject)).length;
		const ev = printEvent(co.meta, { id: sid, amount: 3598 });
		const stripe = fakeStripe();
		const first = await run(ev, { stripe });
		assert.equal(first.status, 200);
		assert.equal(ebookMails(stripe), 1, 'eBook email once');
		assert.ok(stripe.sessions[sid].ebook_sent_at, 'stamped on the session');
		assert.equal((await run(ev, { stripe })).status, 200, 'redelivery acknowledged');
		assert.equal(ebookMails(stripe), 1, 'a redelivered webhook never sends the eBook twice');

		// a redelivery after the PRINT email failed (5xx -> Stripe retries the same frozen payload, which has no
		// ebook_sent_at): the eBook already went, so it must not go again; the print confirmation is retried
		const sid2 = 'cs_test_m10mixed00002';
		const ev2 = printEvent(co.meta, { id: sid2, amount: 3598 });
		const s2 = fakeStripe();
		const flaky = async (url, init) => {
			if (String(url).includes('mailgun') && !/eBook/.test(Object.fromEntries(init.body).subject ?? '') && !flaky.failed) {
				flaky.failed = true;
				return new Response('down', { status: 500 });
			}
			return s2.handle(url, init);
		};
		const failed = await run(ev2, { stripe: { ...s2, handle: flaky } });
		assert.equal(failed.status >= 500, true, 'a failed print email asks Stripe to redeliver');
		assert.equal(ebookMails(s2), 1);
		const retried = await run(ev2, { stripe: s2 });
		assert.equal(retried.status, 200);
		assert.equal(ebookMails(s2), 1, 'the retry never resends the eBook');
		assert.ok(s2.mail.some((x) => x.to === 'buyer@test' && /^Your Spirit Media Publishing order/.test(x.subject)), 'the print confirmation goes on the retry');
	} finally {
		delete EBOOK_SKUS[EB];
	}
});

// ---- AUTHOR ORDER NOTICES (Kevin 2026-12-30: George La Du gets a notice "when someone orders any of his books", at BOTH
// addresses; book + copies + date only, never buyer data). Stubbed Stripe + Mailgun recorder: no real mail, no test order.
const { AUTHOR_NOTICES, authorNotices } = await import('../functions/store-webhook.ts');
const GEORGE_TO = 'georgeladu@comcast.net, georgeladu777@gmail.com';
const BUYER_BITS = ['Ann Reader', 'buyer@test', '1 Main St', 'Austin', '+15555550123', 'cs_test_', '$', 'Total'];

test('author notice: a print order of Beloved Daily sends George ONE notice at BOTH addresses, book + copies + date, no buyer data', async () => {
	const r = await confirm({ breakdown: 'beloved-daily-pb:2', total: '2' }, { created: 1798660800 });
	assert.equal(r.status, 200);
	const g = r.sent.filter((m) => m.to === GEORGE_TO);
	assert.equal(g.length, 1, 'exactly one author notice');
	assert.match(g[0].text, /2 × Beloved Daily/);
	assert.match(g[0].text, /Date: December 3\d, 2026/);
	for (const b of BUYER_BITS) assert.ok(!g[0].text.includes(b) && !g[0].html.includes(b), `author notice leaks "${b}"`);
	assert.ok(r.kevin, "Kevin's own notice still goes");
	assert.ok(r.buyer, 'the buyer confirmation still goes');
});

test('author notice: an order with none of his books sends him nothing (failure path)', async () => {
	const r = await confirm({ breakdown: 'moms-pb:2' });
	assert.equal(r.status, 200);
	assert.equal(r.sent.filter((m) => m.to === GEORGE_TO).length, 0);
});

test('author notice: pure rule: any format of his books counts, other books do not, zero copies never', () => {
	const t = (s) => (s === 'beloved-daily-ebook' ? 'Beloved Daily (eBook)' : s);
	const n = authorNotices('beloved-daily-ebook:1,moms-pb:3,outrageously-loved-pb:0', 'December 31, 2026', t);
	assert.equal(n.length, 1);
	assert.match(n[0].text, /1 × Beloved Daily \(eBook\)/);
	assert.ok(!n[0].text.includes('moms') && !n[0].text.includes('outrageously'));
	assert.deepEqual(authorNotices('moms-pb:1', 'x', t), []);
});

test('author notice list = the ship set: every title by George La Du is in AUTHOR_NOTICES (cannot drift)', async () => {
	const set = (await import('../src/data/books/shipset-v2.json')).default;
	const his = set.titles.filter((x) => x.book?.author?.name === 'George La Du').map((x) => x.slug);
	assert.ok(his.length > 0);
	const listed = AUTHOR_NOTICES.find((a) => a.author === 'George La Du').books;
	for (const s of his) assert.ok(listed.includes(s), `George La Du title ${s} missing from AUTHOR_NOTICES`);
});
// ---- Publishing service (M29, Kevin L5607): same start rule as the Translation Edition -------------------------------
function publishingEvent({ paid = true, id = 'cs_test_publishing001', service = 'ebook' } = {}) {
	return {
		type: 'checkout.session.completed',
		data: { object: { id, amount_total: 14900, currency: 'usd', payment_status: paid ? 'paid' : 'unpaid',
			customer_details: { email: 'author@test', name: 'Angel Tester' },
			metadata: { kind: 'publishing_service', service, envelope: '11111111-2222-3333-4444-555555555555', site: 'smp', window: 'smp', family: 'publishing_service' } } },
	};
}
test('publishing_service PAID: one team notice naming the service, stamped notified, no email to the author', async () => {
	const r = await run(publishingEvent());
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].to, 'orders@test');
	assert.match(r.sent[0].subject, /Publishing service \(ebook\) PROJECT STARTED — \$149\.00/);
	assert.match(r.sent[0].text, /Service: ebook/);
	assert.match(r.sent[0].text, /11111111-2222-3333-4444-555555555555/);
	assert.ok(!r.sent.some((m) => m.to === 'author@test'));
	assert.ok(r.stripe.sessions.cs_test_publishing001.notified_at, 'notified_at stamped');
});
test('publishing_service PAID with an audiobook: one notice for both formats, named in words; an eBook notice is unchanged', async () => {
	const r = await run(publishingEvent({ id: 'cs_test_publishing003', service: 'ebook-audiobook' }));
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 1);
	assert.match(r.sent[0].text, /Service: ebook-audiobook = eBook and audiobook \(computer voice\)\n/);
	assert.ok(r.stripe.sessions.cs_test_publishing003.notified_at, 'notified_at stamped');
	const human = await run(publishingEvent({ id: 'cs_test_publishing005', service: 'ebook-audiobook-human' }));
	assert.match(human.sent[0].text, /Service: ebook-audiobook-human = eBook and audiobook \(human narrator\)\n/);
	assert.match((await run(publishingEvent({ id: 'cs_test_publishing004' }))).sent[0].text, /Service: ebook\n/);
});
test('publishing_service NOT paid: nothing starts (no notice, no claim, no stamp)', async () => {
	const r = await run(publishingEvent({ paid: false, id: 'cs_test_publishing002' }));
	assert.equal(r.status, 200);
	assert.equal(r.sent.length, 0);
	assert.equal(r.stripe.calls.length, 0);
});
test('signed-service notices: translation helper ignores publishing sessions; GHL tag per kind', async () => {
	const { translationStartedNotice, signedServiceStartedNotice, ghlTranslationStarted, GHL_PUBLISHING_TAG, GHL_TRANSLATION_TAG } = await import('../functions/store-webhook.ts');
	const ps = publishingEvent().data.object;
	assert.equal(translationStartedNotice(ps), null);
	assert.ok(signedServiceStartedNotice(ps));
	assert.equal(signedServiceStartedNotice({ ...ps, metadata: { ...ps.metadata, kind: 'dvc_print' } }), null);
	const tags = [];
	const f = async (url, init) => {
		if (String(url).endsWith('/upsert')) return new Response(JSON.stringify({ contact: { id: 'c1' } }));
		tags.push(JSON.parse(init.body).tags[0]);
		return new Response('{}');
	};
	assert.equal(await ghlTranslationStarted('tok', 'a@test', f, GHL_PUBLISHING_TAG), 'ok');
	assert.equal(await ghlTranslationStarted('tok', 'a@test', f), 'ok');
	assert.deepEqual(tags, [GHL_PUBLISHING_TAG, GHL_TRANSLATION_TAG]);
});

// ---- Self-service paid orders: the e-sign app is told about the payment (community /api/esign/selfserve-paid) ---------
// Stub only: Stripe, Mailgun and the e-sign app are all fakes; no request leaves the test.
const ESIGN_SECRET = 'selfserve-test-secret-0123456789abcdef';
function esignWorld(answers) {
	const stripe = fakeStripe();
	const posts = [];
	const inner = stripe.handle;
	let mailDown = false;
	stripe.handle = async (url, init) => {
		if (String(url) === 'https://sign.spiritmediapublishing.com/api/esign/selfserve-paid') {
			posts.push({ init, notifiedFirst: !!Object.values(stripe.sessions)[0]?.notified_at });
			const a = answers[Math.min(posts.length - 1, answers.length - 1)];
			if (a === 'down') throw new TypeError('fetch failed');
			return new Response(typeof a[1] === 'string' ? a[1] : JSON.stringify(a[1]), { status: a[0] });
		}
		if (mailDown && String(url).includes('mailgun')) return new Response('no', { status: 500 });
		return inner(url, init);
	};
	return { stripe, posts, set answers(v) { answers = v; posts.length = 0; }, set mailDown(v) { mailDown = v; } };
}
const LIVE = 'cs_live_selfservepaid001';
const paidEvent = (id = LIVE) => publishingEvent({ id });
const E_ENV = { ...ENV, ESIGN_SELFSERVE_SECRET: ESIGN_SECRET };
const go = (w, ev = paidEvent(), env = E_ENV) => run(ev, { env, stripe: w.stripe });
const OK = [200, { ok: true, already: false, delivered: true }];

test('E-SIGN PAID: the exact call (address, key, three fields), after the notice and the stamp; one mail; stamped confirmed', async () => {
	for (const make of [publishingEvent, translationEvent]) {
		const w = esignWorld([OK]);
		const r = await go(w, make({ id: LIVE }));
		assert.equal(r.status, 200);
		assert.equal(w.posts.length, 1);
		const { init, notifiedFirst } = w.posts[0];
		assert.equal(init.method, 'POST');
		assert.equal(init.headers['x-selfserve-key'], ESIGN_SECRET);
		assert.deepEqual(JSON.parse(init.body), {
			envelope_id: '11111111-2222-3333-4444-555555555555',
			payment_ref: LIVE,
			amount_cents: make === publishingEvent ? 14900 : 240000,
		});
		assert.ok(notifiedFirst, 'the payment is confirmed (upload opens) before the e-sign call');
		assert.equal(r.sent.length, 1);
		assert.doesNotMatch(r.sent[0].text, /countersign/i);
		assert.ok(r.stripe.sessions[LIVE].esign_confirmed_at);
		// the same event again: no second call, no second mail
		assert.equal((await go(w, make({ id: LIVE }))).status, 200);
		assert.equal(w.posts.length, 1);
		assert.equal(w.stripe.mail.length, 1);
	}
});
test('E-SIGN PAID: 503 then 200 is retried in the same delivery, with no failure mail', async () => {
	const w = esignWorld([[503, { ok: false, error: 'try_again' }], OK]);
	const r = await go(w);
	assert.equal(r.status, 200);
	assert.equal(w.posts.length, 2);
	assert.equal(r.sent.length, 1);
});
test('E-SIGN PAID: 503 every time = team told once, Stripe asked to redeliver, payment still confirmed; later success = resolved mail', async () => {
	const w = esignWorld([[503, { ok: false, error: 'delivery_failed', paid: true }]]);
	const r = await go(w);
	assert.equal(r.status, 503, 'Stripe redelivers');
	assert.equal(w.posts.length, 3);
	assert.ok(w.stripe.sessions[LIVE].notified_at, 'never blocks the payment confirmation');
	assert.equal(w.stripe.mail.length, 2);
	assert.equal(w.stripe.mail[1].to, 'orders@test');
	assert.match(w.stripe.mail[1].subject, /retrying/);
	assert.match(w.stripe.mail[1].text, /delivery_failed/);
	assert.equal((await go(w)).status, 503);
	assert.equal(w.stripe.mail.length, 2, 'a repeated failure is not mailed again');
	w.answers = [[200, { ok: true, already: true, delivered: true }]];
	assert.equal((await go(w)).status, 200);
	assert.equal(w.stripe.mail.length, 3);
	assert.match(w.stripe.mail[2].subject, /Resolved/);
	assert.equal(w.stripe.mail.filter((x) => /PROJECT STARTED/.test(x.subject)).length, 1, 'the start notice is never repeated');
});
test('E-SIGN PAID: a refusal (400/403/404/409) is final: one call, team told what to do, no redelivery', async () => {
	for (const [status, error] of [[400, 'bad_body'], [403, 'forbidden'], [404, 'not_found'], [409, 'amount_mismatch'], [409, 'already_paid_by_another_payment']]) {
		const w = esignWorld([[status, { ok: false, error }]]);
		const r = await go(w);
		assert.equal(r.status, 200, error);
		assert.equal(w.posts.length, 1, error);
		assert.equal(w.stripe.mail.length, 2, error);
		assert.match(w.stripe.mail[1].subject, /ACTION NEEDED/);
		assert.ok(w.stripe.mail[1].text.includes(error) && w.stripe.mail[1].text.includes(LIVE));
		assert.equal(w.stripe.sessions[LIVE].esign_confirmed_at, undefined);
	}
});
test('E-SIGN PAID: refusal after a retry is told too; a resend after the fix confirms', async () => {
	const w = esignWorld(['down']);
	assert.equal((await go(w)).status, 503);
	assert.equal(w.posts.length, 1, 'an unknown outcome is left to the redelivery');
	w.answers = [[409, { error: 'illegal_state' }]];
	assert.equal((await go(w)).status, 200);
	assert.match(w.stripe.mail[2].subject, /ACTION NEEDED/);
	w.answers = [OK];
	assert.equal((await go(w)).status, 200);
	assert.ok(w.stripe.sessions[LIVE].esign_confirmed_at);
});
test('E-SIGN PAID: no secret set, or a 200 that is not ok:true, is never silent', async () => {
	const none = esignWorld([OK]);
	assert.equal((await go(none, paidEvent(), ENV)).status, 503);
	assert.equal(none.posts.length, 0);
	assert.match(none.stripe.mail[1].text, /ESIGN_SELFSERVE_SECRET/);
	const html = esignWorld([[200, '<html>login</html>']]);
	assert.equal((await go(html)).status, 503);
	assert.equal(html.stripe.sessions[LIVE].esign_confirmed_at, undefined);
	assert.equal(html.stripe.mail.length, 2);
});
test('E-SIGN PAID: failure AND the failure mail not accepted = Stripe redelivers and the team is told then', async () => {
	const w = esignWorld([[409, { error: 'illegal_state' }]]);
	const inner = w.stripe.handle;
	w.stripe.handle = async (u, i) => {
		const res = await inner(u, i);
		if (String(u).includes('selfserve-paid')) w.mailDown = true; // mail breaks after the start notice
		return res;
	};
	assert.equal((await go(w)).status, 500);
	w.stripe.handle = inner;
	w.mailDown = false;
	assert.equal((await go(w)).status, 200);
	assert.match(w.stripe.mail.at(-1).subject, /ACTION NEEDED/);
});
test('E-SIGN PAID: never called for a test-mode payment, an unpaid session or a book order', async () => {
	const w = esignWorld([OK]);
	await go(w, paidEvent('cs_test_publishing009'));
	const live = paidEvent('cs_live_flaggedtest0001');
	live.data.object.livemode = false;
	await go(w, live);
	await go(w, publishingEvent({ id: 'cs_live_unpaid0000001', paid: false }));
	await go(w, printEvent({ site: 'smp', window: 'smp' }, { id: 'cs_live_print00000001' }));
	assert.equal(w.posts.length, 0);
});
test('picture book: the start notice says no word count is needed', async () => {
	const w = esignWorld([OK]);
	await go(w, publishingEvent({ id: LIVE, service: 'ebook-picture' }));
	assert.match(w.stripe.mail[0].text, /Quoted word count: \(not needed/);
});
