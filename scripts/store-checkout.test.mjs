// node --test scripts/store-checkout.test.mjs — /store-checkout (plan 3fb Phase 3) with Stripe mocked.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const A = 'https://spiritmediapublishing.com/store-checkout';
async function post(payload, { key = 'sk_test', origin } = {}) {
	const calls = [];
	let body = '';
	globalThis.fetch = async (url, init) => {
		calls.push(String(url));
		if (init?.method === 'POST') {
			body = init.body;
			return new Response(JSON.stringify({ url: 'https://stripe.test/s' }));
		}
		return new Response(JSON.stringify({ data: [] }));
	};
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const res = await onRequestPost({
		request: new Request(A, { method: 'POST', body: JSON.stringify(payload), headers: origin ? { origin } : {} }),
		env: key ? { STRIPE_STORE_SECRET_KEY: key } : {},
	});
	return { status: res.status, json: await res.json(), form: new URLSearchParams(body), calls, headers: res.headers };
}

test('an order form ON the FHB book page (Kevin L1999): CORS for FHB only, site=fhb, buyer returns to FHB', async () => {
	const r = await post(
		{ counts: { 'who-am-i-hb': 1 }, country: 'US', returnPath: '/books/who-am-i/', site: 'smp' },
		{ origin: 'https://fathersheartbible.com' },
	);
	assert.equal(r.status, 200);
	assert.equal(r.headers.get('access-control-allow-origin'), 'https://fathersheartbible.com');
	assert.equal(r.form.get('metadata[site]'), 'fhb', 'site derived from Origin, not the payload');
	assert.equal(r.form.get('success_url'), 'https://fathersheartbible.com/order?s={CHECKOUT_SESSION_ID}');
	assert.equal(r.form.get('cancel_url'), 'https://fathersheartbible.com/books/who-am-i/?order=canceled#order');
	// a preview of FHB returns to itself; the production Pages host is rewritten to the .com
	const p = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US', returnPath: '/books/who-am-i/' }, { origin: 'https://dev.fathersheartbible.pages.dev' });
	assert.equal(p.form.get('cancel_url'), 'https://dev.fathersheartbible.pages.dev/books/who-am-i/?order=canceled#order');
	const prod = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US', returnPath: '/books/who-am-i/' }, { origin: 'https://fathersheartbible.pages.dev' });
	assert.equal(prod.form.get('success_url'), 'https://fathersheartbible.com/order?s={CHECKOUT_SESSION_ID}');
});

test('a foreign Origin is refused with no CORS header and nothing sent to Stripe; preflight only for FHB', async () => {
	for (const origin of ['https://evil.example', 'https://fathersheartbible.com.evil.example', 'http://fathersheartbible.com']) {
		const r = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US' }, { origin });
		assert.equal(r.status, 403, origin);
		assert.equal(r.headers.get('access-control-allow-origin'), null);
		assert.equal(r.calls.length, 0);
	}
	const { onRequestOptions } = await import('../functions/store-checkout.ts');
	const ok = await onRequestOptions({ request: new Request(A, { method: 'OPTIONS', headers: { origin: 'https://fathersheartbible.com' } }) });
	assert.equal(ok.status, 204);
	assert.equal(ok.headers.get('access-control-allow-origin'), 'https://fathersheartbible.com');
	const no = await onRequestOptions({ request: new Request(A, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }) });
	assert.equal(no.status, 403);
	// same-origin (the SMP buy page) carries an Origin equal to itself: still served, no CORS header needed
	const same = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US', returnPath: '/books/who-am-i/buy/' }, { origin: 'https://spiritmediapublishing.com' });
	assert.equal(same.status, 200);
	assert.equal(same.form.get('metadata[site]'), 'smp');
});

test('a US book order becomes the engine session, returned to SMP, recorded per site + utm', async () => {
	const r = await post({
		counts: { 'who-am-i-pb': 2 },
		country: 'US',
		returnPath: '/books/who-am-i/buy/',
		site: 'fhb',
		utm: { source: 'fathersheartbible.com', medium: 'referral', campaign: 'buy-button', content: 'book-page' },
	});
	assert.equal(r.status, 200);
	assert.equal(r.json.url, 'https://stripe.test/s');
	const f = r.form;
	assert.equal(f.get('metadata[kind]'), 'dvc_print', 'fulfilment runs through FHB print-webhook');
	assert.equal(f.get('line_items[0][price_data][unit_amount]'), '1599');
	assert.equal(f.get('line_items[0][quantity]'), '2');
	assert.match(f.get('metadata[book_1]'), /^title=.*\|isbn=9798893075595\|format=Paperback\|qty=2\|unit_cents=1599\|/);
	assert.equal(f.get('success_url'), 'https://spiritmediapublishing.com/order?s={CHECKOUT_SESSION_ID}');
	assert.equal(f.get('cancel_url'), 'https://spiritmediapublishing.com/books/who-am-i/buy/?order=canceled#order');
	assert.equal(f.get('metadata[site]'), 'fhb');
	assert.equal(f.get('metadata[utm_campaign]'), 'buy-button');
	assert.equal(f.get('discounts[0][promotion_code]'), null, 'books never take the first-order coupon');
	assert.deepEqual(r.calls, ['https://api.stripe.com/v1/checkout/sessions'], 'no first-order lookup for books');
});

test('a Bible sells only in the FHB window: refused from an SMP page, sold from the FHB Bible box (Option C)', async () => {
	const r = await post({ counts: { 'moms-hb': 1 }, country: 'US' });
	assert.deepEqual([r.status, r.json.error, r.calls.length], [400, 'invalid_selection', 0]);
	const v = await post({ counts: { 'moms-hb': 1 }, country: 'US', site: 'vaneure' });
	assert.deepEqual([v.status, v.json.error], [400, 'invalid_selection']);
	const f = await post({ counts: { 'moms-hb': 1 }, country: 'US', returnPath: '/bibles/moms-bible/' }, { origin: 'https://fathersheartbible.com' });
	assert.equal(f.status, 200);
	assert.equal(f.headers.get('access-control-allow-origin'), 'https://fathersheartbible.com');
	assert.equal(f.form.get('cancel_url'), 'https://fathersheartbible.com/bibles/moms-bible/?order=canceled#order');
});

// ── OPTION C (Kevin 2026-11-16 "1 store SMP. 2 shop windows FHB and SMP") ─────────────────────────────────────────
const tagsOf = (f) => [f.get('metadata[site]'), f.get('metadata[window]'), f.get('metadata[family]')];
test('item 1: every session is tagged site + window + family (FHB Bible box, FHB book box, SMP book page, vaneure)', async () => {
	const fhbBible = await post({ counts: { 'moms-hb': 2 }, country: 'US' }, { origin: 'https://fathersheartbible.com' });
	assert.deepEqual(tagsOf(fhbBible.form), ['fhb', 'fhb', 'bible']);
	const fhbBook = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US', returnPath: '/books/who-am-i/' }, { origin: 'https://fathersheartbible.com' });
	assert.deepEqual(tagsOf(fhbBook.form), ['fhb', 'fhb', 'fh_book']);
	const smpBook = await post({ counts: { 'the-pyramid-principle-pb': 1 }, country: 'US' });
	assert.deepEqual(tagsOf(smpBook.form), ['smp', 'smp', 'smp_book']);
	const vaneure = await post({ counts: { 'the-pyramid-principle-pb': 1 }, country: 'US', site: 'vaneure' });
	assert.deepEqual(tagsOf(vaneure.form), ['vaneure', 'smp', 'smp_book']);
	const mixed = await post({ counts: { 'moms-pb': 1, 'who-am-i-hb': 1 }, country: 'US' }, { origin: 'https://fathersheartbible.com' });
	assert.deepEqual(tagsOf(mixed.form), ['fhb', 'fhb', 'bible+fh_book']);
});

test('item 1 FAILURE PATH: a session without the tags FAILS — refused 500 untagged, nothing sent to Stripe', async () => {
	const { createSession, smpCheckoutForm } = await import('../functions/store-checkout.ts');
	const calls = [];
	globalThis.fetch = async (url) => (calls.push(String(url)), new Response(JSON.stringify({ url: 'https://stripe.test/s', data: [] })));
	const r = await smpCheckoutForm({ counts: { 'moms-hb': 1 }, country: 'US', site: 'fhb' }, 'https://fathersheartbible.com/store-checkout', 'sk_test');
	assert.ok('form' in r);
	for (const k of ['metadata[site]', 'metadata[window]', 'metadata[family]']) {
		const untagged = { ...r.form };
		delete untagged[k];
		calls.length = 0;
		const s = await createSession(untagged, 'sk_test');
		assert.deepEqual([s.status, s.body.error, calls.length], [500, 'untagged', 0], `without ${k}`);
	}
	calls.length = 0;
	const ok = await createSession(r.form, 'sk_test');
	assert.deepEqual([ok.status, calls], [200, ['https://api.stripe.com/v1/checkout/sessions']], 'the tagged form is sent');
});

// item 2 PARITY: the FHB Bible box used to post to FHB /dvc-checkout; it now posts here. For the fixed carts FHB's parity
// gate uses (scripts/fixtures/fhb-dvc-checkout-golden.json = FHB scripts/fixtures/store-engine-golden.json, sha256
// 2feaa8fa…, recorded on /dvc-checkout), this endpoint must send the BYTE-IDENTICAL Stripe request and the same Stripe
// calls in the same order. The only permitted difference: the three Option C tags appended at the end.
const CARTS = [
	{ id: 'bible-us-volume', counts: { 'moms-hb': 12 }, email: 'x@y.co', country: 'US', repeat: true },
	{ id: 'bible-us-first-order', counts: { 'moms-hb': 1 }, email: 'new@y.co', country: 'US' },
	{ id: 'book-us', counts: { 'who-am-i-pb': 2 }, email: 'new@y.co', country: 'US' },
	{ id: 'mixed-us-first-order', counts: { 'moms-pb': 1, 'beloved-identity-pb': 1, 'who-am-i-hb': 1 }, email: 'new@y.co', country: 'US', returnPath: '/books/who-am-i/' },
	// far-band carts MOVED PH -> ID 2026-12-03 (PH now ships by the Buyandship forwarder route, Kevin 2026-12-03): the only
	// change to the golden = allowed_countries PH->ID, bible_1 country=PH->ID, handling description Philippines->Indonesia
	// (ID is far band, FAR route, ZONE_MAX 73.34 = PH's old cost; mapping those back reproduces the old golden byte for byte).
	{ id: 'far-band-first-order', counts: { 'moms-hb': 3 }, email: 'new@y.co', country: 'ID' },
	{ id: 'far-band-bulk-refused', counts: { 'moms-hb': 10 }, email: 'new@y.co', country: 'ID' },
	{ id: 'intl-gb-mixed-handling', counts: { 'moms-hb': 2, 'moms-pb': 3 }, email: 'new@y.co', country: 'GB', returnPath: '/print/order/' },
	{ id: 'intl-gb-volume-repeat', counts: { 'moms-pb': 30 }, email: 'x@y.co', country: 'GB', repeat: true },
	// book-abroad golden UPDATED 2026-11-28 (never above list): 8.49 + 7.99 fee = 16.48 > list 9.99 + 5.99 = 15.98, so the first
	// order is now charged list + list fee, offer none. The only change to the golden: those amounts + net_usd.
	// TAX CODES golden UPDATED 2026-12-02 (Kevin "1 impliment 1-5 above"): line-item tax codes ONLY — Bible lines txcd_99999999 ->
	// txcd_35010410, book lines -> txcd_35010000, handling lines txcd_92010001 -> txcd_92010004. Mapping those back reproduces the old golden byte for byte.
	{ id: 'book-abroad', counts: { 'beloved-identity-pb': 1 }, email: 'new@y.co', country: 'DE' },
	// US delivery golden UPDATED 2026-12-07 (pmshipping, accuracy): US economy handlingDays [2,3] -> [3,5], MEASURED on 11 RIAB
	// Standard Ground orders (Ingram dispatch 2-7 business days, typical 3-4). The only change to the golden: the five US bodies'
	// shipping_options[0] delivery_estimate 7-10 -> 8-12. Mapping those back reproduces the old golden byte for byte.
	{ id: 'empty', counts: {}, email: 'new@y.co', country: 'US' },
	{ id: 'no-email', counts: { 'moms-pb': 5 }, email: '', country: 'US', returnPath: '/bibles/spanish-bible/' },
];
const SELLER = /(&custom_text%5Bsubmit%5D%5Bmessage%5D=|%20|\+)Sold(%20|\+)and(%20|\+)shipped(%20|\+)by(%20|\+)Spirit(%20|\+)Media(%20|\+)Publishing\./;
const TAGS_TAIL = /&metadata%5Bsite%5D=fhb&metadata%5Bwindow%5D=fhb&metadata%5Bfamily%5D=[a-z_%2B]+$/;
test('item 2: FHB Bible box carts -> /store-checkout send the IDENTICAL Stripe request /dvc-checkout sent (+ tags only)', async () => {
	const fs = await import('node:fs');
	const want = JSON.parse(fs.readFileSync(new URL('./fixtures/fhb-dvc-checkout-golden.json', import.meta.url), 'utf8'));
	assert.deepEqual(CARTS.map((c) => c.id), Object.keys(want));
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const day = (v) => JSON.parse(JSON.stringify(v).replace(/date%3D\d{4}-\d\d-\d\d|date=\d{4}-\d\d-\d\d/g, 'date=<day>'));
	for (const c of CARTS) {
		const calls = [];
		let body = '';
		globalThis.fetch = async (url, init) => {
			const u = String(url);
			calls.push(`${init?.method ?? 'GET'} ${u}`);
			const j = (o) => new Response(JSON.stringify(o), { status: 200 });
			if (u.includes('promotion_codes')) return j({ data: [{ id: 'promo_1', coupon: { valid: true, percent_off: 15 } }] });
			if (u.includes('checkout/sessions') && init?.method === 'POST') {
				body = init.body;
				return j({ url: 'https://stripe.test/x' });
			}
			if (u.includes('checkout/sessions')) return j({ data: c.repeat ? [{ payment_status: 'paid', metadata: { kind: 'dvc_print' } }] : [] });
			return j({ data: [] });
		};
		// exactly what the Bible box (FHB src/scripts/order-form.ts) posts, from the FHB page
		const res = await onRequestPost({
			request: new Request(A, {
				method: 'POST',
				headers: { origin: 'https://fathersheartbible.com' },
				body: JSON.stringify({ counts: c.counts, email: c.email, country: c.country, returnPath: c.returnPath, site: 'fhb' }),
			}),
			env: { STRIPE_STORE_SECRET_KEY: 'sk_test' },
		});
		const got = { status: res.status, json: await res.json(), calls, body };
		if (body) {
			assert.match(got.body, TAGS_TAIL, `${c.id}: tags at the end`);
			got.body = got.body.replace(TAGS_TAIL, '');
			// Kevin 2026-11-24 ~19:4xZ ("d b"): the ONE intended addition since the golden = the seller line on the checkout page.
			assert.match(got.body, SELLER, `${c.id}: seller line on the Stripe page`);
			got.body = got.body.replace(SELLER, '');
		}
		assert.deepEqual(day(got), day(want[c.id]), `cart ${c.id}: Stripe request differs from /dvc-checkout`);
	}
});

test('item 2: the FHB Bible box first-order check answers from the store (FHB origin only, CORS), SMP pages get unknown', async () => {
	const store = new Map();
	globalThis.caches = { default: { match: async (k) => store.get(String(k.url ?? k)), put: async (k, v) => void store.set(String(k.url ?? k), v) } };
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const calls = [];
	const ask = async (origin) => {
		globalThis.fetch = async (url, init) => {
			calls.push(`${init?.method ?? 'GET'} ${url}`);
			// a live WELCOME15 at 15%, and no paid store session for this email
			return new Response(JSON.stringify(String(url).includes('promotion_codes') ? { data: [{ id: 'promo_1', coupon: { valid: true, percent_off: 15 } }] } : { data: [] }));
		};
		const res = await onRequestPost({
			request: new Request(A, { method: 'POST', headers: { origin }, body: JSON.stringify({ firstOrderCheck: true, email: 'new@y.co' }) }),
			env: { STRIPE_STORE_SECRET_KEY: 'sk_test' },
		});
		return { json: await res.json(), headers: res.headers };
	};
	try {
		const first = await ask('https://fathersheartbible.com');
		assert.equal(first.headers.get('access-control-allow-origin'), 'https://fathersheartbible.com');
		assert.equal(first.json.status, 'first', 'a new email gets the first-order answer');
		assert.equal(calls.filter((u) => u.startsWith('POST')).length, 0, 'a lookup creates no session');
		const smp = await ask('https://spiritmediapublishing.com');
		assert.equal(smp.json.status, 'unknown');
	} finally {
		delete globalThis.caches;
	}
});

test('an unknown site falls back to smp; a returnPath outside the allowlist cannot redirect elsewhere', async () => {
	const r = await post({ counts: { 'beloved-identity-pb': 1 }, country: 'US', site: 'evil', returnPath: 'https://evil.example/' });
	assert.equal(r.form.get('metadata[site]'), 'smp');
	assert.match(r.form.get('cancel_url'), /^https:\/\/spiritmediapublishing\.com\//);
});

test('no Stripe key bound -> disabled, nothing sent', async () => {
	const r = await post({ counts: { 'who-am-i-hb': 1 }, country: 'US' }, { key: '' });
	assert.equal(r.json.disabled, true);
	assert.equal(r.calls.length, 0);
});

test('the first-order check answers unknown (books never take the 15%)', async () => {
	const r = await post({ firstOrderCheck: true, email: 'a@b.co' });
	assert.equal(r.json.status, 'unknown');
});

test('/order shows a paid order read live from Stripe; a bad reference gets a 404 page, never a crash', async () => {
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ id: 'cs_live_abcdefghijklmnop', payment_status: 'paid', currency: 'usd', amount_total: 3198,
			line_items: { data: [{ description: 'Who Am I? <b>PB</b>', quantity: 2, amount_total: 3198 }] },
			shipping_details: { name: 'A Reader', address: { city: 'Cary', state: 'NC', country: 'US' } } }));
	const { onRequestGet } = await import('../functions/order.ts');
	const ok = await onRequestGet({ request: new Request('https://spiritmediapublishing.com/order?s=cs_live_abcdefghijklmnop'), env: { STRIPE_STORE_SECRET_KEY: 'k' } });
	const h = await ok.text();
	assert.equal(ok.status, 200);
	assert.match(h, /Thank you for your order/);
	assert.match(h, /\$31\.98/);
	assert.match(h, /&lt;b&gt;PB&lt;\/b&gt;/, 'escaped');
	assert.match(h, /noindex,nofollow/);
	const bad = await onRequestGet({ request: new Request('https://spiritmediapublishing.com/order?s=x"><script>'), env: { STRIPE_STORE_SECRET_KEY: 'k' } });
	assert.equal(bad.status, 404);
	// Option C item 9 (Kevin 2026-11-16 CONTACT US rule): a "Contact us" button to hello@, the address never printed
	const printed = (x) => x.replace(/href="[^"]*"/g, '').includes('@spiritmediapublishing.com');
	globalThis.fetch = async () => new Response('down', { status: 500 });
	const down = await onRequestGet({ request: new Request('https://spiritmediapublishing.com/order?s=cs_live_abcdefghijklmnop'), env: { STRIPE_STORE_SECRET_KEY: 'k' } });
	for (const [k, x] of [['paid', h], ['not found', await bad.text()], ['stripe down', await down.text()]]) {
		assert.match(x, /<a class="contact" href="mailto:hello@spiritmediapublishing\.com[^"]*">Contact us<\/a>/, `${k}: Contact us button`);
		assert.equal(printed(x), false, `${k}: the address is printed`);
	}
	assert.equal(printed('<a href="mailto:hello@spiritmediapublishing.com">hello@spiritmediapublishing.com</a>'), true, 'the check catches it');
});

// Books M4 (pmseoaeo 22:53Z; Kevin approved SMP book pages 11-13) + ONE PAGE PER BOOK (Kevin via pmseoaeo 23:19Z: "All I
// see is check out form? Where is the page?"; "Never render internal wording or TBD").
const LEAK = /\b(the Doc\b|Doc (says|lists|calls|describes|names|files|suggests|audience|has)|per the Doc|\(Doc\b|sheet\.json|the sheet\b|the page (makes|attributes|does|publishes|names|claims)|makes no claim|the interior (has|mentions|names|is)|\d+ mentions\b|mentions? [\w' ]{1,24} \d+ times|TBD\b|OMIT\b|UNMEASURED|unconfirmed|pmpublish|pmprint|pmseoaeo|PROPOSED\b|lead term|search volume|unit \d[a-z]{2}\b|no subtitle|live listing|the Record\b|printed on the interior|\[slot\b)/i; // 3gs: a '[Slot: ...]' placeholder reached LOVE God's Way's author bio. 3ge: a Record 'subtitle' of '(no subtitle)' rendered under the h1
// DUPLICATE RULE (store-168 item 2, Kevin 2026-11-16 "SMP not FHB will be #1 retailer ..."; brief: FH books KEEP the FHB
// canonical, the SMP page is the retail listing with rel=canonical -> FHB; every other SMP book page is self-canonical).
// canonicalErrs() is the ONE check, used on the built pages below and proven to fail on a wrong canonical.
const canonicalOf = (html) => [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((m) => m[1]);
const canonicalErrs = (slug, html, want) => {
	const got = canonicalOf(html);
	const errs = [];
	if (got.length !== 1) errs.push(`${slug}: ${got.length} canonical tags`);
	else if (got[0] !== want) errs.push(`${slug}: canonical ${got[0]}, want ${want}`);
	// a page whose canonical is elsewhere declares no merchant listing of its own in its JSON-LD (one listing per GTIN).
	// Only ld+json counts: the plain application/json #smp-retail-offers block feeding the SMP Merchant feed is not markup.
	const ld = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join(' ');
	if (want !== `https://spiritmediapublishing.com/books/${slug}/` && /"@type":(\["Book","Product"\]|"Product")|"@type":"Offer"/.test(ld))
		errs.push(`${slug}: canonical is elsewhere but the page declares Product/Offer`);
	return errs;
};
test('duplicate rule check FAILS on a wrong canonical (proof the gate can reject)', () => {
	const fhb = 'https://fathersheartbible.com/books/who-am-i/';
	const smp = 'https://spiritmediapublishing.com/books/who-am-i/';
	assert.deepEqual(canonicalErrs('who-am-i', `<link rel="canonical" href="${fhb}">`, fhb), []);
	assert.equal(canonicalErrs('who-am-i', `<link rel="canonical" href="${smp}">`, fhb).length, 1, 'SMP self-canonical on an FH book must fail');
	assert.equal(canonicalErrs('who-am-i', '<p>no tag</p>', fhb).length, 1, 'a missing canonical must fail');
	assert.equal(canonicalErrs('who-am-i', `<link rel="canonical" href="${fhb}"><script type="application/ld+json">{"@type":["Book","Product"]}</script>`, fhb).length, 1, 'Product markup on a non-canonical page must fail');
	assert.deepEqual(canonicalErrs('who-am-i', `<link rel="canonical" href="${fhb}"><script type="application/json" id="smp-retail-offers">[{"offers":{"@type":"Offer"}}]</script>`, fhb), [], 'the feed data block is not markup');
	assert.deepEqual(canonicalErrs('gifts', '<link rel="canonical" href="https://spiritmediapublishing.com/books/gifts/">', 'https://spiritmediapublishing.com/books/gifts/'), []);
	assert.equal(canonicalErrs('gifts', '<link rel="canonical" href="https://fathersheartbible.com/books/gifts/">', 'https://spiritmediapublishing.com/books/gifts/').length, 1, 'an SMP book pointing away must fail');
});
const textOf = (h) => h.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// DIGITAL-ONLY (Kevin 2026-11-16 17:15Z "book page for every book ... even if we can't sell it like the audiobook"): a book
// with no store SKU and a live listing in src/data/books/retailer-links.json carries ONE calm retailer button in place of
// the order box ("Buy the eBook" / "Listen on Audible" -> that listing), Keep shopping, and nothing to ship: no order form,
// no offer line, no marquee, no email field, no pending note. digitalErrs() is the ONE check, used on the built pages and
// proven to fail on a digital page with no retailer button.
const RETAIL = JSON.parse(fs.readFileSync(new URL('../src/data/books/retailer-links.json', import.meta.url), 'utf8')).links;
// OWN-ACCOUNT authors (Kevin 2026-11-18, src/data/books/author-accounts.json): the book lives in the AUTHOR's own accounts,
// so the page sells nothing and its ONE retailer button is "Buy on <store>" -> the author's own listing (same digitalErrs check).
const OWN = JSON.parse(fs.readFileSync(new URL('../src/data/books/author-accounts.json', import.meta.url), 'utf8')).books;
const retailOf = (slug) => (OWN[slug] ? { kind: 'print', href: OWN[slug].href, store: OWN[slug].store } : RETAIL[slug]);
// BUY ON AMAZON (Kevin 2026-12-08 14:12Z "Swap our buy for their Amazon."): book-skus.json pending rows with sku_status "amazon"
// (author titles not on Ingram). Their page sells no print of ours: one "Buy on Amazon" button per format with a live listing.
const AMAZON = Object.entries(JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).pending ?? {})
	.filter(([, r]) => r.sku_status === 'amazon')
	.reduce((m, [sku, r]) => ((m[r.book] ??= []).push({ sku, format: r.format, href: r.amazon_url }), m), {});
const AZ_FMT_FR_ES = { Paperback: ['Broché', 'Tapa blanda'], Hardback: ['Relié', 'Tapa dura'] };
const AMAZON_BTN = /<a class="br-btn"[^>]*data-retailer="amazon"[^>]*>[\s\S]*?<\/a>/g;
const amazonErrs = (slug, main, rows) => {
	const errs = [];
	const want = rows.filter((r) => r.href);
	// the Associates tag is appended at build (01f3472, smp-amazon-link) when AMAZON_ASSOCIATES_TAG is set: compare without it
	const untag = (h) => h.replace(/[?&]tag=[\w-]+$/, "");
	const btns = [...main.matchAll(/<a class="br-btn" href="([^"]+)"[^>]*data-retailer="amazon"[^>]*>([^<]*)/g)].map((m) => ({ href: untag(m[1]), label: m[2].trim() }));
	if (btns.length !== want.length) errs.push(`${slug}: ${btns.length} Amazon buttons, want ${want.length}`);
	for (const r of want) {
		const b = btns.find((x) => x.href === r.href);
		if (!b) errs.push(`${slug}: no Amazon button to ${r.href} (${r.format})`);
		else if (!/^(Buy on Amazon|Comprar en Amazon|Acheter sur Amazon)/.test(b.label) || (want.length > 1 && ![r.format, ...(AZ_FMT_FR_ES[r.format] ?? [])].some((f) => b.label.includes(f)))) errs.push(`${slug}: Amazon label "${b.label}" for ${r.format}`);
	}
	for (const r of rows) if (new RegExp(`name="${r.sku}"`).test(main)) errs.push(`${slug}: ${r.sku} still orderable from us`);
	return errs;
};
test('amazon check FAILS on a missing, misdirected or unlabelled button and on a print row still sold here (proof the gate can reject)', () => {
	const rows = [{ sku: 'x-pb', format: 'Paperback', href: 'https://www.amazon.com/dp/1111111111' }, { sku: 'x-hb', format: 'Hardback', href: 'https://www.amazon.com/dp/2222222222' }, { sku: 'x-hc', format: 'Large', href: null }];
	const good = rows.filter((r) => r.href).map((r) => `<a class="br-btn" href="${r.href}" rel="noopener" target="_blank" data-retailer="amazon" data-format="${r.format}">Buy on Amazon · ${r.format} →</a>`).join('');
	assert.deepEqual(amazonErrs('x', good, rows), []);
	assert.ok(amazonErrs('x', good.replace(/<a[^>]*2222222222[\s\S]*?<\/a>/, ''), rows).length, 'a missing button must fail');
	assert.ok(amazonErrs('x', good.replace('1111111111', '9999999999'), rows).length, 'a wrong listing must fail');
	assert.ok(amazonErrs('x', good.replace('Buy on Amazon · Paperback', 'Buy now'), rows).length, 'a wrong label must fail');
	assert.ok(amazonErrs('x', good + '<input name="x-pb">', rows).length, 'a print row still sold here must fail');
});
const RETAIL_LABEL = { ebook: 'Buy the eBook', audiobook: 'Listen on Audible', print: 'Buy on Amazon →' };
// the button's visible label; its new-tab notice (.xsite-sr "(opens in a new tab)", src/lib/xsite.ts) is read separately
const RETAIL_BTN = /<a class="br-btn"[^>]*href="([^"]+)"[^>]*>([^<]*)(?:<span class="xsite-sr">[^<]*<\/span>)?<\/a>|<a[^>]*href="([^"]+)"[^>]*class="br-btn"[^>]*>([^<]*)(?:<span class="xsite-sr">[^<]*<\/span>)?<\/a>/g;
const digitalErrs = (slug, main, row) => {
	const errs = [];
	// Amazon hrefs carry the build-time Associates tag (01f3472) when AMAZON_ASSOCIATES_TAG is set: compare without it
	const btns = [...main.matchAll(RETAIL_BTN)].map((m) => ({ href: (m[1] ?? m[3]).replace(/^(https:\/\/www\.amazon\.[^?]+)[?&]tag=[\w-]+$/, "$1"), label: (m[2] ?? m[4]).trim() }));
	if (btns.length !== 1) errs.push(`${slug}: ${btns.length} retailer buttons, want 1`);
	else {
		if (btns[0].href !== row.href) errs.push(`${slug}: retailer button -> ${btns[0].href}, want ${row.href}`);
		if (btns[0].label !== RETAIL_LABEL[row.kind]) errs.push(`${slug}: retailer label "${btns[0].label}", want "${RETAIL_LABEL[row.kind]}"`);
	}
	if (!/id="order"[^>]*data-status="digital"/.test(main)) errs.push(`${slug}: no #order retailer box`);
	if (!/aria-label="Keep shopping"/.test(main)) errs.push(`${slug}: no Keep shopping`);
	if (/<form id="order"/.test(main)) errs.push(`${slug}: an order form on a digital-only page`);
	if (/class="bo-offer"|class="bo-marquee"/.test(main)) errs.push(`${slug}: offer line / marquee on a digital-only page (nothing to ship)`);
	if (/<input[^>]+type="email"/.test(noReviews(main))) errs.push(`${slug}: email field on a digital-only page`);
	if (/Available soon from our store\./.test(main)) errs.push(`${slug}: pending note on a digital-only page`);
	if (/class="[^"]*\bbtn-primary\b[^"]*"[^>]*>\s*Order\s*</.test(main)) errs.push(`${slug}: an Order button with nothing to order`);
	return errs;
};
test('digital-only check FAILS on a digital page with no retailer button (proof the gate can reject)', () => {
	const row = RETAIL['the-sunday-scaries'];
	const good = `<main><div id="order" class="br-wrap" data-status="digital" data-kind="audiobook"><a class="br-btn" href="${row.href}" rel="noopener" target="_blank" data-retailer="audiobook">Listen on Audible</a></div><nav class="br-shop" aria-label="Keep shopping"></nav></main>`;
	assert.deepEqual(digitalErrs('the-sunday-scaries', good, row), []);
	const noBtn = good.replace(/<a class="br-btn"[\s\S]*?<\/a>/, '');
	assert.ok(digitalErrs('the-sunday-scaries', noBtn, row).some((e) => /0 retailer buttons/.test(e)), 'a digital page with no retailer button must fail');
	assert.ok(digitalErrs('the-sunday-scaries', good.replace(row.href, 'https://www.amazon.com/dp/B000000000'), row).length, 'a button to the wrong listing must fail');
	assert.ok(digitalErrs('the-sunday-scaries', good.replace('Listen on Audible', 'Buy now'), row).length, 'a wrong label must fail');
	assert.ok(digitalErrs('the-sunday-scaries', good.replace('</main>', '<p class="bo-offer">x</p></main>'), row).length, 'an offer line must fail');
	assert.ok(digitalErrs('the-sunday-scaries', good.replace('</main>', '<input id="e" type="email"></main>'), row).length, 'an email field must fail');
	assert.ok(digitalErrs('the-sunday-scaries', good.replace(' aria-label="Keep shopping"', ''), row).length, 'no Keep shopping must fail');
});
// EBOOKS (Kevin 2026-11-16 "We point to our own ebook sales"). An eBook-only page carries the EBOOK-ONLY order box in place
// of the retailer button: email field + the 15% offer line, NO shipping line, NO marquee, NO Ship to, one eBook row at
// the registry price, Keep shopping. A title still in KDP Select keeps its retailer button. ebookOnlyErrs() is the ONE
// check, used on the built pages and proven to fail below.
const EBOOKS = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).ebooks ?? {};
const today = new Date().toISOString().slice(0, 10);
const ebookOnSale = (slug) => {
	const e = EBOOKS[`${slug}-ebook`];
	return e && e.book === slug && (!e.select_until || today >= e.select_until) ? e : null;
};
// The TBL review block (src/components/TblReviews.astro) has a form of its own with a Country box and a Send button; it sells
// nothing, so ONLY the three checks that look for a ship-to box, an order email box or a buy button read the page without it.
const noReviews = (main) => main.replace(/<section[^>]*\sid="reader-reviews"[\s\S]*?<\/section>/, '');
const ebookOnlyErrs = (slug, main, row) => {
	const errs = [];
	if (!/<form id="order"[^>]*data-status="ebook"/.test(main)) errs.push(`${slug}: no ebook-only order form`);
	if (!new RegExp(`name="${slug}-ebook"[^>]*max="1"`).test(main)) errs.push(`${slug}: no eBook row`);
	if (!main.includes(`$${(row.list_cents / 100).toFixed(2)}`)) errs.push(`${slug}: eBook price $${(row.list_cents / 100).toFixed(2)} not shown`);
	if (!/<input[^>]+type="email"/.test(main)) errs.push(`${slug}: no email field`);
	// FHB-only 15% (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books."): an SMP book's eBook shows NO first-order
	// offer at all; an FHB eBook keeps the offer line (was: every eBook-only box carried it)
	if (row.owner_site === 'smp') {
		if (/first order|first-order|15% off/i.test(main.replace(/data-msgs="[^"]*"/g, ''))) errs.push(`${slug}: first-order 15% shown on an SMP eBook`);
	} else if (!/<p class="bo-offer"[^>]*>\s*15% off first order\s*</.test(main)) errs.push(`${slug}: no 15% offer line (or it carries shipping)`);
	if (/class="bo-marquee"/.test(main)) errs.push(`${slug}: marquee on an eBook-only page (nothing ships)`);
	if (/[Ff]ree standard shipping|name="country"/.test(noReviews(main))) errs.push(`${slug}: shipping line / Ship to on an eBook-only page`);
	// a Buy-on-Amazon PRINT button (AMAZON) may sit beside our eBook; any other retailer button may not
	if (/<a class="br-btn"(?![^>]*data-retailer="amazon")/.test(main)) errs.push(`${slug}: retailer button beside our own eBook sale`);
	if (!/aria-label="(Keep shopping|Seguir comprando|Continuer vos achats)"/.test(main)) errs.push(`${slug}: no Keep shopping`);
	return errs;
};
test('ebook-only check FAILS on a page with a marquee, a shipping line, no email, no offer, a retailer button (proof the gate can reject)', () => {
	const row = { list_cents: 699 };
	const good = '<main><p class="bo-offer">15% off first order</p><form id="order" class="bo-wrap" data-box data-slug="x" data-status="ebook" data-ebook="x-ebook"><input class="bo-qty__in" type="number" name="x-ebook" min="0" max="1" value="1"><b>$6.99</b><input id="e" type="email"></form><nav aria-label="Keep shopping"></nav></main>';
	assert.deepEqual(ebookOnlyErrs('x', good, row), []);
	for (const [why, bad] of [
		['marquee', good.replace('</main>', '<div class="bo-marquee"></div></main>')],
		['shipping line', good.replace('15% off first order', '15% off first order + free standard shipping to 20 countries')],
		['ship to', good.replace('</form>', '<select name="country"></select></form>')],
		['no email', good.replace('<input id="e" type="email">', '')],
		['no offer line', good.replace('<p class="bo-offer">15% off first order</p>', '')],
		['retailer button', good.replace('</main>', '<a class="br-btn" href="https://www.amazon.com/dp/B0X">Buy the eBook</a></main>')],
		['wrong price', good.replace('$6.99', '$9.99')],
		['no eBook row', good.replace('name="x-ebook"', 'name="x-pb"')],
	]) assert.ok(ebookOnlyErrs('x', bad, row).length, `${why} must fail`);
	// an SMP eBook (owner_site smp): no offer line passes, the 15% offer line FAILS
	const smpRow = { list_cents: 699, owner_site: 'smp' };
	const smpGood = good.replace('<p class="bo-offer">15% off first order</p>', '');
	assert.deepEqual(ebookOnlyErrs('x', smpGood, smpRow), []);
	assert.ok(ebookOnlyErrs('x', good, smpRow).length, 'a 15% offer on an SMP eBook must fail');
});
test('store-checkout routes an eBook cart to the engine eBook form (no shipping); print + eBook = ONE print checkout', async () => {
	const { EBOOK_SKUS } = await import('../src/store-engine/lib/storeEngine.ts');
	EBOOK_SKUS['fixture-book-ebook'] = { title: 'Fixture Book', isbn: '', listCents: 599, bookSlug: 'fixture-book', img: null, selectUntil: null };
	try {
		const r = await post({ counts: { 'fixture-book-ebook': 1 }, email: 'a@y.co', returnPath: '/books/fixture-book/', site: 'smp' });
		assert.equal(r.status, 200, JSON.stringify(r.json));
		assert.equal(r.form.get('metadata[kind]'), 'ebook_direct');
		assert.equal(r.form.get('metadata[ebook_sku]'), 'fixture-book-ebook');
		assert.equal(r.form.get('metadata[family]'), 'smp_ebook');
		assert.equal(r.form.get('metadata[window]'), 'smp');
		assert.ok(![...r.form.keys()].some((k) => /shipping/.test(k)), 'no shipping on an eBook');
		// ONE CHECKOUT (plan s8d #3, was refused as ebook_separate): one print session, the eBook as one more line
		const mixed = await post({ counts: { 'fixture-book-ebook': 1, 'gods-dream-pb': 1 }, country: 'US', email: 'a@y.co', site: 'smp' });
		assert.equal(mixed.status, 200, JSON.stringify(mixed.json));
		assert.equal(mixed.form.get('metadata[kind]'), 'dvc_print', 'the shipper desk ingests it');
		assert.equal(mixed.form.get('metadata[ebook_sku]'), 'fixture-book-ebook');
		assert.ok(!String(mixed.form.get('metadata[breakdown]')).includes('fixture-book-ebook'), 'print lines only to Ingram');
		assert.ok([...mixed.form.values()].includes('Fixture Book — eBook'), 'the eBook line');
		// still refused: two copies of the eBook (nothing sent to Stripe)
		const two = await post({ counts: { 'fixture-book-ebook': 2, 'gods-dream-pb': 1 }, country: 'US', site: 'smp' });
		assert.equal(two.status, 400);
		assert.equal(two.json.error, 'ebook_separate');
		assert.equal(two.form.toString(), '', 'nothing sent to Stripe');
	} finally {
		delete EBOOK_SKUS['fixture-book-ebook'];
	}
});
// MOVED (map smp-store-one-home-v1 move 3, Kevin 2026-11-20 ~18:51Z): SMP /ebook-download no longer forwards to FHB; it
// serves from its own R2 binding (scripts/ebook-download.test.mjs). This guards against the proxy coming back.
test('/ebook-download on SMP serves itself: it never forwards to FHB', async () => {
	const { onRequestGet } = await import('../functions/ebook-download.ts');
	const seen = [];
	globalThis.fetch = async (u) => {
		seen.push(String(u));
		return new Response('{"error":{}}', { status: 404 });
	};
	const r = await onRequestGet({ request: new Request('https://spiritmediapublishing.com/ebook-download?s=cs_test_1234567890&e=a-ebook&t=SIG&v=2&dl=epub'), env: { STRIPE_STORE_SECRET_KEY: 'k', EBOOK_LINK_SECRET: 's', STORE_EBOOK: { get: async () => null } } });
	assert.equal(r.status, 403, 'a bad signature is refused here');
	assert.deepEqual(seen.filter((u) => /fathersheartbible/.test(u)), [], 'nothing goes to FHB');
});
test('book pages: one full page per book; order form ON the sellable ones; no internal wording; no Offer while unsellable; calm', async () => {
	const fs = await import('node:fs');
	const set = JSON.parse(fs.readFileSync(new URL('../src/data/books/shipset-v2.json', import.meta.url), 'utf8'));
	const sold = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/books.json', import.meta.url), 'utf8')).books;
	const dist = new URL('../dist/books/', import.meta.url);
	const REG = (await import('../src/store-engine/lib/order-pricing.ts')).SOLD_ROWS; // the print rows on sale
	assert.equal(set.titles.length, 151); // + 1 (Plus jamais la même, French edition of Forever Changed: PRIVATE preview entry, not in pages-live.json, no skus) // + 1 (Beloved Daily, Kevin L5458 2026-12-22: page, eBook sold now, PB pending Ingram) + 1 (Co-Co, alias la perrita Lázaro, Kevin L4752 2026-12-11: Spanish edition page, Buy on Amazon until Ingram) + 1 (Make Me Feel Important, Kevin 2026-11-24: pre-order page, PB + HB sold now, ships at release) + 30 (3fu) + 8 (3gc) + 6 (3ge) + 5 (3gf) + 1 (3gi) + 3 (3gk) + 2 (3gl) + 5 (3gs) + 84 (pmprint lane 5, 2026-11-16: lane-0 intake PRINT + DIGITAL-ONLY) + 1 (Outrageously Loved, Kevin 2026-11-20: page + bulk tiers, not sold yet) + 2 (Seed of David Book Two + Your Time, Kevin 2026-11-16 'we want book page for every book for SEO/AEO even if we can't sell it', worker L 2026-11-21)
	// BOOK PAGES SWITCH: production builds only Kevin-approved pages (src/data/books/pages-live.json);
	// a BOOKS_PREVIEW_ALL=1 preview builds every one. An unapproved page that builds on production fails here.
	const ALL = process.env.BOOKS_PREVIEW_ALL === '1';
	const LIVE = JSON.parse(fs.readFileSync(new URL('../src/data/books/pages-live.json', import.meta.url), 'utf8')).slugs;
	const titles = set.titles.filter((t) => ALL || LIVE.includes(t.slug));
	if (!ALL) for (const t of set.titles.filter((x) => !LIVE.includes(x.slug))) assert.ok(!fs.existsSync(new URL(`${t.slug}/index.html`, dist)), `${t.slug}: not approved, must not build on production`);
	const read = (slug) => fs.readFileSync(new URL(`${slug}/index.html`, dist), 'utf8');
	const mainOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
	for (const t of titles) {
		const html = read(t.slug);
		const main = mainOf(html);
		assert.ok(main.length > 500, `${t.slug}: <main> found`);
		assert.deepEqual(canonicalErrs(t.slug, html, `https://spiritmediapublishing.com/books/${t.slug}/`), [], `${t.slug}: SMP book self-canonical`);
		assert.match(main, /<h1[^>]*>/, `${t.slug}: h1`);
		// Offers only where the store sells (Book+Product per format, riab-pilot 2026-11-14), each at the registry's list
		// price; a page that sells nothing declares none.
		const offers = [...html.matchAll(/"@type":"Offer","price":"([\d.]+)".*?"sku":"([^"]+)"/g)];
		// S15 (2026-12-01): an eBook-only page (own-store eBook on sale, no print SKU) declares ONE Offer, the eBook's, at its list price.
		const EBK = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).ebooks ?? {};
		const ebookOnlyPage = !(t.skus && Object.keys(t.skus).some((k) => REG[k])) && ebookOnSale(t.slug);
		if (!(t.skus && Object.keys(t.skus).some((k) => REG[k])) && !ebookOnlyPage) assert.equal(offers.length, 0, `${t.slug}: no Offer while no SKU sells`);
		if (ebookOnlyPage) assert.equal(offers.length, 1, `${t.slug}: eBook-only page carries exactly one Offer`);
		for (const [, price, sku] of offers) assert.equal(Math.round(Number(price) * 100), (REG[sku] ?? EBK[sku])?.list_cents, `${t.slug}: Offer ${sku} = list price`);
		// pmseoaeo #4 "B": a title whose SKUs are in the store registry carries the US-only order form at #order
		if (t.skus && Object.keys(t.skus).some((k) => REG[k])) {
			assert.match(main, /<form id="order"[^>]*data-status="live"/, `${t.slug}: order form ON the page`);
			const es = t.book?.language === 'es'; // 3ge: a Spanish page carries its chrome in Spanish
			// ONE ENGINE (Kevin 2026-11-15): every sellable book ships wherever the engine ships (own measured cost, else
			// the country's Bible cost for the same binding), so every order form offers the engine's countries.
			assert.match(main, /<option value="GB"[^>]*>/, `${t.slug}: ships abroad (one engine)`);
			assert.doesNotMatch(main, /Ships to more countries soon\.|Pronto enviaremos|Bientôt livré/, `${t.slug}: no 'soon' note`);
			if (es) {
				assert.match(html, /<html lang="es"/, `${t.slug}: html lang es`);
				assert.match(html, /"inLanguage":"es"/, `${t.slug}: Book inLanguage es`);
				assert.doesNotMatch(main, />(Look inside|Questions|Product details|Checkout →)</, `${t.slug}: no English chrome`);
			}
			for (const k of Object.keys(t.skus)) if (REG[k]) assert.match(main, new RegExp(`name="${k}"`), `${t.slug}: ${k} quantity`);
			// FHB-only 15% (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books."): an SMP book's box never offers it
			if (Object.keys(t.skus).every((k) => !REG[k] || REG[k].owner_site === 'smp'))
				// (the box's message templates in data-msgs are not shown while its first-order pct is 0)
				assert.doesNotMatch(main.replace(/data-msgs="[^"]*"/g, ''), /first order|first-order|15% off/i, `${t.slug}: no first-order 15% on an SMP book`);
			const eb = ebookOnSale(t.slug);
			if (eb) {
				assert.match(main, new RegExp(`name="${t.slug}-ebook"[^>]*max="1"`), `${t.slug}: eBook row beside print`);
				assert.ok(main.includes(`$${(eb.list_cents / 100).toFixed(2)}`), `${t.slug}: eBook price`);
			} else assert.doesNotMatch(main, new RegExp(`name="${t.slug}-ebook"|<input[^>]*data-ebook-in`), `${t.slug}: no eBook row while not on sale`);
		} else if (ebookOnSale(t.slug)) {
			assert.deepEqual(ebookOnlyErrs(t.slug, main, ebookOnSale(t.slug)), [], `${t.slug}: eBook-only order box`);
			if (AMAZON[t.slug]) assert.deepEqual(amazonErrs(t.slug, main, AMAZON[t.slug]), [], `${t.slug}: Buy on Amazon per format`);
		} else if (retailOf(t.slug)) {
			assert.deepEqual(digitalErrs(t.slug, main, retailOf(t.slug)), [], `${t.slug}: digital-only retailer box`);
		} else if (AMAZON[t.slug]) {
			// Buy on Amazon with no eBook of ours on sale (Co-Co Spanish, Kevin L4752: Ingram PB still processing)
			assert.deepEqual(amazonErrs(t.slug, main, AMAZON[t.slug]), [], `${t.slug}: Buy on Amazon per format`);
		} else {
			assert.match(main, /id="order"[^>]*data-status="pending"/, `${t.slug}: #order anchor (pending)`);
			assert.match(main, { es: /Pronto disponible en nuestra tienda\./, fr: /Bientôt disponible dans notre librairie\./ }[t.book?.language] ?? /Available soon from our store\./, `${t.slug}: pending note`);
		}
		// digital-only: the ONE retailer button is Kevin's 2026-11-16 17:15Z exception to "Amazon is never a buy option";
		// everything else on the page still obeys it
		const body0 = retailOf(t.slug) && !ebookOnSale(t.slug) && !(t.skus && Object.keys(t.skus).some((k) => REG[k])) ? main.replace(RETAIL_BTN, '') : main;
		// Buy on Amazon (Kevin 2026-12-08 14:12Z) is the second exception, on its titles only
		const body = AMAZON[t.slug] ? body0.replace(AMAZON_BTN, '') : body0;
		assert.doesNotMatch(body, />[^<]*Buy on Amazon/i, `${t.slug}: no Amazon button`);
		assert.doesNotMatch(main, /class="[^"]*\b(bg|text)-red/, `${t.slug}: no red in the page body`);
		if (OWN[t.slug]) {
			for (const s of OWN[t.slug].retired_smp_skus) {
				const isbn = s.match(/ISBN (\d{13})/)[1];
				assert.ok(!html.includes(isbn) && !html.includes(isbn.replace(/^(\d{3})(\d)(\d{5})(\d{3})(\d)$/, '$1-$2-$3-$4-$5')), `${t.slug}: retired SMP ISBN ${isbn} on an own-account page`);
			}
			assert.ok(!/Library of Congress Control Number/.test(main), `${t.slug}: SMP LCCN on an own-account page`);
			assert.ok(!/"@type":"Offer"/.test(html), `${t.slug}: Offer on an own-account page`);
		}
		const leak = textOf(main).match(LEAK);
		assert.equal(leak, null, `${t.slug}: internal wording on the page: "${leak?.[0]}"`);
		const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join(' ');
		assert.equal(ld.match(LEAK), null, `${t.slug}: internal wording in JSON-LD`);
		// Amazon is never a buy option on our page (Kevin 11-13 L1973): no link to it, no 'buy/order/available on Amazon'.
		// A book's own words may name it (SM's Guide contents: "Chapter 9: Respect King Amazon"), so the bare word is allowed.
		assert.doesNotMatch(body, /href="[^"]*amazon\./i, `${t.slug}: no Amazon link in the page body`);
		// second exception (Kevin 2026-12-08 14:12Z "Swap our buy for their Amazon."): an AMAZON title's own Amazon box, and only it
		const amazonBox = /<div[^>]*data-status="amazon"[^>]*>\s*<div class="br-box"[^>]*>[\s\S]*?<\/div>\s*<\/div>/;
		assert.doesNotMatch(textOf(OWN[t.slug] ? body : AMAZON[t.slug] ? main.replace(amazonBox, '') : main), /\b(buy|order|purchase|available|find it|get it)\b[^.]{0,40}\bamazon\b/i, `${t.slug}: Amazon offered as a place to buy`);
		// the order box's choices are <summary data-choice>, not questions; nor is the reviews block's "Write a review"
		// toggle (<summary data-tbl-review-toggle>, tbl-book-reviews M6, components/TblReviews.astro)
		assert.equal([...html.matchAll(/"@type":"Question"/g)].length, [...main.matchAll(/<summary(?![^>]*(?:data-choice|data-tbl-review-toggle))[^>]*>/g)].length, `${t.slug}: FAQPage == visible`);
		// support is a Contact us BUTTON, never a printed address (Kevin 2026-11-15)
		assert.doesNotMatch(textOf(main), /[\w.+-]+@[\w-]+\.[\w.]+/, `${t.slug}: an email address printed on the page`);
	}
	for (const b of []) { // 3gh: FHB books have no SMP page (301 to FHB, asserted below)
		const main = mainOf(read(b.slug));
		assert.match(main, /<form id="order"[^>]*data-status="live"/, `${b.slug}: order form on the book page`);
		assert.match(main, /<input[^>]*type="email"[^>]*name="email"[^>]*required/, `${b.slug}: email field (first-order 15% needs it)`);
		assert.match(main, /<h2[^>]*>About the book<\/h2>/, `${b.slug}: the full page, not just a checkout`);
		for (const sku of b.formats) assert.match(main, new RegExp(`name="${sku}"`), `${b.slug}: ${sku} quantity`);
		assert.equal(textOf(main).match(LEAK), null, `${b.slug}: internal wording`);
		assert.ok(!fs.existsSync(new URL(`${b.slug}/buy/index.html`, dist)), `${b.slug}: no separate /buy/ page`);
	}
	const redirects = fs.readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8');
	assert.match(redirects, /^\/books\/:slug\/buy\/ \/books\/:slug\/#order 301$/m, '/buy/ 301s to #order');
	const built = fs.readdirSync(dist).filter((d) => fs.existsSync(new URL(`${d}/index.html`, dist)));
	// OPTION C (Kevin 2026-11-16 "1 store SMP. 2 shop windows FHB and SMP"): FHB is the ONE window for every Father's
	// Heart product. The FH books have NO SMP page (not built, not in pages-live), their SMP URLs 301 to the FHB page,
	// and the bookstore card links there.
	const allowed = new Set(titles.map((t) => t.slug));
	// lane 5 (2026-11-16): the Lamb is now a ship-set title (lane-0 intake PRINT, price still pending) -> a preview page;
	// production stays shut until Kevin approves it in pages-live.json
	if (!ALL && !LIVE.includes('jesus-had-a-little-lamb')) assert.ok(!fs.existsSync(new URL('jesus-had-a-little-lamb/index.html', dist)), 'no SMP page for the unlisted Lamb');
	const storeHtml = fs.readFileSync(new URL('../dist/bookstore/index.html', import.meta.url), 'utf8');
	for (const b of sold) {
		const fhb = `https://fathersheartbible.com/books/${b.slug}/`;
		assert.ok(!LIVE.includes(b.slug), `${b.slug}: an FH book is not in pages-live.json`);
		assert.ok(!fs.existsSync(new URL(`${b.slug}/index.html`, dist)), `${b.slug}: no SMP page (FHB is its window)`);
		// 2026-11-26 (kevin seat 23:19Z, L3147): the old SMP URL 301s in ONE hop to the TBL book page (TBL = the one store)
		const tbl = `https://thebelieverslibrary.com/books/${b.slug}`;
		for (const from of [`/books/${b.slug}/`, `/books/${b.slug}`])
			assert.ok(redirects.split('\n').includes(`${from} ${tbl} 301`), `${from} 301 -> ${tbl}`);
		assert.ok(storeHtml.includes(`href="${fhb}"`), `bookstore card -> ${fhb}`);
		assert.ok(!storeHtml.includes(`href="/books/${b.slug}/"`), `bookstore: no link to the SMP /books/${b.slug}/`);
	}
	const sitemap = fs.readdirSync(new URL('../dist/', import.meta.url)).filter((f) => /^sitemap-\d+\.xml$/.test(f)).map((f) => fs.readFileSync(new URL(`../dist/${f}`, import.meta.url), 'utf8')).join('');
	assert.ok(sitemap.length > 0, 'sitemap built');
	for (const b of sold) assert.ok(!sitemap.includes(`spiritmediapublishing.com/books/${b.slug}/`), `${b.slug}: not in the SMP sitemap`);
	// 3gh #1: the bookstore links every book we sell to its own page, and none of them to a store listing
	const store = fs.readFileSync(new URL('../dist/bookstore/index.html', import.meta.url), 'utf8');
	for (const t of titles) assert.ok(store.includes(`href="/books/${t.slug}/"`) || !store.includes(t.book.title), `bookstore card -> /books/${t.slug}/`);
	// a card never links to a page that is not built
	for (const t of set.titles.filter((x) => !titles.includes(x))) assert.ok(!store.includes(`href="/books/${t.slug}/"`), `bookstore: no link to unbuilt /books/${t.slug}/`);

	for (const d of built) assert.ok(allowed.has(d), `unexpected book page /books/${d}/`);
});

// pmseoaeo 23:26Z #4 "B" (plan D5): an SMP ship-set book sells US-only at list price; its margin is recorded unmeasured.
test('SMP book SKU: US at list with measured net; abroad at break-even handling; an unmeasured book sells abroad on the one-engine fallback', async () => {
	const fs = await import('node:fs');
	const { handlingFeeCents, netPerItemUsd } = await import('../src/store-engine/lib/marginGuard.ts');
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const usCost = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-us-costs.json', import.meta.url), 'utf8')).usd;
	const us = await post({ counts: { 'the-pyramid-principle-pb': 2 }, country: 'US', returnPath: '/books/the-pyramid-principle/' });
	assert.equal(us.status, 200);
	assert.equal(us.form.get('line_items[0][price_data][unit_amount]'), '1899');
	assert.equal(us.form.get('line_items[0][quantity]'), '2');
	// US net = list - Stripe US card fee - the MEASURED US landed cost (pmpublish smp-books-landed-20261113), x qty
	const net = ((18.99 - 18.99 * 0.029 - 0.3 - usCost['the-pyramid-principle-pb']) * 2).toFixed(2);
	assert.match(us.form.get('metadata[book_1]'), new RegExp(`isbn=9798893071153\\|format=Paperback\\|qty=2\\|unit_cents=1899\\|.*net_usd=${net}$`));
	assert.equal(us.form.get('cancel_url'), 'https://spiritmediapublishing.com/books/the-pyramid-principle/?order=canceled#order');
	// abroad: the handling line is exactly marginGuard's break-even fee (floor 0, Kevin 11-10), never more
	for (const code of ['GB', 'AU', 'JP']) {
		const dest = LIVE_COUNTRIES.find((c) => c.code === code);
		const fee = handlingFeeCents('the-pyramid-principle-pb', 1899, dest);
		const r = await post({ counts: { 'the-pyramid-principle-pb': 1 }, country: code, returnPath: '/books/the-pyramid-principle/' });
		assert.equal(r.status, 200, code);
		assert.equal(Number(r.form.get('metadata[handling_cents]')), fee, `${code} handling`);
		const n = netPerItemUsd('the-pyramid-principle-pb', 1899, dest, fee);
		// break-even SHIPPING: a fee only when list price does not cover the landed cost, and then never more than the
		// shortfall rounded up to the next x.99 (net under \$1); where list covers it, no fee and the book keeps its margin
		assert.ok(n >= 0 && (fee === 0 || n < 1.0), `${code}: fee ${fee}, net ${n}`);
	}
	// ONE ENGINE (Kevin 2026-11-15): a book pmpublish has not measured sells abroad, sized on the Bible cost
	const gb = await post({ counts: { 'the-forgotten-witness-pb': 1 }, country: 'GB', returnPath: '/books/the-forgotten-witness/' });
	assert.equal(gb.status, 200);
	// FAILURE PATH: an unknown country is still refused before Stripe
	const zz = await post({ counts: { 'the-forgotten-witness-pb': 1 }, country: 'ZZ', returnPath: '/books/the-forgotten-witness/' });
	assert.equal(zz.status, 400);
	assert.equal(zz.calls.filter((u) => u.includes('checkout/sessions')).length, 0);
});

// pmbuilder ce459806 (2026-11-28, found by pmprint on a live Singapore checkout): 28 book rows said "free US shipping"
// on the Stripe line although every book sells abroad on the one engine and standard shipping is free to every live
// country (checkoutShippingForm option 0). The line is the same text for every ship-to, so it may not name a country.
const COUNTRY_SCOPED_SHIPPING = /\b(US|U\.S\.|USA|domestic)\s+shipping\b|shipping\s+(in|to|within)\s+the\s+(US|U\.S\.|United States)|EE\.\s*UU\./i;
export function countryScopedShippingDescs(skus) {
	return Object.entries(skus)
		.filter(([, f]) => typeof f.checkout_desc === 'string' && COUNTRY_SCOPED_SHIPPING.test(f.checkout_desc))
		.map(([sku, f]) => `${sku}: ${f.checkout_desc}`);
}
test('Stripe line text is true for every ship-to: no SKU desc names a country for its free shipping (+ FAILS on an injected one)', async () => {
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const skus = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).skus;
	// the unqualified "free shipping" claim holds only while standard shipping is free to EVERY live country
	assert.deepEqual(LIVE_COUNTRIES.filter((c) => Number(c.shippingRate.value) !== 0).map((c) => c.code), []);
	assert.deepEqual(countryScopedShippingDescs(skus), []);
	// FAILURE PATH: the check rejects the exact old line, and its Spanish twin
	assert.equal(countryScopedShippingDescs({ x: { checkout_desc: 'Hardback · by Mary Mowoe · free US shipping' } }).length, 1);
	assert.equal(countryScopedShippingDescs({ x: { checkout_desc: 'Tapa blanda · de K · envío gratis en EE. UU.' } }).length, 1);
	// end to end: the hardback line a US buyer reads is the paperback's "free shipping"; a Singapore buyer of an SMP book
	// pays the order's shipping line (1A, Kevin 2026-12-08 "1A 30% min and buyer pays for shipping. - except on FHB."), so
	// the book line there never says "free shipping"
	for (const country of ['SG', 'US']) {
		for (const sku of ['forever-changed-hb', 'forever-changed-pb']) {
			const r = await post({ counts: { [sku]: 1 }, country, returnPath: '/books/forever-changed/' });
			assert.equal(r.status, 200, `${country} ${sku}`);
			const d = r.form.get('line_items[0][price_data][product_data][description]');
			if (country === 'US') assert.match(d, / · free shipping$/, `${country} ${sku}: ${d}`);
			else {
				assert.doesNotMatch(d, /free shipping/i, `${country} ${sku}: ${d}`);
				assert.equal(r.form.get('line_items[1][price_data][product_data][name]'), 'Shipping & handling');
			}
		}
	}
});

// pmseoaeo QA 3fx (2026-11-14): SMP orders return under SMP's OWN promise page, never FHB's (which names fathersheartbible.com).
test('returns: SMP has /returns/ with the 30-day promise and every book order form links to it', async () => {
	const fs = await import('node:fs');
	const page = fs.readFileSync(new URL('../dist/returns/index.html', import.meta.url), 'utf8');
	assert.match(page, /30 days of delivery/);
	assert.match(page, /placed on spiritmediapublishing\.com/);
	assert.doesNotMatch(page, /placed on fathersheartbible\.com/);
	const dist = new URL('../dist/books/', import.meta.url);
	for (const d of fs.readdirSync(dist)) {
		const f = new URL(`${d}/index.html`, dist);
		if (!fs.existsSync(f)) continue;
		const html = fs.readFileSync(f, 'utf8');
		if (!html.includes('<form id="order"')) continue;
		assert.match(html, /href="\/returns\/"/, `${d}: returns link`);
		assert.doesNotMatch(html, /fathersheartbible\.com\/returns/, `${d}: never FHB's returns page`);
	}
});

test('item 2: an FHB-window order POST still reports checkout_server to FHB /_evt (3ef-1 kept); SMP pages do not', async () => {
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const run = async (origin) => {
		const evts = [];
		const waits = [];
		globalThis.fetch = async (url, init) => {
			if (String(url).endsWith('/_evt')) evts.push(JSON.parse(init.body));
			return new Response(JSON.stringify({ url: 'https://stripe.test/s', data: [] }));
		};
		await onRequestPost({
			request: new Request(A, { method: 'POST', headers: { origin, 'user-agent': 'Mozilla/5.0 Chrome/130' }, body: JSON.stringify({ counts: { 'moms-hb': 1 }, country: 'ZZ', returnPath: '/bibles/moms-bible/' }) }),
			env: { STRIPE_STORE_SECRET_KEY: 'sk_test' },
			waitUntil: (p) => waits.push(p),
		});
		await Promise.all(waits);
		return evts;
	};
	const fhb = await run('https://fathersheartbible.com');
	assert.equal(fhb.length, 1);
	assert.deepEqual([fhb[0].kind, fhb[0].tag, fhb[0].status, fhb[0].path], ['checkout_server', 'site', 400, '/bibles/moms-bible/']);
	assert.equal((await run('https://dev.fathersheartbible.pages.dev'))[0].tag, 'qa');
	assert.equal((await run('https://spiritmediapublishing.com')).length, 0);
});

// BOOKSTORE COLLECTIONS (Kevin 2026-11-16, kevin-decisions.md: "Make it: All, SMP only (all without FHB), FHB English
// (which shows ALL english editions), FHB Languages (showing all the foreign lanuage editions), FHB Books" + "Sorry add
// Express Books back after SMP only" + "after 2 add a new 3: SMP worldwide ..."). Read off the BUILT pages (the cards a visitor gets), counted against definitions
// taken from the source data, not from the classifier under test.
const PARTITION = ['smp', 'fhb-english', 'fhb-languages', 'fhb-books'];
const COLL_CHIPS = [
	['All', '/bookstore/'],
	['SMP only', '/bookstore/smp/'],
	['SMP worldwide', '/bookstore/smp-worldwide/'],
	['Express Books', '/bookstore/express-books/'],
	['FHB English', '/bookstore/fhb-english/'],
	['FHB Languages', '/bookstore/fhb-languages/'],
	['FHB Books', '/bookstore/fhb-books/'],
];
// every card of All in exactly one of the 4 partition pages, and no partition card missing from All
const exactlyOneErrors = (pages, all) => {
	const seen = new Map();
	for (const key of PARTITION) for (const id of pages[key] || []) seen.set(id, [...(seen.get(id) || []), key]);
	const errs = all.filter((id) => (seen.get(id) || []).length !== 1).map((id) => `${id}: in ${(seen.get(id) || []).join(', ') || 'none'}`);
	const allSet = new Set(all);
	for (const id of seen.keys()) if (!allSet.has(id)) errs.push(`${id}: not in All`);
	return errs;
};
const cardsOf = (html) => {
	const grid = html.slice(html.indexOf('id="book-grid"'), html.indexOf('id="no-results"'));
	return [...grid.matchAll(/<div data-card="([^"]*)"(?: data-key="([^"]*)")? data-colls="([^"]*)"(?: data-live="1")?[^>]*>[\s\S]*?<a href="([^"]*)"[\s\S]*?alt="([^"]*)"/g)].map((m) => ({
		id: m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'),
		key: m[2] || '',
		colls: m[3].split(' '),
		live: m[0].includes('data-live="1"'),
		href: m[4],
		title: m[5].replace(/&#39;/g, "'").replace(/&#38;/g, '&').replace(/&amp;/g, '&'),
	}));
};
const cardsTitles = (html) => {
	const grid = html.slice(html.indexOf('id="book-grid"'), html.indexOf('id="no-results"'));
	return [...grid.matchAll(/<img src="[^"]*" alt="([^"]*)"/g)].map((m) => m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
};
const storePage = (slug) => fs.readFileSync(new URL(`../dist/bookstore/${slug ? `${slug}/` : ''}index.html`, import.meta.url), 'utf8');

test('bookstore collections: the 7 chips, counts = definitions, every card in exactly one, Express Books inside SMP only', () => {
	const allHtml = storePage('');
	const chips = [...allHtml.matchAll(/<a href="([^"]+)" data-collection(?:="[^"]*")? class="collection-chip[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);
	const retired = !fs.existsSync(new URL('../dist/bookstore/smp-worldwide/index.html', import.meta.url));
	assert.deepEqual(chips, COLL_CHIPS.filter(([n]) => !(retired && n === 'SMP worldwide')), 'exactly the collections, in order');
	const all = cardsOf(allHtml);
	const ids = all.map((c) => c.id);
	assert.ok(all.length > 150, `All lists ${all.length} cards`);
	assert.equal(new Set(ids).size, ids.length, 'card ids are unique');
	const pages = Object.fromEntries(['smp', 'express-books', 'fhb-english', 'fhb-languages', 'fhb-books'].map((k) => [k, cardsOf(storePage(k))]));
	// definitions from the source data
	const fhbEd = JSON.parse(fs.readFileSync(new URL('../src/data/fhb-editions.json', import.meta.url), 'utf8'));
	const engine = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/books.json', import.meta.url), 'utf8'));
	const FHB = 'https://fathersheartbible.com/';
	const def = {
		'fhb-languages': all.filter((c) => fhbEd.editions.some((e) => e.group === 'language' && e.href === c.href)).length,
		'fhb-books': all.filter((c) => engine.books.some((b) => c.href === `${FHB}books/${b.slug}/`)).length,
		'fhb-english': all.filter((c) => c.href.startsWith(FHB) && !c.href.startsWith(`${FHB}books/`) && !fhbEd.editions.some((e) => e.group === 'language' && e.href === c.href)).length,
	};
	def.smp = all.filter((c) => !c.href.startsWith(FHB)).length;
	assert.equal(def['fhb-languages'], fhbEd.language, 'every language edition in the FHB data is carded');
	assert.equal(def['fhb-books'], engine.books.length, 'every FH book the engine sells is carded');
	for (const k of PARTITION) {
		assert.equal(pages[k].length, def[k], `${k}: ${pages[k].length} cards, definition ${def[k]}`);
		for (const c of pages[k]) assert.deepEqual(c.colls.filter((x) => PARTITION.includes(x)), [k], `${c.id} on ${k} is tagged ${k}`);
	}
	assert.deepEqual(exactlyOneErrors(Object.fromEntries(PARTITION.map((k) => [k, pages[k].map((c) => c.id)])), ids), []);
	assert.equal(PARTITION.reduce((n, k) => n + pages[k].length, 0), all.length, 'the 4 partitions sum to All');
	// Express Books: cross-cutting (a subset of All, any partition, Kevin 2026-11-16 "You are missing express books"),
	// and every title express-books.json proves Express (plus Beloved Identity, the Sanity member that is an FH book) is on it
	const smpIds = new Set(pages.smp.map((c) => c.id));
	const allIds = new Set(ids);
	const exp = pages['express-books'];
	for (const c of exp) assert.ok(allIds.has(c.id), `Express Book ${c.id} is in All`);
	assert.equal(exp.length, all.filter((c) => c.colls.includes('express-books')).length);
	const expTitles = cardsTitles(storePage('express-books'));
	const normT = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
	const extra = JSON.parse(fs.readFileSync(new URL('../src/data/books/express-books.json', import.meta.url), 'utf8')).titles;
	for (const t of extra) assert.ok(expTitles.some((x) => normT(x).startsWith(normT(t.title))), `Express Books carries ${t.title}`);
	assert.ok(exp.some((c) => c.href === 'https://fathersheartbible.com/books/beloved-identity/'), 'Express Books carries Beloved Identity');
	// SMP worldwide: a subset of SMP only, every member's own page carries the order box, and every SMP-only card whose
	// page carries one is a member (both ways, read off the built book pages)
	const orderBox = (href) => {
		const m = /^\/books\/([^/]+)\/$/.exec(href);
		const f = m && new URL(`../dist/books/${m[1]}/index.html`, import.meta.url);
		return !!f && fs.existsSync(f) && /<form id="order"/.test(fs.readFileSync(f, 'utf8'));
	};
	const ww = all.filter((c) => c.colls.includes('smp-worldwide'));
	for (const c of ww) {
		assert.ok(smpIds.has(c.id), `SMP worldwide ${c.id} is in SMP only`);
		assert.ok(orderBox(c.href), `SMP worldwide ${c.id}: ${c.href} has an order box`);
	}
	for (const c of pages.smp) assert.equal(c.colls.includes('smp-worldwide'), orderBox(c.href), `${c.id}: SMP worldwide iff its page has an order box`);
	if (retired) assert.equal(ww.length, pages.smp.length, 'retired only when it equals SMP only');
	else {
		assert.ok(ww.length > 0 && ww.length < pages.smp.length, `SMP worldwide ${ww.length} of SMP only ${pages.smp.length}`);
		assert.equal(cardsOf(storePage('smp-worldwide')).length, ww.length, 'the SMP worldwide page lists every member');
		assert.doesNotMatch(fs.readFileSync(new URL('../dist/_redirects', import.meta.url), 'utf8'), /smp-worldwide/, 'not retired: no 301');
	}
	// SMP only: the cards whose SMP page is built on this build (pages-live.json; every page on a BOOKS_PREVIEW_ALL=1
	// preview) lead, and a card is "live" exactly when its page was built
	const built = (href) => /^\/books\/[^/]+\/$/.test(href) && fs.existsSync(new URL(`../dist${href}index.html`, import.meta.url));
	for (const c of pages.smp) assert.equal(c.live, built(c.href), `${c.id}: live iff its page is built`);
	const firstNotLive = pages.smp.findIndex((c) => !c.live);
	assert.ok(firstNotLive > 0 && pages.smp.slice(firstNotLive).every((c) => !c.live), 'SMP only: live cards first');
});

test('bookstore collections: the exactly-one check FAILS on a card injected into two collections', () => {
	const all = ['a', 'b', 'c', 'd'];
	const pages = { smp: ['a'], 'fhb-english': ['b'], 'fhb-languages': ['c'], 'fhb-books': ['d'] };
	assert.deepEqual(exactlyOneErrors(pages, all), []);
	const twice = { ...pages, smp: ['a', 'b'] };
	assert.deepEqual(exactlyOneErrors(twice, all), ['b: in smp, fhb-english']);
	// and on the built pages: one real FHB English card injected into SMP only
	const real = Object.fromEntries(PARTITION.map((k) => [k, cardsOf(storePage(k)).map((c) => c.id)]));
	const allIds = cardsOf(storePage('')).map((c) => c.id);
	const injected = { ...real, smp: [...real.smp, real['fhb-english'][0]] };
	const errs = exactlyOneErrors(injected, allIds);
	assert.equal(errs.length, 1);
	assert.match(errs[0], /: in smp, fhb-english$|: in fhb-english, smp$/);
	console.log(`# injected-failure proof: ${errs[0]}`);
});

test('bookstore collections: the 3 retired FHB URLs 301, Express Books keeps its URL, All SMP Books -> /bookstore/smp-worldwide/', () => {
	const red = fs.readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8');
	for (const [from, to] of [
		['fathers-heart-bible-fhb', 'fhb-english'],
		['fathers-heart-bible-audience-editions', 'fhb-english'],
		['fathers-heart-bible-language-editions', 'fhb-languages'],
	]) {
		assert.match(red, new RegExp(`^/bookstore/${from}/ /bookstore/${to}/ 301$`, 'm'));
		assert.ok(!fs.existsSync(new URL(`../dist/bookstore/${from}/index.html`, import.meta.url)), `${from}: no page (it redirects)`);
	}
	assert.doesNotMatch(red, /^\/bookstore\/express-books/m, 'Express Books is not redirected');
	const bo = fs.readFileSync(new URL('../src/components/BookOrder.astro', import.meta.url), 'utf8');
	assert.match(bo, /<a href="\/bookstore\/smp-worldwide\/">All SMP Books<\/a>/);
	const live = JSON.parse(fs.readFileSync(new URL('../src/data/books/pages-live.json', import.meta.url), 'utf8')).slugs;
	const page = fs.readFileSync(new URL(`../dist/books/${live[0]}/index.html`, import.meta.url), 'utf8');
	assert.match(page, /<a href="\/bookstore\/smp-worldwide\/"[^>]*>All SMP Books<\/a>/, `${live[0]}: All SMP Books -> /bookstore/smp-worldwide/`);
});

test('bookstore collections: SMP worldwide retires itself to a 301 when it equals SMP only (and only then)', async () => {
	const os = await import('node:os');
	const path = await import('node:path');
	const { default: config } = await import('../astro.config.mjs');
	const hook = config.integrations.find((i) => i.name === 'smp-worldwide-retire').hooks['astro:build:done'];
	const was = globalThis.__smpWorldwideRetired;
	const run = (flag) => {
		const out = fs.mkdtempSync(path.join(os.tmpdir(), 'smp-ww-'));
		fs.writeFileSync(path.join(out, '_redirects'), '/a /b 301\n');
		fs.mkdirSync(path.join(out, 'bookstore', 'smp-worldwide'), { recursive: true });
		fs.writeFileSync(path.join(out, 'bookstore', 'smp-worldwide', 'index.html'), 'x');
		globalThis.__smpWorldwideRetired = flag;
		hook({ dir: new URL(`file://${out}/`) });
		const r = { red: fs.readFileSync(path.join(out, '_redirects'), 'utf8'), page: fs.existsSync(path.join(out, 'bookstore', 'smp-worldwide', 'index.html')) };
		fs.rmSync(out, { recursive: true, force: true });
		return r;
	};
	try {
		const live = run(false);
		assert.ok(live.page && !/smp-worldwide/.test(live.red), 'not equal: page kept, no 301');
		const gone = run(true);
		assert.ok(!gone.page, 'equal: page dropped');
		assert.match(gone.red, /^\/bookstore\/smp-worldwide\/ \/bookstore\/smp\/ 301$/m, 'equal: 301 -> /bookstore/smp/');
	} finally {
		globalThis.__smpWorldwideRetired = was;
	}
});

test('bookstore: tagline + Publish Your Book in the hero, offer line + marquee under the search controls, no "Showing" line (Kevin 2026-11-16)', async () => {
	const html = storePage('');
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts').catch(() => ({}));
	const tag = html.indexOf('Over 650 titles by Christian authors. New books added every week.');
	assert.ok(tag > 0, 'tagline');
	assert.doesNotMatch(html, /Over (300|550) titles by Kingdom Messengers/);
	// no first-order 15% on SMP (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books."; was "15% off first order + ...")
	const offer = html.search(/<p class="eo-offer[^"]*"[^>]*>Ships to (?:over )?\d+ countries · free standard shipping in the US<\/p>/); // 'over 220' (Kevin L5355)
	assert.doesNotMatch(html, /15% off first order/, 'no first-order 15% on the SMP bookstore');
	const band = html.search(/<div class="eo-marquee[^"]*" role="region"/);
	const cta = html.indexOf('>Publish Your Book →</a>');
	const heroEnd = html.indexOf('</section>', tag);
	const chips = html.indexOf('class="collection-chip');
	const sort = html.indexOf('id="sort-order"');
	const grid = html.indexOf('id="book-grid"');
	assert.ok(cta > tag && cta < heroEnd, 'Publish Your Book in the hero, beside the title + tagline');
	assert.ok(chips > heroEnd && sort > chips && offer > sort && band > offer && grid > band, 'hero -> chips -> search/author/sort -> offer line -> marquee -> grid');
	assert.doesNotMatch(html, /Showing \d+ of \d+ titles|id="book-count"/, 'no "Showing N of N titles"');
	assert.equal(html.split('>Publish Your Book →</a>').length - 1, 1, 'one Publish Your Book button');
	assert.match(html, /<title>Christian Bookstore — 650\+ Titles \| Spirit Media Publishing<\/title>/);
	if (LIVE_COUNTRIES) {
		const { shipsCountText } = await import('../src/lib/shipsCount.ts');
		assert.match(html, new RegExp(`Ships to ${shipsCountText('en', LIVE_COUNTRIES.length)} countries · free standard shipping in the US</p>`));
	}
	assert.doesNotMatch(storePage('smp'), /data-ship-band/, 'the hero band is on /bookstore/ only');
	// the YouVersion bar: exactly ONE, at the top under the global nav, from the Layout (Kevin 2026-11-16 ~16:40Z "should be at
	// the top under global nav", superseding the 16:0xZ no-banner-on-bookstore), so it never sits on the country marquee
	const BANNER_READERS = Number(
		/\{ n: (\d+), dec: 0, suffix: '\+', label: 'readers & listeners'/.exec(
			fs.readFileSync(new URL('../src/components/YouVersionBanner.astro', import.meta.url), 'utf8'),
		)?.[1],
	);
	assert.ok(BANNER_READERS > 0, 'YouVersionBanner.astro readers number readable');
	for (const slug of ['', 'smp', 'express-books', 'fhb-english']) {
		const h = storePage(slug);
		assert.equal(h.split('class="fhb-yv-banner fhb-yv-go"').length - 1, 1, `/bookstore/${slug}: exactly one FHB + DVC bar`);
		assert.ok(h.indexOf('class="fhb-yv-banner fhb-yv-go"') < h.indexOf('<main'), `/bookstore/${slug}: the bar sits above the page content, under the nav`);
		// Kevin 2026-12-08 L4440 + 22:53Z: same design, new numbers, no YouVersion icon in the bar.
		// The number is READ FROM THE COMPONENT, never pinned here: fhb-analytics-daily.sh --banner-update rewrites it twice
		// a week (Kevin 2026-12-16 "have tool built that updates the sites 2 times a week"); a constant broke that build.
		assert.match(h, new RegExp(`data-to="${BANNER_READERS}"[^>]*>${BANNER_READERS.toLocaleString('en-US')}\\+</b> readers &amp; listeners`), `/bookstore/${slug}: reach counter`);
		assert.doesNotMatch(h.slice(h.indexOf('fhb-yv-wrap'), h.indexOf('fhb-yv-asof')), /youversion-icon/, `/bookstore/${slug}: no YV icon in the bar`);
	}
});

// CARD -> OWN PAGE (Kevin 2026-11-16 16:5xZ: bookstore card images must open the SMP book page). Independent of the
// component's lookup: a card is matched to a page by the ship-set title, the slug read as words, or the alias file
// (card-page-aliases.json); a match whose page is BUILT on this build means the card may not link off-site.
const offsiteWithPage = (cards) => {
	const norm = (t) => String(t || '').toLowerCase().replace(/\((spanish|english|large print|hardcover|paperback)[^)]*edition\)/gi, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
	const set = JSON.parse(fs.readFileSync(new URL('../src/data/books/shipset-v2.json', import.meta.url), 'utf8'));
	const aliases = JSON.parse(fs.readFileSync(new URL('../src/data/books/card-page-aliases.json', import.meta.url), 'utf8')).aliases;
	const built = (slug) => fs.existsSync(new URL(`../dist/books/${slug}/index.html`, import.meta.url));
	const bySlugKey = new Map();
	for (const t of set.titles) {
		bySlugKey.set(norm(t.book.title), [t.slug]);
		bySlugKey.set(norm(t.slug.replace(/-/g, ' ')), [t.slug]);
	}
	const bad = [];
	for (const c of cards) {
		if (c.href.startsWith('/books/') || c.href.startsWith('https://fathersheartbible.com/')) continue;
		const cands = [c.key, norm(c.title)].flatMap((k) => [...(bySlugKey.get(k) || []), ...(aliases[k] || [])]);
		const page = cands.find(built);
		if (page) bad.push(`${c.title}: links ${c.href} although /books/${page}/ is built`);
	}
	return bad;
};

test('bookstore: no card links off-site when its SMP page is built (+ fails on an injected off-site card)', () => {
	const cards = cardsOf(storePage(''));
	assert.deepEqual(offsiteWithPage(cards), []);
	const own = cards.find((c) => c.href.startsWith('/books/') && c.key);
	const injected = [...cards, { ...own, id: 'injected', href: 'https://www.amazon.com/dp/INJECTED' }];
	const errs = offsiteWithPage(injected);
	assert.equal(errs.length, 1);
	console.log(`# injected-failure proof: ${errs[0]}`);
	const off = cards.filter((c) => !c.href.startsWith('/books/') && !c.href.startsWith('https://fathersheartbible.com/'));
	console.log(`# cards: ${cards.length} = own ${cards.filter((c) => c.href.startsWith('/books/')).length} / FHB ${cards.filter((c) => c.href.startsWith('https://fathersheartbible.com/')).length} / off-site ${off.length}`);
	for (const c of off) console.log(`# off-site: ${c.title} -> ${c.href}`);
});

test('bookstore: pale covers in light-covers.json get their frame: full 4-side on The Forgotten Witness, underline on White Editions (Kevin 2026-11-16)', () => {
	const html = storePage('');
	const light = JSON.parse(fs.readFileSync(new URL('../src/data/books/light-covers.json', import.meta.url), 'utf8'));
	const cards = html.split('<div data-card=').slice(1).map((c) => c.slice(0, c.indexOf('</a>')));
	const card = (re) => cards.find((c) => re.test(c));
	const full = (c) => /<img [^>]*class="[^"]*\bborder border-\[#adacab\]/.test(c);
	const underline = (c) => /aspect-\[2\/3\][^"]*border-b border-\[#adacab\]/.test(c);
	for (const t of light.titles.filter((x) => x.frame === 'full')) {
		const c = card(new RegExp(`alt="${t.title}"`));
		assert.ok(c && full(c) && !underline(c), `${t.title}: 1px frame on all four sides of the cover image`);
	}
	// underline (the default): every card a pattern names keeps the line under the cover and no full frame. Today no card
	// title says "White Edition" (the FHB White card is "Regular Print - White"), so the path is also proven on a copy.
	const titleOf = (c) => (c.match(/alt="([^"]*)"/)?.[1] || '').replace(/&#39;/g, "'");
	for (const pat of light.patterns)
		for (const c of cards.filter((x) => new RegExp(pat.pattern, 'i').test(titleOf(x))))
			assert.ok(underline(c) && !full(c), `${titleOf(c)} keeps its underline`);
	assert.ok(underline('<div class="aspect-[2/3] overflow-hidden bg-stone-100 border-b border-[#adacab]"><img class="w-full h-full object-contain"') && !full('<img class="w-full h-full object-contain"'), 'underline detector');
	const dark = card(/alt="Hold It, Daniel!"/);
	assert.ok(dark && !full(dark) && !underline(dark), 'Hold It, Daniel! has neither');
});

test('home: "New from Spirit Media Authors" renders the SAME bookstore cards, and the menu has Books (Kevin 2026-11-16)', () => {
	const home = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
	const store = storePage('');
	const sec = home.slice(home.indexOf('id="home-books-heading"'), home.indexOf('Visit the Bookstore'));
	assert.ok(sec.length > 0, 'section present');
	const homeCards = sec.split('<li>').slice(1).map((x) => x.slice(0, x.indexOf('</li>')));
	assert.equal(homeCards.length, 6, '6 cards'); // 8 until Kevin 2026-12-31 note 135 (balance the space)
	for (const c of homeCards) {
		const id = c.match(/data-card="([^"]*)"/)[1];
		const s = store.indexOf(`<div data-card="${id}"`);
		assert.ok(s > 0, `${id}: is a bookstore card`);
		const storeCard = store.slice(s, s + c.length);
		assert.equal(c, storeCard, `${id}: identical markup to the /bookstore/ card`);
		assert.match(c, /href="\/books\/[^"]+\/"/, `${id}: opens its SMP page`);
	}
	assert.match(home, /<a href="\/bookstore\/"[^>]*>\s*Books\s*<\/a>/, 'menu Books link');
});

// ── RAISED IN A BARN branded checkout (src/lib/riabOrder.ts; Kevin 2026-11-19/20). Kevin's 2026-11-12 table:
// HB $29.99 / PB $19.99, 15/20/25/30/40% at 25/50/100/250/500 copies, HB + PB together. Stripe mocked; TEST key.
const RIAB_TEST_KEY = 'sk_test_riab_mock';
async function riabPost(payload, { env = { STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY }, origin } = {}) {
	const calls = [];
	let body = '';
	globalThis.fetch = async (url, init) => {
		calls.push(String(url));
		if (init?.method === 'POST') {
			body = init.body;
			return new Response(JSON.stringify({ url: 'https://stripe.test/riab' }));
		}
		return new Response(JSON.stringify({ data: [] }));
	};
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const res = await onRequestPost({
		request: new Request(A, {
			method: 'POST',
			body: JSON.stringify({ brand: 'riab', country: 'US', ...payload }),
			headers: origin ? { origin } : {},
		}),
		env,
	});
	return { status: res.status, json: await res.json(), form: new URLSearchParams(body), calls };
}
const riabLib = () => import('../src/lib/riabOrder.ts');

test('RIAB tier ladder: 15/20/25/30/40 at 25/50/100/250/500, US only, nothing below 25', async () => {
	const { riabTierPct } = await riabLib();
	const want = { 1: 0, 24: 0, 25: 15, 49: 15, 50: 20, 99: 20, 100: 25, 249: 25, 250: 30, 499: 30, 500: 40, 5000: 40 };
	for (const [n, pct] of Object.entries(want)) assert.equal(riabTierPct(Number(n)), pct, `${n} copies`);
	assert.equal(riabTierPct(500, 'CA'), 0, 'bulk tiers are US only');
});

test("RIAB unit prices match Kevin's 11-12 table to the cent (HB 25.49..17.99, PB 16.99..11.99)", async () => {
	const { riabQuote } = await riabLib();
	const at = (sku) => [25, 50, 100, 250, 500].map((n) => riabQuote({ [sku]: n }).lines[0].unit_cents);
	assert.deepEqual(at('raised-in-a-barn-hb'), [2549, 2399, 2249, 2099, 1799]);
	assert.deepEqual(at('raised-in-a-barn-pb'), [1699, 1599, 1499, 1399, 1199]);
	assert.equal(riabQuote({ 'raised-in-a-barn-hb': 1 }).lines[0].unit_cents, 2999);
	assert.equal(riabQuote({ 'raised-in-a-barn-pb': 24 }).lines[0].unit_cents, 1999, '24 copies: list, no tier');
});

test('RIAB: HB + PB + signed copies count together toward the tier; signed = same price', async () => {
	const { riabQuote } = await riabLib();
	const q = riabQuote({ 'raised-in-a-barn-hb': 10, 'raised-in-a-barn-hb-signed': 5, 'raised-in-a-barn-pb': 10 });
	assert.equal(q.copies, 25);
	assert.equal(q.pct, 15);
	assert.deepEqual(
		q.lines.map((l) => [l.sku, l.signed, l.qty, l.unit_cents]),
		[
			['raised-in-a-barn-hb', false, 10, 2549],
			['raised-in-a-barn-hb', true, 5, 2549],
			['raised-in-a-barn-pb', false, 10, 1699],
		],
	);
	assert.equal(q.subtotal, 15 * 2549 + 10 * 1699);
});

test('RIAB end to end (TEST key): branded session, tier price, RIAB return, no coupon', async () => {
	const r = await riabPost({
		counts: { 'raised-in-a-barn-hb': 30, 'raised-in-a-barn-pb': 20 },
		utm: { source: 'raisedinabarn.org', medium: 'referral', campaign: 'buy-button' },
	});
	assert.equal(r.status, 200, JSON.stringify(r.json));
	assert.equal(r.json.url, 'https://stripe.test/riab');
	assert.equal(r.calls.filter((u) => u.endsWith('/v1/checkout/sessions')).length, 1);
	const f = r.form;
	const line = (i, k) => f.get(`line_items[${i}][${k}]`);
	assert.equal(line(0, 'price_data][product_data][name'), 'Raised in a Barn — Hardback with dustjacket');
	assert.equal(line(0, 'quantity'), '30');
	assert.equal(line(0, 'price_data][unit_amount'), '2399', '50 copies = 20% tier');
	assert.equal(line(1, 'price_data][product_data][name'), 'Raised in a Barn — Paperback');
	assert.equal(line(1, 'price_data][unit_amount'), '1599');
	assert.equal(f.get('line_items[2][quantity]'), null, 'no extra lines');
	assert.match(line(0, 'price_data][product_data][description'), /by Van Eure · 20% bulk discount · sold by Spirit Media Publishing/);
	assert.match(line(0, 'price_data][product_data][description'), /^Hardback with dustjacket · by /, 'buyers see "Hardback with dustjacket" (Kevin 12-12)');
	assert.match(line(0, 'price_data][product_data][images][0'), /raised-in-a-barn-1200\.jpg$/);
	assert.equal(f.get('cancel_url'), 'https://spiritmediapublishing.com/checkout/raised-in-a-barn/?order=canceled');
	assert.equal(f.get('success_url'), 'https://spiritmediapublishing.com/order?s={CHECKOUT_SESSION_ID}');
	assert.equal(f.get('metadata[brand]'), 'riab');
	assert.equal(f.get('metadata[site]'), 'vaneure');
	assert.equal(f.get('metadata[window]'), 'smp');
	assert.equal(f.get('metadata[pct_off]'), '20');
	assert.equal(f.get('metadata[offer]'), 'riab_bulk');
	assert.equal(f.get('metadata[signed]'), null, 'no signed copies online (Kevin 11-22)');
	assert.equal(f.get('metadata[breakdown]'), 'raised-in-a-barn-hb:30,raised-in-a-barn-pb:20');
	assert.equal(f.get('metadata[total]'), '50');
	assert.equal(f.get('metadata[utm_source]'), 'raisedinabarn.org');
	const books = [f.get('metadata[book_1]'), f.get('metadata[book_2]')].join('\n');
	assert.match(books, /format=Hardback\|qty=30\|unit_cents=2399\|/);
	assert.match(books, /format=Paperback\|qty=20\|unit_cents=1599\|/);
	assert.equal(f.get('discounts[0][promotion_code]'), null);
	assert.match(f.get('custom_text[submit][message]'), /Raised in a Barn by Van Eure\. Sold and shipped by Spirit Media Publishing\./);
	assert.equal(f.get('metadata[kind]'), 'dvc_print');
	let sum = 0;
	for (let i = 0; f.get(`line_items[${i}][quantity]`); i++)
		sum += Number(f.get(`line_items[${i}][quantity]`)) * Number(f.get(`line_items[${i}][price_data][unit_amount]`));
	assert.equal(sum, 30 * 2399 + 20 * 1599);
});

test('RIAB FAILURE: autographed copies are NOT sold online (Kevin 2026-11-22: only at the Angus Barn), refused before Stripe', async () => {
	for (const counts of [{ 'raised-in-a-barn-pb-signed': 1 }, { 'raised-in-a-barn-hb-signed': 2 }, { 'raised-in-a-barn-hb': 30, 'raised-in-a-barn-pb-signed': 1 }]) {
		const r = await riabPost({ counts });
		assert.equal(r.status, 400, JSON.stringify(counts));
		assert.equal(r.json.error, 'autographed_not_online');
		assert.match(r.json.message, /only at the Angus Barn/);
		assert.equal(r.calls.length, 0, 'no Stripe call');
	}
	const live = await riabPost({ counts: { 'raised-in-a-barn-hb-signed': 1 } }, { env: { STRIPE_STORE_SECRET_KEY: 'rk_live_x', RIAB_LIVE: 'kevin-approved' } });
	assert.equal(live.json.error, 'autographed_not_online', 'refused even with live checkout open');
	const gift = await riabPost({ counts: { 'raised-in-a-barn-hb-signed': 2 }, donation_cents: 2500, designation: 'foh' }, { env: { STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY, SMC_CONNECTED_ACCOUNT: 'acct_1TESTsmc' } });
	assert.equal(gift.json.error, 'autographed_not_online', 'refused with a gift too');
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-pb': 1 } })).status, 200, 'unsigned still sells');
});

test('RIAB GIFT FAILURE: refused before any Stripe call while SMC is not connected, and never added to SMP', async () => {
	for (const env of [{ STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY }, { STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY, SMC_CONNECTED_ACCOUNT: 'not-an-acct' }, {}]) {
		const r = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 }, donation_cents: 2500, designation: 'cf' }, { env });
		assert.equal(r.status, 400);
		assert.equal(r.json.error, 'donation_unavailable');
		assert.equal(r.calls.length, 0, 'no Stripe call at all');
	}
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-hb': 1 }, donation_cents: 0 })).status, 200, 'no gift = normal order');
});

const SMC_ENV = { STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY, SMC_CONNECTED_ACCOUNT: 'acct_1TESTsmc' };
test('RIAB GIFT: amount bounds are whole dollars $1-$10,000, refused before Stripe', async () => {
	for (const c of [50, 2550, -100, 1_000_100, 'abc', 1.5]) {
		const r = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 }, donation_cents: c, designation: 'cf' }, { env: SMC_ENV });
		assert.equal(r.json.error, 'invalid_donation', String(c));
		assert.equal(r.calls.length, 0);
	}
	for (const c of [100, 1_000_000]) {
		const r = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 }, donation_cents: c, designation: 'foh' }, { env: SMC_ENV });
		assert.equal(r.status, 200, `${c} ${JSON.stringify(r.json)}`);
	}
});

test('RIAB GIFT: a designation is required once a gift is given (cf | foh | split only)', async () => {
	for (const d of [undefined, '', 'both', 'CF']) {
		const r = await riabPost({ counts: { 'raised-in-a-barn-pb': 1 }, donation_cents: 2500, designation: d }, { env: SMC_ENV });
		assert.equal(r.json.error, 'designation_required', String(d));
		assert.equal(r.calls.length, 0);
	}
});

test('RIAB GIFT: fee-cover math: the charity nets the full gift when covered; the fee comes out of it when not', async () => {
	const { riabFeeCover, riabCardFee, riabShares } = await riabLib();
	for (const g of [100, 2500, 10000, 99900, 1_000_000]) {
		const x = riabFeeCover(g);
		assert.ok(g + x - (g + x) * 0.029 >= g - 0.5, `${g}: net after 2.9% >= gift`);
		assert.ok(g + (x - 1) - (g + x - 1) * 0.029 < g, `${g}: cover is the smallest that works`);
	}
	assert.equal(riabFeeCover(10000), 299, '$100 gift -> +$2.99');
	assert.equal(riabCardFee(10000), 290, 'uncovered $100 -> charity receives $97.10');
	assert.deepEqual(riabShares('split', 10299), { cf: 5150, foh: 5149 });
	assert.deepEqual(riabShares('cf', 500), { cf: 500, foh: 0 });
});

test('RIAB GIFT: own line + transfer to SMC + metadata; the purchase lines are byte-identical to a gift-free order', async () => {
	const counts = { 'raised-in-a-barn-hb': 2, 'raised-in-a-barn-pb': 1 };
	const base = await riabPost({ counts }, { env: SMC_ENV });
	const cov = await riabPost({ counts, donation_cents: 10000, designation: 'split', fee_cover: true }, { env: SMC_ENV });
	assert.equal(cov.status, 200, JSON.stringify(cov.json));
	const f = cov.form;
	assert.equal(f.get('metadata[donation_cents]'), '10000');
	assert.equal(f.get('metadata[designation]'), 'split');
	assert.equal(f.get('metadata[fee_covered]'), 'true');
	assert.equal(f.get('metadata[donation_fee_cover_cents]'), '299');
	assert.equal(f.get('metadata[donation_total_cents]'), '10299');
	assert.equal(f.get('payment_intent_data[transfer_data][destination]'), 'acct_1TESTsmc');
	assert.equal(f.get('payment_intent_data[transfer_data][amount]'), '10000', 'covered: SMC receives the full gift');
	const n = [...base.form.keys()].filter((k) => /^line_items\[\d+\]\[quantity\]$/.test(k)).length;
	assert.match(f.get(`line_items[${n}][price_data][product_data][name]`), /^Gift to charity: Split 50\/50/);
	assert.equal(f.get(`line_items[${n}][price_data][unit_amount]`), '10000');
	assert.match(f.get(`line_items[${n}][price_data][product_data][description]`), /Receipted by Spirit Media Charities, a 501\(c\)\(3\)\. 100% of the amount Spirit Media Charities receives/);
	assert.equal(f.get(`line_items[${n}][price_data][product_data][tax_code]`), 'txcd_00000000');
	assert.equal(f.get(`line_items[${n + 1}][price_data][unit_amount]`), '299');
	assert.doesNotMatch(f.toString(), /Father|FHB/i, 'gift text never says FHB');
	// every key of the gift-free order is unchanged, except the submit message that adds one sentence
	for (const [k, v] of base.form) {
		if (k === 'custom_text[submit][message]') assert.ok(f.get(k).startsWith(v));
		else assert.equal(f.get(k), v, k);
	}
	const unc = await riabPost({ counts, donation_cents: 10000, designation: 'cf' }, { env: SMC_ENV });
	assert.equal(unc.form.get('metadata[fee_covered]'), 'false');
	assert.equal(unc.form.get('payment_intent_data[transfer_data][amount]'), '9710', 'uncovered: the fee comes out of the gift');
	assert.equal(unc.form.get(`line_items[${n + 1}][quantity]`), null, 'no fee line when not covered');
	assert.equal(base.form.get('payment_intent_data[transfer_data][destination]'), null, 'no gift = no transfer');
	assert.equal(base.form.get('metadata[donation_cents]'), null);
	assert.ok([...f.keys()].filter((k) => k.startsWith('metadata[')).length <= 50, 'within Stripe 50 metadata keys');
});

test('RIAB FAILURE: NOTHING LIVE: a live key without RIAB_LIVE is refused; with it, an unsigned order sells', async () => {
	const live = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 } }, { env: { STRIPE_STORE_SECRET_KEY: 'rk_live_x' } });
	assert.equal(live.json.disabled, true);
	assert.equal(live.json.error, 'riab_test_only');
	assert.equal(live.calls.length, 0);
	const pref = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 } }, { env: { STRIPE_STORE_SECRET_KEY: 'rk_live_x', STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY } });
	assert.equal(pref.json.url, 'https://stripe.test/riab', 'the TEST key is preferred when both are bound');
	const wrong = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 } }, { env: { STRIPE_STORE_SECRET_KEY: 'rk_live_x', RIAB_LIVE: 'yes' } });
	assert.equal(wrong.json.error, 'riab_test_only', 'only the exact value kevin-approved opens live');
	assert.equal(wrong.calls.length, 0);
	const ok = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 } }, { env: { STRIPE_STORE_SECRET_KEY: 'rk_live_x', RIAB_LIVE: 'kevin-approved' } });
	assert.equal(ok.status, 200, JSON.stringify(ok.json));
	assert.equal(ok.json.url, 'https://stripe.test/riab', 'live opens with the exact approval value');
});

// ── RIAB SIGNED ROUTE (Kevin 2026-11-20 ~15:20Z "5. Van signs! SMP ships! ... You take the orders. I will get these
// fulfilled."). The order notice is the store's existing one (FHB functions/print-webhook.ts -> kevin@, Mailgun): it
// lists metadata[breakdown] under "Editions" and prints an "Ingram order lines" ISBN row only for a BOOK_SKUS key.
// These mirror that webhook's two readers exactly (ingramLines / fmtOrder over readBreakdown) against the real
// BOOK_SKUS, so a signed copy that leaked onto an Ingram line fails here.
async function noticeFor(form) {
	const { BOOK_SKUS, readBreakdown } = await import('../src/store-engine/lib/order-pricing.ts');
	const m = {};
	for (const [k, v] of form) {
		const mm = /^metadata\[(.+)\]$/.exec(k);
		if (mm) m[mm[1]] = v;
	}
	const parts = readBreakdown(m).split(/[,\s]+/).filter(Boolean).map((p) => [p.slice(0, p.lastIndexOf(':')), Number(p.slice(p.lastIndexOf(':') + 1))]);
	return {
		m,
		editions: parts,
		ingram: parts.filter(([sku]) => BOOK_SKUS[sku]).map(([sku, n]) => [BOOK_SKUS[sku].isbn, n]),
	};
}

test('RIAB SIGNED ROUTE (closed 11-22): a signed-only order is refused; the signed keys never become BOOK_SKUS keys', async () => {
	const { BOOK_SKUS } = await import('../src/store-engine/lib/order-pricing.ts');
	const r = await riabPost({ counts: { 'raised-in-a-barn-hb-signed': 2, 'raised-in-a-barn-pb-signed': 1 } });
	assert.equal(r.json.error, 'autographed_not_online', 'Kevin 11-22: no signed copies online; nothing reaches Stripe or Ingram');
	assert.equal(r.calls.length, 0);
	assert.equal(BOOK_SKUS['Raised-in-a-Barn-Hardback-AUTOGRAPHED-by-Van-Eure'], undefined, 'the signed key must never become a BOOK_SKUS key');
	assert.equal(BOOK_SKUS['Raised-in-a-Barn-Paperback-AUTOGRAPHED-by-Van-Eure'], undefined);
});

test('RIAB: unsigned copies keep the Ingram route; a mixed cart with signed copies is refused', async () => {
	const { BOOK_SKUS } = await import('../src/store-engine/lib/order-pricing.ts');
	const hb = BOOK_SKUS['raised-in-a-barn-hb'].isbn;
	const pb = BOOK_SKUS['raised-in-a-barn-pb'].isbn;
	const u = await noticeFor((await riabPost({ counts: { 'raised-in-a-barn-hb': 3, 'raised-in-a-barn-pb': 1 } })).form);
	assert.deepEqual(u.ingram, [[hb, 3], [pb, 1]], 'unsigned: every copy on an Ingram line');
	assert.equal(u.m.signed, undefined);
	assert.equal(u.m.signed_route, undefined);
	const x = await riabPost({ counts: { 'raised-in-a-barn-hb': 30, 'raised-in-a-barn-hb-signed': 2, 'raised-in-a-barn-pb': 20, 'raised-in-a-barn-pb-signed': 5 } });
	assert.equal(x.json.error, 'autographed_not_online', 'a mixed cart with any signed copy is refused whole');
	assert.equal(x.calls.length, 0);
});


test('RIAB FAILURE: bad carts never misprice: foreign SKU, fractions, empty, over the cap, cross-origin', async () => {
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-hb': 1, 'who-am-i-pb': 1 } })).json.error, 'invalid_selection');
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-hb': 1.5 } })).json.error, 'invalid_selection');
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-hb': 0 } })).json.error, 'empty');
	assert.equal((await riabPost({ counts: { 'raised-in-a-barn-pb': 5001 } })).json.error, 'bulk_call');
	const x = await riabPost({ counts: { 'raised-in-a-barn-hb': 1 } }, { origin: 'https://fathersheartbible.com' });
	assert.equal(x.status, 403);
	assert.equal(x.calls.length, 0);
});

test('RIAB outside the US: no bulk tier at 25+ (engine handling and refusals unchanged)', async () => {
	const r = await riabPost({ counts: { 'raised-in-a-barn-pb': 30 }, country: 'CA' });
	if (r.status === 200) {
		assert.equal(r.form.get('line_items[0][price_data][unit_amount]'), '1999');
		assert.notEqual(r.form.get('metadata[offer]'), 'riab_bulk');
	} else {
		assert.equal(r.json.error, 'country_not_served', 'an unsized country is refused, never sold at a tier price');
	}
});

// ── RIAB: NO FIRST-ORDER 15% (Kevin 2026-11-20 ~05:00Z "needs our SMP order form without the discount"). Below 25 copies
// = list price even for a brand-new email while WELCOME15 is live; the bulk ladder at 25+ is unchanged.
async function riabPostPromo(payload) {
	const calls = [];
	let body = '';
	globalThis.fetch = async (url, init) => {
		calls.push(`${init?.method ?? 'GET'} ${url}`);
		if (init?.method === 'POST') {
			body = init.body;
			return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_riab' }));
		}
		// a live WELCOME15 at 15%, and no paid store session for any email: the engine WOULD apply it to a normal book
		return new Response(JSON.stringify(String(url).includes('promotion_codes') ? { data: [{ id: 'promo_live15', coupon: { valid: true, percent_off: 15 } }] } : { data: [] }));
	};
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const res = await onRequestPost({
		request: new Request(A, { method: 'POST', body: JSON.stringify({ brand: 'riab', country: 'US', ...payload }) }),
		env: { STRIPE_STORE_TEST_SECRET_KEY: RIAB_TEST_KEY },
	});
	return { status: res.status, json: await res.json(), form: new URLSearchParams(body), calls };
}

test('RIAB no first-order 15%: 1-24 copies (HB, PB) = list price, no coupon, no first-order lookup', async () => {
	for (const sku of ['raised-in-a-barn-hb', 'raised-in-a-barn-pb']) {
		const list = sku.startsWith('raised-in-a-barn-hb') ? 2999 : 1999;
		for (let n = 1; n <= 24; n++) {
			const r = await riabPostPromo({ counts: { [sku]: n }, email: 'brand-new@buyer.co' });
			assert.equal(r.status, 200, `${sku} x${n}: ${JSON.stringify(r.json)}`);
			assert.equal(r.form.get('line_items[0][price_data][unit_amount]'), String(list), `${sku} x${n}: list price`);
			assert.equal(r.form.get('discounts[0][promotion_code]'), null, `${sku} x${n}: no first-order coupon`);
			assert.equal(r.form.get('metadata[pct_off]'), '0');
			assert.equal(r.form.get('metadata[offer]'), 'none');
			assert.match(r.form.get('metadata[book_1]'), new RegExp(`qty=${n}\\|unit_cents=${list}\\|`));
			assert.doesNotMatch(r.form.get('line_items[0][price_data][product_data][description]'), /first order|15%/i);
			assert.deepEqual(r.calls, ['POST https://api.stripe.com/v1/checkout/sessions'], `${sku} x${n}: no first-order lookup`);
		}
	}
	// the store-wide 15% is unchanged for OTHER books (same mock, a normal SMP book with an email takes the engine path)
});

test('RIAB bulk ladder at 25+ unchanged with the no-first-order rule (HB and PB, Kevin 11-12 table)', async () => {
	const want = { 25: [2549, 1699], 49: [2549, 1699], 50: [2399, 1599], 100: [2249, 1499], 250: [2099, 1399], 500: [1799, 1199] };
	for (const [n, [hb, pb]] of Object.entries(want)) {
		const h = await riabPostPromo({ counts: { 'raised-in-a-barn-hb': Number(n) }, email: 'brand-new@buyer.co' });
		assert.equal(h.form.get('line_items[0][price_data][unit_amount]'), String(hb), `HB x${n}`);
		assert.equal(h.form.get('metadata[offer]'), 'riab_bulk');
		assert.equal(h.form.get('discounts[0][promotion_code]'), null);
		const p = await riabPostPromo({ counts: { 'raised-in-a-barn-pb': Number(n) } });
		assert.equal(p.form.get('line_items[0][price_data][unit_amount]'), String(pb), `PB x${n}`);
	}
});

test('RIAB FAILURE: a form that already carries the first-order code and a 15%-off unit is put back to list price', async () => {
	const { brandRiabForm } = await riabLib();
	// what the engine emits for 1 HB when it applies WELCOME15 (coupon pre-applied, or the per-unit 15% abroad)
	const engine = {
		'line_items[0][quantity]': 1,
		'line_items[0][price_data][currency]': 'usd',
		'line_items[0][price_data][unit_amount]': 2549,
		'line_items[0][price_data][product_data][name]': 'Raised in a Barn',
		'line_items[0][price_data][product_data][description]': 'Hardback · by Van Eure · 15% off your first order',
		'discounts[0][promotion_code]': 'promo_live15',
		'metadata[pct_off]': 15,
		'metadata[offer]': 'first_order',
		'metadata[book_1]': 'title=Raised in a Barn|isbn=x|format=Hardback|qty=1|unit_cents=2549|',
		success_url: 'https://spiritmediapublishing.com/order?s={CHECKOUT_SESSION_ID}',
	};
	const f = brandRiabForm({ ...engine }, { 'raised-in-a-barn-hb': 1 });
	assert.equal(f['discounts[0][promotion_code]'], undefined, 'first-order code stripped');
	assert.equal(f['line_items[0][price_data][unit_amount]'], 2999, '1 HB = $29.99 list, not $25.49');
	assert.equal(f['metadata[pct_off]'], 0);
	assert.equal(f['metadata[offer]'], 'none');
	assert.match(f['metadata[book_1]'], /unit_cents=2999\|/);
	assert.doesNotMatch(f['line_items[0][price_data][product_data][description]'], /first order/);
	// and through the endpoint: an email + a live WELCOME15 still gets $29.99
	const r = await riabPostPromo({ counts: { 'raised-in-a-barn-hb': 1 }, email: 'brand-new@buyer.co' });
	assert.equal(r.form.get('line_items[0][price_data][unit_amount]'), '2999');
	assert.equal(r.form.get('discounts[0][promotion_code]'), null);
});

test('RIAB embed: Stripe opens in the TOP window; a refused top navigation shows a _top link; only Stripe URLs; height posted', async () => {
	const { goTop, postHeight, isStripeCheckoutUrl } = await import('../src/lib/riabEmbed.ts');
	const doc = { createElement: () => ({ textContent: '' }) };
	const mkMsg = () => { const m = { textContent: '', ownerDocument: doc, kids: [], append: (...n) => m.kids.push(...n) }; return m; };
	const url = 'https://checkout.stripe.com/c/pay/cs_test_riab';
	const top = { location: { href: 'https://raisedinabarn.org/buy' } };
	const self = { location: { href: 'https://spiritmediapublishing.com/checkout/raised-in-a-barn/embed/' } };
	assert.equal(goTop({ top, parent: top }, url, mkMsg()), 'top');
	assert.equal(top.location.href, url, 'the TOP window goes to Stripe');
	assert.equal(self.location.href, 'https://spiritmediapublishing.com/checkout/raised-in-a-barn/embed/', 'the frame itself never navigates');
	const blocked = { location: {} };
	Object.defineProperty(blocked.location, 'href', { set() { throw new Error('SecurityError: not allowed to navigate top'); } });
	const m = mkMsg();
	assert.equal(goTop({ top: blocked, parent: blocked }, url, m), 'link');
	assert.equal(m.kids[0].href, url);
	assert.equal(m.kids[0].target, '_top', 'fallback link opens in the top window');
	const m2 = mkMsg();
	assert.equal(goTop({ top, parent: top }, 'https://evil.example/checkout.stripe.com', m2), 'refused');
	assert.ok(!isStripeCheckoutUrl('http://checkout.stripe.com/x') && !isStripeCheckoutUrl('https://checkout.stripe.com.evil.example/x'));
	const posted = [];
	let ro;
	const win = { parent: { postMessage: (msg, o) => posted.push([msg, o]) }, ResizeObserver: class { constructor(cb) { ro = cb; } observe() {} } };
	const box = { offsetHeight: 812.4 };
	assert.equal(postHeight(win, box), 813);
	box.offsetHeight = 640;
	ro();
	ro();
	assert.deepEqual(posted, [[{ riabHeight: 813 }, '*'], [{ riabHeight: 640 }, '*']], 'posted on load and on change, not repeated');
	const alone = {};
	alone.parent = alone;
	assert.equal(postHeight(alone, box), null, 'not framed: nothing posted');
});

test('RIAB embed headers: ONLY /checkout/raised-in-a-barn/embed/ may be framed (raisedinabarn.org + www + R2 preview); /* keeps SAMEORIGIN', () => {
	const h = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
	const blocks = {};
	let cur = null;
	for (const line of h.split('\n')) {
		if (/^\S/.test(line) && !line.startsWith('#')) blocks[(cur = line.trim())] = [];
		else if (cur && /^\s+\S/.test(line)) blocks[cur].push(line.trim());
	}
	assert.ok(blocks['/*'].includes('X-Frame-Options: SAMEORIGIN'));
	assert.ok(!blocks['/*'].some((l) => /frame-ancestors/.test(l)), '/* stays unframeable');
	const framable = Object.entries(blocks).filter(([, ls]) => ls.some((l) => /^! X-Frame-Options/.test(l) || /frame-ancestors/.test(l))).map(([p]) => p).sort();
	// + the RESELLER form's embed (Kevin 2026-12-04, framed on raisedinabarn.org/retailers/), same policy
	assert.deepEqual(framable, ['/checkout/raised-in-a-barn/embed', '/checkout/raised-in-a-barn/embed/', '/checkout/raised-in-a-barn/reseller/embed', '/checkout/raised-in-a-barn/reseller/embed/'], 'no other path drops SAMEORIGIN');
	for (const p of framable) {
		const csp = blocks[p].find((l) => l.startsWith('Content-Security-Policy:'));
		const fa = /frame-ancestors ([^;]+)/.exec(csp)[1].trim().split(/\s+/).sort();
		assert.deepEqual(fa, ["'self'", 'https://pub-95ca7305dcbd45198e93dc04cd8a80d1.r2.dev', 'https://raisedinabarn.org', 'https://www.raisedinabarn.org']);
		assert.ok(blocks[p].includes('! Content-Security-Policy') && blocks[p].includes('! X-Frame-Options'));
	}
});

test('RIAB pages (built): no first-order offer text on the full page or the embed; embed has no SMP nav/footer', () => {
	const read = (p) => fs.readFileSync(new URL(`../dist/checkout/raised-in-a-barn/${p}index.html`, import.meta.url), 'utf8');
	for (const p of ['', 'embed/', 'reseller/', 'reseller/embed/']) {
		const html = read(p);
		assert.doesNotMatch(html, /first order|first-order|WELCOME15/i, `${p || 'full'}: no first-order offer`);
		assert.match(html, /id="riab-order"/);
		assert.match(html, /by Van Eure/);
		assert.match(html, /noindex, nofollow/);
	}
	const embed = read('embed/');
	assert.match(embed, /data-embed="1"/);
	assert.match(embed, /<base target="_top"/);
	assert.doesNotMatch(embed, /<nav|<footer/i, 'form only: no SMP nav or footer');
});

test('RIAB pages (built): the gift box is on BOTH the full page and the embed, with Kevin\'s wording, HIDDEN while closed', async () => {
	const { RIAB_GIFT_UI_OPEN } = await riabLib();
	for (const p of ['', 'embed/']) {
		const html = fs.readFileSync(new URL(`../dist/checkout/raised-in-a-barn/${p}index.html`, import.meta.url), 'utf8');
		const box = /<fieldset id="donate"[^>]*>/.exec(html)?.[0] ?? '';
		assert.ok(box, `${p || 'full'}: gift box present`);
		assert.equal(/\shidden(\s|>|=)/.test(box), !RIAB_GIFT_UI_OPEN, `${p || 'full'}: hidden exactly while RIAB_GIFT_UI_OPEN is false`);
		assert.match(html, /Add a gift to charity \(optional\)/);
		assert.match(html, /Receipted by Spirit Media Charities, a 501\(c\)\(3\)\. 100% of the amount Spirit Media Charities receives goes to the charity you choose/);
		assert.match(html, /Cover the card processing fee/);
		for (const v of ['cf', 'foh', 'split']) assert.match(html, new RegExp(`name="designation" value="${v}"`));
		assert.doesNotMatch(html, /SM Charities|Cheyenne Foundation fund/, 'old wording gone');
	}
});

// ── PER-BOOK BULK TIERS (Kevin 2026-11-20, Outrageously Loved: "build SMP page for this book with bulk pricing discount";
// tiers approved the same day: 1-9 list, 10-24 20%, 25-99 30%, 100+ 40%). The book has NO Ingram title yet, so its row is
// under book-skus.json `pending`: a page with the offer, nothing sellable.
const OL = 'outrageously-loved-pb';
const engineDeps = (first = false) => ({ enabled: true, isFirstOrder: async () => first, firstOrderPromo: async () => (first ? 'promo_1' : null) });
const A_SMP = 'https://spiritmediapublishing.com/store-checkout';

// PRINTER LIST (deploy OPS 2026-12-26): a print row on sale must be a title Ingram prints for us (src/data/books/
// printer-titles.json, read from our title list on its `read` date), else we take money for a book nobody can print.
const PRINTER = JSON.parse(fs.readFileSync(new URL('../src/data/books/printer-titles.json', import.meta.url), 'utf8'));
const notPrintable = (rows, list) => Object.entries(rows).filter(([, r]) => !Object.hasOwn(list, String(r.isbn).replace(/\D/g, ''))).map(([sku]) => sku);
test('every print row on sale is a title at the printer (printer-titles.json); the build fails naming the row', async () => {
	const { SOLD_ROWS } = await import('../src/store-engine/lib/order-pricing.ts');
	assert.match(PRINTER.read, /^\d{4}-\d{2}-\d{2}$/);
	assert.ok(Object.keys(SOLD_ROWS).length > 50, 'rows on sale');
	assert.deepEqual(notPrintable(SOLD_ROWS, PRINTER.isbns), [], 'on sale but not at the printer: add the book to not_at_printer in book-skus.json');
	// failure path: a row whose ISBN is not on the list is named
	const [sku, row] = Object.entries(SOLD_ROWS)[0];
	assert.deepEqual(notPrintable({ [sku]: { ...row, isbn: '9790000000000' } }, PRINTER.isbns), [sku]);
});

test('a book under not_at_printer: no print SKU is sold, alone or in a mixed cart or with its eBook; pages show no print Offer or form', async () => {
	const reg = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8'));
	const { BOOK_SKUS, PENDING_SKUS, NOT_AT_PRINTER_SKUS } = await import('../src/store-engine/lib/order-pricing.ts');
	const { checkoutForm, mixedCheckoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const books = Object.keys(reg.not_at_printer);
	const skus = Object.entries(reg.skus).filter(([, r]) => books.includes(r.book)).map(([k]) => k);
	assert.deepEqual([...NOT_AT_PRINTER_SKUS].sort(), [...skus].sort());
	for (const b of books) assert.ok(skus.some((k) => reg.skus[k].book === b), `${b}: names a book with print rows`);
	const feed = ['merchant-feed.xml', 'openai-feed.jsonl', 'openai-feed.json'].map((f) => new URL(`../dist/${f}`, import.meta.url)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('');
	for (const sku of skus) {
		assert.ok(!BOOK_SKUS[sku] && PENDING_SKUS.includes(sku), `${sku}: pending, not sold`);
		const eb = `${reg.skus[sku].book}-ebook`;
		for (const counts of [{ [sku]: 1 }, { 'the-pyramid-principle-pb': 1, [sku]: 1 }, ...(reg.ebooks[eb] ? [{ [eb]: 1, [sku]: 1 }] : [])]) {
			const r = await post({ counts, country: 'US', returnPath: `/books/${reg.skus[sku].book}/` });
			assert.equal(r.status, 400, JSON.stringify(counts));
			assert.equal(r.json.error, 'invalid_selection', JSON.stringify(counts));
			assert.equal(r.calls.filter((u) => u.includes('checkout/sessions')).length, 0, `${sku}: no session`);
		}
		for (const form of [checkoutForm, mixedCheckoutForm]) assert.ok(!('form' in (await form({ counts: { [sku]: 1 }, country: 'US' }, A_SMP, engineDeps()))), `${sku}: the engine builds no form`);
		assert.ok(!feed.includes(`<g:id>${sku}<`) && !feed.includes(`"${sku}"`), `${sku}: in no feed`);
		const page = new URL(`../dist/books/${reg.skus[sku].book}/index.html`, import.meta.url);
		if (!fs.existsSync(page)) continue;
		const html = fs.readFileSync(page, 'utf8');
		assert.ok(!html.includes(`name="${sku}"`) && !html.includes(`"sku":"${sku}"`), `${sku}: no quantity field, no Offer`);
	}
});

test('OL bulk tiers: 9 = list, 10 = 20%, 24 = 20%, 25 = 30%, 99 = 30%, 100 = 40%; US only; units $9.99/$7.99/$6.99/$5.99', async () => {
	const { bookTierPct, BOOK_BULK_TIERS, PENDING_SKUS, unitAfter } = await import('../src/store-engine/lib/order-pricing.ts');
	assert.ok(PENDING_SKUS.includes(OL), 'OL is a pending row');
	assert.deepEqual(BOOK_BULK_TIERS[OL], [{ min: 100, pct: 40 }, { min: 25, pct: 30 }, { min: 10, pct: 20 }]);
	for (const [n, pct] of [[1, 0], [9, 0], [10, 20], [24, 20], [25, 30], [99, 30], [100, 40], [5000, 40]]) assert.equal(bookTierPct(OL, n), pct, `${n} copies`);
	for (const c of ['GB', 'CA', 'au']) assert.equal(bookTierPct(OL, 100, c), 0, `${c}: no US bulk tier abroad`);
	assert.equal(bookTierPct('the-pyramid-principle-pb', 100), 0, 'a book without its own ladder has no tier');
	assert.deepEqual([0, 20, 30, 40].map((p) => unitAfter(999, p)), [999, 799, 699, 599]);
});

test('OL FAILURE: a pending SKU cannot check out (store + engine), an unknown SKU is refused; nothing reaches Stripe', async () => {
	for (const counts of [{ [OL]: 1 }, { [OL]: 10 }, { [OL]: 100 }, { 'no-such-book-pb': 1 }, { 'the-pyramid-principle-pb': 1, [OL]: 25 }]) {
		const r = await post({ counts, country: 'US', returnPath: '/books/outrageously-loved/' });
		assert.equal(r.status, 400, JSON.stringify(counts));
		assert.equal(r.json.error, 'invalid_selection', JSON.stringify(counts));
		assert.equal(r.calls.filter((u) => u.includes('checkout/sessions')).length, 0, `${JSON.stringify(counts)}: no session`);
	}
	// the engine itself never prices a pending row: it is not a catalogue edition, so a cart of only OL is empty
	const { checkoutForm, bookTierFor } = await import('../src/store-engine/lib/storeEngine.ts');
	const e = await checkoutForm({ counts: { [OL]: 100 }, country: 'US' }, A_SMP, engineDeps());
	assert.ok(!('form' in e), 'no Stripe form for a pending SKU');
	assert.equal(e.status, 400);
	// and its tier is never charged while it is pending, even with a cost (fail closed)
	assert.deepEqual(bookTierFor(OL, 100, 'US', { [OL]: 1 }), { pct: 0, reason: `${OL} is not sold` });
});

test('per-book tier in the ENGINE (ladder injected on a sold SKU): own quantity only, never with the first-order 15%, margin floor holds', async () => {
	const { BOOK_BULK_TIERS } = await import('../src/store-engine/lib/order-pricing.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json')).default.usd;
	const { checkoutForm, bookTierFor, usBookNet } = await import('../src/store-engine/lib/storeEngine.ts');
	const S = 'the-pyramid-principle-pb'; // list $18.99, measured US cost
	const savedCost = costs[S];
	BOOK_BULK_TIERS[S] = [{ min: 100, pct: 40 }, { min: 25, pct: 30 }, { min: 10, pct: 20 }];
	try {
		const unit = async (n, first = false, email) => {
			const r = await checkoutForm({ counts: { [S]: n }, country: 'US', email, returnPath: `/books/the-pyramid-principle/` }, A_SMP, engineDeps(first));
			return r.form;
		};
		for (const [n, cents, offer] of [[9, 1899, 'none'], [10, 1519, 'book_bulk'], [25, 1329, 'book_bulk'], [100, 1139, 'book_bulk']]) {
			const f = await unit(n);
			assert.equal(f['line_items[0][price_data][unit_amount]'], cents, `${n} copies`);
			assert.equal(f['metadata[offer]'], offer, `${n}: offer`);
			assert.match(f['metadata[book_1]'], new RegExp(`qty=${n}\\|unit_cents=${cents}\\|`), `${n}: sale metadata at the charged unit`);
			if (cents < 1899) assert.match(f['line_items[0][price_data][product_data][description]'], /\d+% bulk discount/);
		}
		// NEVER BOTH: a first order of 10+ takes the tier (20% beats 15%), no coupon and no first-order lookup
		let looked = false;
		const t = await checkoutForm({ counts: { [S]: 10 }, country: 'US', email: 'new@buyer.co' }, A_SMP, { enabled: true, isFirstOrder: async () => ((looked = true), true), firstOrderPromo: async () => 'promo_1' });
		assert.equal(t.form['discounts[0][promotion_code]'], undefined, 'no first-order coupon on top of the tier');
		assert.equal(t.form['line_items[0][price_data][unit_amount]'], 1519);
		assert.equal(looked, false, 'the tier wins outright: no first-order lookup');
		// below the ladder a first order of an SMP book gets NO 15% (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP
		// books."; was: the 15% coupon): list price, no coupon, no first-order lookup
		let looked9 = false;
		const nine = await checkoutForm({ counts: { [S]: 9 }, country: 'US', email: 'new@buyer.co' }, A_SMP, { enabled: true, isFirstOrder: async () => ((looked9 = true), true), firstOrderPromo: async () => 'promo_1' });
		assert.equal(nine.form['discounts[0][promotion_code]'], undefined);
		assert.equal(nine.form['line_items[0][price_data][unit_amount]'], 1899);
		assert.equal(nine.form['metadata[book_bulk]'], undefined);
		assert.equal(nine.form['metadata[offer]'], 'none');
		assert.equal(looked9, false, 'an SMP-only cart never looks the first order up');
		// abroad: no US tier
		const gb = await checkoutForm({ counts: { [S]: 100 }, country: 'GB' }, A_SMP, engineDeps());
		assert.equal(gb.form['metadata[book_bulk]'], undefined, 'no tier abroad');
		// MARGIN FLOOR: a cost the 40% unit cannot carry steps the order down to the deepest rung that nets >= floor (0)
		costs[S] = (usBookNet(1329, 0) - 0.01) / 1.0825; // 30% still nets > 0 after the US tax load (cost guard 2026-12-07), 40% does not
		assert.equal(bookTierFor(S, 100).pct, 30, 'stepped down to 30%');
		assert.equal((await unit(100))['line_items[0][price_data][unit_amount]'], 1329);
		// FAILURE PATH: no rung holds -> list price; no measured cost -> list price (fail closed, never a guess)
		costs[S] = 100;
		// cost guard (Kevin 2026-12-07 L4139): a cost even list price cannot cover is REFUSED, never sold at a loss
		const refused = await checkoutForm({ counts: { [S]: 100 }, country: 'US', returnPath: '/books/the-pyramid-principle/' }, A_SMP, engineDeps());
		assert.equal(refused.body.error, 'country_not_served');
		delete costs[S];
		assert.equal(bookTierFor(S, 100).reason, `${S} has no measured US cost`);
		assert.equal((await unit(100))['line_items[0][price_data][unit_amount]'], 1899);
	} finally {
		costs[S] = savedCost;
		delete BOOK_BULK_TIERS[S];
	}
});

test('OL page (built): pending box with the bulk table, NO order form, NO buy/checkout button, NO Offer', () => {
	const html = fs.readFileSync(new URL('../dist/books/outrageously-loved/index.html', import.meta.url), 'utf8');
	const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
	assert.match(main, /<h1[^>]*>Outrageously Loved<\/h1>/);
	assert.match(main, /id="order"[^>]*data-status="pending"/);
	assert.match(main, /data-bulk-tiers/);
	for (const s of ['$9.99', '$7.99', '$6.99', '$5.99', '20% off', '30% off', '40% off', '10–24', '25–99', '100+', 'Bulk pricing is available when the book is released.']) assert.ok(main.includes(s), `page shows ${s}`);
	assert.doesNotMatch(noReviews(main), /<form[^>]*id="order"|data-status="live"|Checkout →|<button[^>]*type="submit"/, 'nothing to buy');
	assert.doesNotMatch(html, /"@type":"Offer"|"offers"/, 'no Offer');
	assert.match(html, /979-8-89307-569-4|9798893075694/, 'ISBN on the page');
	// FAILURE PATH of this check: a page that sells would be caught
	assert.match('<form id="order" data-status="live"><button type="submit">Checkout →</button>', /<form[^>]*id="order"|data-status="live"|Checkout →|<button[^>]*type="submit"/);
});

// THE ONE /order PAGE (map smp-store-one-home-v1 move 4, Kevin 2026-11-20 ~18:51Z "2 this needs to be moved"): what FHB
// /order showed now shows here (FHB /order redirects here with its query): lookup form, email, phone, full address,
// shipped line, full reference; an FHB Bible order reads the same as any book; a gift order says a receipt follows.
test('/order (one page for every window): lookup form, FHB Bible order, shipped line, gift line, address never printed', async () => {
	const { onRequestGet } = await import('../functions/order.ts');
	const printed = (x) => x.replace(/href="[^"]*"/g, '').includes('@spiritmediapublishing.com');
	const look = await onRequestGet({ request: new Request('https://spiritmediapublishing.com/order'), env: { STRIPE_STORE_SECRET_KEY: 'k' } });
	const lh = await look.text();
	assert.equal(look.status, 200);
	assert.match(lh, /Look up your order/);
	assert.match(lh, /<form method="GET" action="\/order">/);
	assert.equal(printed(lh), false);
	const bible = { id: 'cs_live_a1FhbBibleOrder0001', payment_status: 'paid', currency: 'usd', amount_total: 5998, livemode: true,
		customer_details: { email: 'reader@example.com', phone: '+15555550123' },
		metadata: { kind: 'dvc_print', site: 'fhb', window: 'fhb', family: 'bible', breakdown: 'moms-pb:2', tracking: '1Z999', carrier: 'UPS' },
		line_items: { data: [{ description: 'Mom’s Bible — Divine Voice Color, Paperback', quantity: 2, amount_total: 5998 }] },
		collected_information: { shipping_details: { name: 'Ann Reader', address: { line1: '1 Main St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } } };
	globalThis.fetch = async () => new Response(JSON.stringify(bible));
	const h = await (await onRequestGet({ request: new Request(`https://spiritmediapublishing.com/order?s=${bible.id}`), env: { STRIPE_STORE_SECRET_KEY: 'k' } })).text();
	for (const re of [/Thank you for your order/, /Mom’s Bible — Divine Voice Color, Paperback × 2/, /\$59\.98/, /on its way to reader@example\.com/, /1 Main St\nAustin, TX 78701\nUS/, /Phone for the delivery carrier: \+15555550123/, /UPS · tracking <code>1Z999<\/code>/, /cs_live_a1FhbBibleOrder0001/, /Spirit Media Publishing<\/title>/])
		assert.match(h, re);
	assert.doesNotMatch(h, /gift to charity/i);
	assert.equal(printed(h), false);
	globalThis.fetch = async () => new Response(JSON.stringify({ ...bible, metadata: { ...bible.metadata, tracking: undefined, donation_cents: '2500', donation_total_cents: '2500' } }));
	const g = await (await onRequestGet({ request: new Request(`https://spiritmediapublishing.com/order?s=${bible.id}`), env: { STRIPE_STORE_SECRET_KEY: 'k' } })).text();
	assert.match(g, /Spirit Media Charities emails you its receipt separately/);
	assert.doesNotMatch(g, /tracking/);
	globalThis.fetch = async () => new Response(JSON.stringify({ ...bible, payment_status: 'unpaid' }));
	const u = await (await onRequestGet({ request: new Request(`https://spiritmediapublishing.com/order?s=${bible.id}`), env: { STRIPE_STORE_SECRET_KEY: 'k' } })).text();
	assert.match(u, /Your order is not complete/);
	assert.match(u, /Nothing has been charged/);
});

// THE FHB BIBLE EBOOK moved from FHB /ebook-checkout (map smp-store-one-home-v1 move 5, Kevin 2026-11-20 ~18:51Z).
// GOLDEN: the form is exactly what FHB functions/ebook-checkout.ts sent Stripe (copied here from FHB 3b61c01a).
test('Bible eBook: FHB window only; the Stripe form is FHB /ebook-checkout’s byte for byte; no R2 binding = no sale', async () => {
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const call = async (origin, env = { STRIPE_STORE_SECRET_KEY: 'sk_test', STORE_EBOOK: {} }, body = { bibleEbook: true }) => {
		let sent = null;
		globalThis.fetch = async (u, init) => {
			sent = init?.body ?? null;
			return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_live_x' }));
		};
		const r = await onRequestPost({ request: new Request(A, { method: 'POST', body: JSON.stringify(body), headers: origin ? { origin } : {} }), env });
		return { status: r.status, json: await r.json(), sent: sent && new URLSearchParams(sent), acao: r.headers.get('access-control-allow-origin') };
	};
	const ok = await call('https://fathersheartbible.com');
	assert.equal(ok.status, 200);
	assert.equal(ok.json.url, 'https://checkout.stripe.com/c/pay/cs_live_x');
	assert.equal(ok.acao, 'https://fathersheartbible.com');
	const FHB_GOLDEN = {
		mode: 'payment',
		success_url: 'https://fathersheartbible.com/ebook-download?s={CHECKOUT_SESSION_ID}',
		cancel_url: 'https://fathersheartbible.com/print?ebook=canceled',
		'automatic_tax[enabled]': 'true',
		billing_address_collection: 'required',
		customer_creation: 'always',
		'metadata[kind]': 'ebook_direct',
		'line_items[0][quantity]': '1',
		'line_items[0][price_data][currency]': 'usd',
		'line_items[0][price_data][unit_amount]': '999', // Kevin 2026-11-23 D95: $9.99 (was $7.49)
		'line_items[0][price_data][tax_behavior]': 'exclusive',
		'line_items[0][price_data][product_data][name]': "Father's Heart Bible — eBook",
		'line_items[0][price_data][product_data][description]': 'Instant download · DRM-free EPUB · An Intimate Translation',
		'line_items[0][price_data][product_data][tax_code]': 'txcd_10302000', // Digital Books - permanent rights (Kevin 2026-12-02 tax fix #1; was txcd_10202001 Downloadable Software)
		'metadata[site]': 'fhb',
		'metadata[window]': 'fhb',
		'metadata[family]': 'bible_ebook',
	};
	assert.deepEqual(Object.fromEntries(ok.sent), FHB_GOLDEN);
	const pv = await call('https://dev.fathersheartbible.pages.dev');
	assert.equal(pv.sent.get('success_url'), 'https://dev.fathersheartbible.pages.dev/ebook-download?s={CHECKOUT_SESSION_ID}', 'a preview returns to itself');
	const same = await call(null);
	assert.equal(same.status, 400);
	assert.equal(same.json.error, 'bible_fhb_only');
	assert.equal(same.sent, null, 'nothing sent to Stripe');
	const vaneure = await call('https://raisedinabarn.org');
	assert.notEqual(vaneure.status, 200);
	assert.equal(vaneure.sent, null);
	const off = await call('https://fathersheartbible.com', { STRIPE_STORE_SECRET_KEY: 'sk_test' });
	assert.equal(off.json.disabled, true, 'no R2 binding: never sell what cannot be delivered');
	assert.equal(off.sent, null);
});

// PER-BOOK COST MODEL (noah, brief store-intl-cost-per-book-20261124; Kevin 2026-11-24: "This needs to get fixed NOW! Our
// site is saying ships to 223 countries but then is it charging $50 a book to do so?"). A book without its own measured
// landed cost used to be sized at the country's 6x9 BIBLE cost; it is now sized from its own specs
// (marginGuard.modelledLandedUsd, data ship-countries.json landedCost.model). Pinned: 1 calibration against EVERY measured
// book cost, 2 the real Ingram quotes/orders of 11-23/24, 3 the guard (never above the Bible, Bibles untouched, floors hold).
async function costModel() {
	const mg = await import('../src/store-engine/lib/marginGuard.ts');
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const { BOOK_SKUS, feeKey } = await import('../src/store-engine/lib/order-pricing.ts');
	const raw = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/ship-countries.json', import.meta.url), 'utf8'));
	const ROW = Object.fromEntries(raw.pending.map((r) => [r.code, r]));
	const live = (code) => LIVE_COUNTRIES.find((c) => c.code === code);
	return { mg, LIVE_COUNTRIES, BOOK_SKUS, feeKey, raw, ROW, live, GRID: Object.keys(raw.landedCost.model.grid) };
}

test('cost model 1 calibration: blind model vs every measured book x grid country (target +-10%, misses listed)', async () => {
	const { mg, BOOK_SKUS, ROW, GRID } = await costModel();
	const rows = [];
	for (const [sku, b] of Object.entries(BOOK_SKUS)) {
		if (!b.costKey) continue;
		for (const code of GRID) {
			const meas = ROW[code]?.landed_cost_usd?.[b.costKey];
			if (typeof meas !== 'number') continue;
			const pred = mg.gridLandedUsd(sku, code); // the grid model never reads the book's own row
			if (pred == null) continue;
			rows.push({ sku, code, meas, pred, err: (pred - meas) / meas });
		}
	}
	const within = rows.filter((r) => Math.abs(r.err) <= 0.1);
	const misses = rows.filter((r) => Math.abs(r.err) > 0.1).sort((a, b) => a.err - b.err);
	console.log(`cost model calibration: ${within.length}/${rows.length} within +-10%`);
	for (const r of misses) console.log(`  miss ${r.sku} ${r.code}: model ${r.pred.toFixed(2)} vs measured ${r.meas} (${(r.err * 100).toFixed(1)}%)`);
	assert.ok(rows.length >= 300, `calibration set is the measured grid (${rows.length})`);
	assert.ok(within.length / rows.length >= 0.85, `>= 85% within +-10% (${within.length}/${rows.length})`);
	// an under-estimate is the dangerous side (a sale below cost): none beyond 25%, and only the known colour-unknown titles
	for (const r of misses.filter((x) => x.err < -0.1)) {
		assert.ok(r.err > -0.25, `${r.sku} ${r.code} under by ${(r.err * 100).toFixed(1)}%`);
		// known: Clowning's interior class is unknown (prints ~$1.85 above B&W); Beloved Identity's AU row came from a different
		// read (pmseoaeo 11-10, bi_source) than the grid the AU knots were fitted on
		assert.ok(/clowning-from-the-heart/.test(r.sku) || (r.sku === 'beloved-identity-pb' && r.code === 'AU'), `${r.sku} ${r.code}: an unexplained under-estimate`);
	}
});

test('cost model 2 real Ingram quotes + orders (11-23/24): model at or above each real per-copy cost, far below the Bible fallback', async () => {
	const { mg, raw, live } = await costModel();
	const GBP = raw.landedCost.fx.USD_GBP;
	// (a) the engine's own method, qty 1 cheapest tracked: pmpublish Ingram calculator 2026-11-24 (checks/fc-landed-costs-20261124)
	//     FC PB to GB: UK site 4.10 + 1.65 handling + 2.31 Economy Tracked = GBP 8.06; to FR: US site $4.75 + $8.73 OSM DDP.
	// (b) the real orders, qty 5 (pmshipping 02:26-02:29Z, quotes in checks/fc-en-authorcopies-quote-20261123/QUOTE.md):
	//     Olive SPK-15053494-1 5 x FC PB to the UK GBP 28.25; Mary SPK-15053290-1 5 x FC PB to France, Premium DDP, GBP 50.76.
	for (const c of [
		{ sku: 'forever-changed-pb', code: 'GB', qty1: 8.06 / GBP, order: 28.25 / 5 / GBP, bibleWas: 37.01 },
		{ sku: 'forever-changed-pb', code: 'FR', qty1: 4.75 + 8.73, order: 50.76 / 5 / GBP, bibleWas: 50.2 },
	]) {
		const m = mg.landedUnitCost(c.sku, live(c.code).landed_cost_usd, c.code);
		assert.ok(Math.abs(m - c.qty1) / c.qty1 <= 0.1, `${c.sku} ${c.code}: model ${m} vs Ingram qty-1 ${c.qty1.toFixed(2)}`);
		// a qty-5 order spreads one shipment over 5 copies (UK), or took a dearer service (France Premium DDP): within 50%
		assert.ok(Math.abs(m - c.order) / c.order <= 0.5, `${c.sku} ${c.code}: model ${m} vs order ${c.order.toFixed(2)}/copy`);
		assert.ok(m < c.bibleWas / 2, `${c.sku} ${c.code}: ${m} vs the Bible fallback ${c.bibleWas}`);
	}
	// Raised in a Barn PB, Cannon SPK-15049724-1 (US, 11-24): Ingram print $6.07/unit
	const riab = mg.modelPrintUsd('raised-in-a-barn-pb', 'US');
	assert.ok(Math.abs(riab - 6.07) / 6.07 <= 0.1, `RIAB PB print model ${riab.toFixed(2)} vs Ingram 6.07`);
	// Forever Changed HB (jacketed, 214 pp): Ingram calculator 11-24 US print $10.91 (pmpublish fc-landed-costs-20261124)
	const fchb = mg.modelPrintUsd('forever-changed-hb', 'US');
	assert.ok(Math.abs(fchb - 10.91) / 10.91 <= 0.1, `FC HB print model ${fchb.toFixed(2)} vs Ingram 10.91`);
	// Tigelaar SPK-15047806-1 is a BIBLE (Dutch jacketed HB to NL, $61.44): Bibles never use the model, their row is untouched
	assert.equal(mg.landedUnitCost('nl-hb', live('NL').landed_cost_usd, 'NL'), live('NL').landed_cost_usd.hc);
});

test('cost model 3 guard: never above the Bible, Bibles untouched, unreadable books keep the Bible bound, the floor holds', async () => {
	const { mg, LIVE_COUNTRIES, BOOK_SKUS, live } = await costModel();
	let modelled = 0;
	for (const c of LIVE_COUNTRIES) {
		if (c.code === 'US' || !c.landed_cost_usd) continue;
		const lc = c.landed_cost_usd;
		for (const [sku, b] of Object.entries(BOOK_SKUS)) {
			const v = mg.landedUnitCost(sku, lc, c.code);
			if (b.costKey && typeof lc[b.costKey] === 'number') {
				assert.equal(v, lc[b.costKey], `${sku} ${c.code}: its own measured cost wins`);
				continue;
			}
			const bible = lc[mg.bookKind(sku) === 'pb' ? 'pb' : 'hc'];
			assert.ok(v != null && v > 0 && v <= bible + 1e-9, `${sku} ${c.code}: ${v} in (0, Bible ${bible}]`);
			if (v < bible) modelled++;
		}
		assert.equal(mg.landedUnitCost('moms-hb', lc, c.code), lc.hc, `${c.code} Bible hc untouched`);
		assert.equal(mg.landedUnitCost('moms-pb', lc, c.code), lc.pb, `${c.code} Bible pb untouched`);
	}
	assert.ok(modelled > 1000, `the model prices books below the Bible bound (${modelled} book x country cells)`);
	// no destination code (an old caller): a book with no own cost keeps the Bible bound, the conservative old rule
	assert.equal(mg.landedUnitCost('forever-changed-pb', { pb: 5, hc: 9 }), 5);
	// FAILURE PATH: a book the model cannot read falls back to the Bible, never to 0
	const unreadable = Object.keys(BOOK_SKUS).filter((s) => mg.bookWeightKg(s) == null);
	for (const s of unreadable) assert.equal(mg.modelledLandedUsd(s, 'GB'), null, `${s} unmodelled`);
	console.log(`unreadable by the cost model (Bible bound kept): ${unreadable.join(', ') || 'none'}`);
	// FAILURE PATH: a country with no landed cost row stays unsized (checkout refuses it)
	assert.equal(mg.landedUnitCost('forever-changed-pb', undefined, 'GB'), null);
	// the floor holds on the modelled cost. These are SMP books: since 1A (Kevin 2026-12-08 "1A 30% min and buyer pays for
	// shipping. - except on FHB.") they carry no per-copy fee abroad; the ORDER's shipping line keeps net >= 30% of total
	for (const code of ['GB', 'FR', 'PL', 'KE', 'BR', 'JP'])
		for (const sku of ['forever-changed-pb', 'forever-changed-hb', 'raised-in-a-barn-hb', 'sms-ultimate-book-marketing-guide-pb'])
			for (const price of [999, 1899, 2899]) {
				assert.equal(mg.handlingFeeCents(sku, price, live(code)), 0, `${sku} ${code}: no per-copy fee`);
				const items = [{ slug: sku, qty: 1, unitCents: price }];
				const ship = mg.orderShippingCents(items, live(code));
				const o = mg.orderNetUsd(items, live(code), ship);
				assert.ok(o.net >= mg.MIN_PROFIT_PCT * o.total - 1e-9, `${sku} ${code} @${price}: net ${o.net} >= 30% of ${o.total}`);
			}
});

test('cost model 4 fee keys: an unmeasured book has its OWN fee key; FC PB to UK/FR no longer carries a Bible-sized fee', async () => {
	const { mg, feeKey, live } = await costModel();
	assert.equal(feeKey('forever-changed-pb', 1899), 'forever-changed-pb1:1899');
	assert.equal(feeKey('beloved-identity-pb', 999), 'bi1:999'); // a measured book keeps its key
	assert.equal(feeKey('moms-pb', 3999), 'pb1:3999'); // Bibles keep theirs
	// 1A (Kevin 2026-12-08): SMP books abroad carry NO per-copy fee; their order's shipping is sized on each book's own
	// specs, so a 214 pp and a 319 pp 8.25x11 book still differ (in the order shipping line now)
	// (fixture was get-out-of-the-fast-pb, 319 pp 8.25x11, until it went Buy on Amazon 2026-12-08: now a 120 pp 8.5x11)
	const f = mg.handlingTable({ 'forever-changed-pb': 1899, 'sms-ultimate-book-marketing-guide-pb': 1899 }, [15], [live('FR')]).FR.fees;
	assert.equal(f['forever-changed-pb1:1899'], 0);
	assert.equal(f['sms-ultimate-book-marketing-guide-pb1:1899'], 0);
	const shipFR = (sku) => mg.orderShippingCents([{ slug: sku, qty: 1, unitCents: 1899 }], live('FR'));
	assert.notEqual(shipFR('forever-changed-pb'), shipFR('sms-ultimate-book-marketing-guide-pb'), 'a 212 pp 5.5x8.5 and a 120 pp 8.5x11 book differ');
	// checkout charges the same shipping the page's server quote shows, and no per-copy handling
	const { shipQuote } = await import('../src/store-engine/lib/storeEngine.ts');
	const r = await post({ counts: { 'forever-changed-pb': 1 }, country: 'FR', returnPath: '/books/forever-changed/' });
	assert.equal(r.status, 200);
	assert.equal(Number(r.form.get('metadata[handling_cents]') ?? 0), 0);
	assert.equal(Number(r.form.get('metadata[shipping_cents]')), shipQuote('FR', { 'forever-changed-pb': 1 }).repeat.cents);
});

// PRE-ORDER (book-skus.json ship_after, Kevin 2026-11-24 MMFI "Payment captured now ... note of delivery in January")
test('pre-order: a ship_after SKU is charged now, its session says preorder + ship_after, its line says when it ships', async () => {
	const { preorderShipAfter, releaseDateText } = await import('../src/store-engine/lib/order-pricing.ts');
	const reg = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).skus;
	const date = reg['make-me-feel-important-pb'].ship_after;
	assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
	// the date boundary: a pre-order the day before, an ordinary sale on the day (failure path of the switch)
	const dayBefore = new Date(`${date}T00:00:00Z`);
	dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
	assert.equal(preorderShipAfter('make-me-feel-important-pb', dayBefore), date);
	assert.equal(preorderShipAfter('make-me-feel-important-pb', new Date(`${date}T00:00:00Z`)), null);
	assert.equal(preorderShipAfter('the-pyramid-principle-pb', dayBefore), null, 'a row without ship_after is never a pre-order');
	assert.equal(releaseDateText('2027-01-07'), 'January 7, 2027');
	const r = await post({ counts: { 'make-me-feel-important-pb': 1, 'make-me-feel-important-hb': 2 }, country: 'US', returnPath: '/books/make-me-feel-important/' });
	assert.equal(r.status, 200);
	const f = r.form;
	assert.equal(f.get('mode'), 'payment', 'payment captured now');
	assert.equal(f.get('cancel_url'), 'https://spiritmediapublishing.com/books/make-me-feel-important/?order=canceled#order');
	if (preorderShipAfter('make-me-feel-important-pb')) {
		assert.equal(f.get('metadata[preorder]'), 'true');
		assert.equal(f.get('metadata[ship_after]'), date);
		assert.equal(f.get('metadata[preorder_skus]'), 'make-me-feel-important-pb,make-me-feel-important-hb');
		for (const i of [0, 1])
			assert.match(f.get(`line_items[${i}][price_data][product_data][description]`), new RegExp(`Pre-order: ships at release\\. Releasing ${releaseDateText(date)}$`));
		// the shipping options name the release and carry no business-day estimate (it would count from today)
		assert.match(f.get('shipping_options[0][shipping_rate_data][display_name]'), new RegExp(`\\(ships at release · Releasing ${releaseDateText(date)}\\)$`));
		assert.equal([...f.keys()].filter((k) => k.includes('[delivery_estimate]')).length, 0);
	} else assert.equal(f.get('metadata[preorder]'), null, 'released: an ordinary sale');
	// an ordinary book carries none of it
	const o = await post({ counts: { 'the-pyramid-principle-pb': 1 }, country: 'US', returnPath: '/books/the-pyramid-principle/' });
	for (const k of ['metadata[preorder]', 'metadata[ship_after]', 'metadata[preorder_skus]']) assert.equal(o.form.get(k), null, k);
	assert.doesNotMatch(o.form.get('line_items[0][price_data][product_data][description]'), /Pre-order/);
	assert.ok([...o.form.keys()].some((k) => k.includes('[delivery_estimate]')), 'an ordinary order keeps its delivery estimate');
	assert.doesNotMatch(o.form.get('shipping_options[0][shipping_rate_data][display_name]'), /release/);
});

// Beloved Daily PB (Kevin 2026-12-22 16:26Z "There is NO rule anywhere to wait until it is orderable on Ingram. Under the
// buy now please put To be Shipped after 12/25/26."): sold now at $17.99 on the SAME ship_after mechanism + its own line.
test('Beloved Daily PB: sold now $17.99, ship_after 2026-12-25 on the session, ship-after line removed 2026-12-30', async () => {
	const { preorderShipAfter, shipAfterLine } = await import('../src/store-engine/lib/order-pricing.ts');
	const before = new Date('2026-12-22T12:00:00Z');
	const on = new Date('2026-12-25T00:00:00Z');
	assert.equal(preorderShipAfter('beloved-daily-pb', before), '2026-12-25');
	assert.equal(shipAfterLine('beloved-daily-pb', before), null, 'line removed 2026-12-30 (Kevin: out-of-date, no new date)');
	assert.equal(shipAfterLine('beloved-daily-pb', on), null, 'on the date: an ordinary sale, no line');
	assert.equal(shipAfterLine('make-me-feel-important-pb', before), null, 'opt-in: MMFI keeps its own pre-order wording');
	assert.equal(preorderShipAfter('beloved-daily-ebook', before), null, 'the eBook is an ordinary sale');
	const r = await post({ counts: { 'beloved-daily-pb': 1 }, country: 'US', returnPath: '/books/beloved-daily/' });
	assert.equal(r.status, 200);
	assert.equal(r.form.get('mode'), 'payment');
	assert.equal(r.form.get('line_items[0][price_data][unit_amount]'), '1799');
	if (preorderShipAfter('beloved-daily-pb')) {
		assert.equal(r.form.get('metadata[preorder]'), 'true');
		assert.equal(r.form.get('metadata[ship_after]'), '2026-12-25');
	}
});

// ── UKRAINE / NOVA POSHTA FORWARDER ROUTE (Kevin 2026-11-25, brief jobs/pmshipping-ukraine-np-route-20261125.md) ──────
// Bibles to UA ship Standard Ground to the buyer's Nova Poshta US address: NO first-order 15%, ONE $30.00 "Nova Poshta
// delivery credit" per order (Stripe amount_off coupon), net per SKU = the measured CSV, and a SKU below $0 is REFUSED.
const NP_CSV = '/home/deploy/projects/shipper-desk/research/ukraine-np-20261125/ukraine-np-pricing.csv';
const npDeps = (first = true, coupon = 'NOVA_POSHTA_30') => ({ ...engineDeps(first), forwarderCoupon: async () => coupon });

test('UA forwarder: a Bible cart gets the -$30 Nova Poshta credit once, NO WELCOME15, list price, no expedited, desk metadata', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	let looked = 0;
	const deps = { ...npDeps(true), isFirstOrder: async () => (looked++, true) };
	const r = await checkoutForm({ counts: { 'lang-uk-pb': 1, 'lang-uk-hb': 2 }, country: 'UA', email: 'new@y.co' }, A_SMP, deps);
	const f = r.form;
	assert.ok(f, JSON.stringify(r));
	assert.equal(looked, 0, 'no first-order lookup on the forwarder route');
	assert.equal(f['discounts[0][coupon]'], 'NOVA_POSHTA_30');
	assert.equal(f['discounts[0][promotion_code]'], undefined, 'no WELCOME15');
	assert.equal(Object.keys(f).filter((k) => k.startsWith('discounts[')).length, 1, 'ONE credit per order, not per book');
	assert.equal(f['metadata[pct_off]'], 0);
	assert.deepEqual([f['line_items[0][price_data][unit_amount]'], f['line_items[1][price_data][unit_amount]']], [9999, 7999], 'list prices (hb x2, pb x1)');
	assert.equal(f['line_items[2][quantity]'], undefined, 'no handling line');
	assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')), 'no expedited option on this route');
	// Kevin 2026-12-03 "Did you redo Ukraine?": the receiver's Nova Poshta US address is taken AT CHECKOUT (US only)
	assert.equal(f['shipping_address_collection[allowed_countries][0]'], 'US', 'Stripe collects the Nova Poshta US address');
	assert.equal(f['shipping_address_collection[allowed_countries][1]'], undefined, 'US only');
	assert.match(f['custom_text[submit][message]'], /^Nova Poshta delivery credit: -\$30\.00 \(covers your Nova Poshta fee from the US to Ukraine\)/);
	assert.equal(
		f['custom_text[shipping_address][message]'],
		"Orders to Ukraine ship through Nova Poshta. You will need the receiver's Nova Poshta US address and Nova Poshta account code to continue. The receiver registers free at npshopping.com. Enter that address here: the receiver's name, 27 Merry Lane, East Hanover, NJ 07936, United States, with their Nova Poshta account code on address line 2. Nova Poshta delivers it on to Ukraine.",
	);
	assert.doesNotMatch(JSON.stringify(f), /after payment|reply to your order/i, 'no post-payment address step');
	assert.deepEqual([f['metadata[ship_via]'], f['metadata[credit_cents]'], f['metadata[ship_country]']], ['NP_US', 3000, 'UA']);
});

test('UA forwarder: every one of the 150 CSV SKUs nets exactly the measured CSV figure (>= $0) and carries no handling fee', { skip: !fs.existsSync(NP_CSV) && 'Bethel-only CSV absent (CF build)' }, async () => {
	const { netPerItemUsd, handlingFeeCents } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const ua = countryFor('UA');
	const rows = fs.readFileSync(NP_CSV, 'utf8').trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r[1] === 'full');
	assert.equal(rows.length, 150);
	for (const [sku, , price, , , , , , , net] of rows) {
		const c = Math.round(Number(price) * 100);
		const got = netPerItemUsd(sku, c, ua);
		assert.ok(Math.abs(got - Number(net)) < 0.011, `${sku}: engine ${got} vs CSV ${net}`);
		assert.ok(got >= 0, `${sku} nets below $0`);
		assert.equal(handlingFeeCents(sku, c, ua), 0, `${sku}: no fee`);
	}
});

test('UA forwarder FAILURE PATHS: a SKU netting < $0 or unmeasured is REFUSED (never a fee); no coupon = no session', async () => {
	const { marginCheck, handlingFeeCents } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor, buildLive, PENDING_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const ua = countryFor('UA');
	assert.ok(marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'UA', [ua]).ok, 'real cost passes');
	// injected: moms-hb costs $80 to land -> 99.99 - 4.70 - 80 - 30 < 0
	const bad = { ...ua, forwarder: { ...ua.forwarder, landed_usd: { ...ua.forwarder.landed_usd, 'moms-hb': 80 } } };
	const m = marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'UA', [bad]);
	assert.equal(m.ok, false, 'a SKU below $0 net must be refused');
	assert.equal(handlingFeeCents('moms-hb', 9999, bad), 0, 'refused, never priced up with a fee');
	const unmeasured = { ...ua, forwarder: { ...ua.forwarder, landed_usd: {} } };
	assert.match(marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'UA', [unmeasured]).reason, /no landed cost/);
	// the coupon is missing / wrong in Stripe: refused before a session exists
	// a caller that wires no coupon lookup at all (FHB /dvc-checkout until it re-syncs) is refused the same way
	for (const deps of [npDeps(true, null), engineDeps(true)]) {
		const r = await checkoutForm({ counts: { 'moms-hb': 1 }, country: 'UA', email: 'new@y.co' }, A_SMP, deps);
		assert.deepEqual([r.status, r.body?.error], [503, 'credit_unavailable']);
	}
	// a malformed route in the data fails the build
	const pend = PENDING_COUNTRIES.map((p) => (p.code === 'UA' ? { ...p, forwarder: { ...p.forwarder, credit_cents: 0 } } : p));
	assert.throws(() => buildLive([], pend, ['UA']), /malformed forwarder/);
});

test('UA forwarder: the store endpoint checks the coupon in Stripe (amount + currency) and refuses a drifted one', async () => {
	const { forwarderCoupon } = await import('../src/store-engine/lib/storeEngine.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const f = countryFor('UA').forwarder;
	const stub = (o, ok = true) => (globalThis.fetch = async () => new Response(JSON.stringify(o), { status: ok ? 200 : 404 }));
	stub({ id: 'NOVA_POSHTA_30', valid: true, amount_off: 3000, currency: 'usd' });
	assert.equal(await forwarderCoupon('sk_test', f), 'NOVA_POSHTA_30');
	for (const o of [{ id: 'X', valid: true, amount_off: 2500, currency: 'usd' }, { id: 'X', valid: false, amount_off: 3000, currency: 'usd' }, { id: 'X', valid: true, amount_off: 3000, currency: 'eur' }]) {
		stub(o);
		assert.equal(await forwarderCoupon('sk_test', f), null, JSON.stringify(o));
	}
	stub({ error: {} }, false);
	assert.equal(await forwarderCoupon('sk_test', f), null);
});

test('UA forwarder leaves everything else alone: US/GB/DE Bibles AND books keep WELCOME15 + options, no credit', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	for (const c of ['US', 'GB', 'DE']) {
		const f = (await checkoutForm({ counts: { 'moms-hb': 1 }, country: c, email: 'new@y.co' }, A_SMP, npDeps(true))).form;
		assert.equal(f['discounts[0][coupon]'], undefined, `${c}: no credit`);
		assert.equal(f['metadata[ship_via]'], undefined, `${c}: no forwarder`);
		assert.equal(f['metadata[pct_off]'], 15, `${c}: first-order 15% still applies`);
		assert.ok(Object.keys(f).some((k) => k.startsWith('shipping_options[1]')), `${c}: expedited still offered`);
	}
	for (const c of ['US', 'GB', 'DE']) {
		const f = (await checkoutForm({ counts: { 'the-pyramid-principle-hb': 1 }, country: c, email: 'new@y.co' }, A_SMP, npDeps(true))).form;
		assert.ok(f, c);
		assert.equal(f['discounts[0][coupon]'], undefined, `${c} book: no credit`);
		assert.equal(f['metadata[ship_via]'], undefined, `${c} book: no forwarder`);
		assert.doesNotMatch(JSON.stringify(f), /Nova Poshta|npshopping/i, `${c} book: the route is never named`);
	}
});

// SHIP-TO COUNTRY RULE (Kevin 2026-11-26 L3025): "this is not to be a product provision but a country provision for all
// products. ONLY Ukhraine checkout forms should show this credit. NO other buyer should even know about the (Nova Poshta)
// checkout option and credit -- ... should show for all Ukhrain address even when buyer in US". Scope = ONE setting.
test('UA ship-to: a BOOK and a BIBLE each get the ONE -$30 Nova Poshta credit, no WELCOME15 (scope all, L3025)', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	assert.equal(countryFor('UA').forwarder.scope, 'all', 'the live setting is all physical products');
	for (const counts of [{ 'the-pyramid-principle-hb': 1 }, { 'moms-hb': 1 }, { 'the-pyramid-principle-pb': 2, 'moms-pb': 1 }]) {
		let looked = 0;
		const deps = { ...npDeps(true), isFirstOrder: async () => (looked++, true) };
		const r = await checkoutForm({ counts, country: 'UA', email: 'us-buyer@y.co' }, A_SMP, deps);
		const f = r.form;
		assert.ok(f, JSON.stringify(r));
		assert.equal(f['discounts[0][coupon]'], 'NOVA_POSHTA_30', JSON.stringify(counts));
		assert.equal(Object.keys(f).filter((k) => k.startsWith('discounts[')).length, 1, 'ONE credit per order');
		assert.equal(looked, 0, 'no WELCOME15 lookup to Ukraine');
		assert.equal(f['metadata[pct_off]'], 0);
		assert.equal(f['metadata[ship_via]'], 'NP_US');
		assert.match(f['custom_text[submit][message]'], /^Nova Poshta delivery credit: -\$30\.00 \(covers your Nova Poshta fee from the US to Ukraine\)/);
	}
});

test('UA ship-to: a BOOK nets >= its floor AFTER the credit (modelled NP cost + handling fee); a Bible stays fee-free', async () => {
	const { netPerItemUsd, handlingFeeCents, forwarderLandedUsd, floorForSku, marginCheck } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const { SOLD_ROWS: bs } = await import('../src/store-engine/lib/order-pricing.ts');
	const ua = countryFor('UA');
	let n = 0;
	for (const [sku, b] of Object.entries(bs)) {
		const landed = forwarderLandedUsd(sku, ua.forwarder);
		if (landed == null) continue;
		n++;
		const fee = handlingFeeCents(sku, b.list_cents, ua);
		const net = netPerItemUsd(sku, b.list_cents, ua, fee);
		assert.ok(net >= floorForSku(sku, ua) - 1e-9, `${sku}: net ${net} after the $30 credit`);
		assert.ok(marginCheck([{ slug: sku, retail: b.list_cents }], 0, 'UA', [ua]).ok, sku);
	}
	assert.ok(n >= 50, `books priced to UA: ${n}`);
	assert.equal(handlingFeeCents('moms-hb', 9999, ua), 0, 'a Bible on the route never takes a fee');
});

test('UA ship-to credit text comes from the SERVER only: shipToCredit answers UA, null for US/GB/DE; the endpoint is read-only', async () => {
	const { shipToCredit } = await import('../src/store-engine/lib/storeEngine.ts');
	const skus = ['the-pyramid-principle-hb', 'moms-hb', 'beloved-identity-ebook'];
	const ua = shipToCredit('ua', skus);
	assert.deepEqual(ua, {
		country: 'UA',
		cents: 3000,
		label: 'Nova Poshta delivery credit: -$30.00 (covers your Nova Poshta fee from the US to Ukraine)',
		notice: "Orders to Ukraine ship through Nova Poshta. You will need the receiver's Nova Poshta US address and Nova Poshta account code to continue. The receiver registers free at npshopping.com.",
		via: "Shipped through Nova Poshta to the receiver's US address",
		name: 'Nova Poshta delivery credit',
		eligible: ['the-pyramid-principle-hb', 'moms-hb'],
	});
	for (const c of ['US', 'GB', 'DE', '', undefined]) assert.equal(shipToCredit(c, skus), null, String(c));
	// the endpoint: FHB origin, CORS, no Stripe call
	let stripe = 0;
	globalThis.fetch = async () => (stripe++, new Response('{}'));
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const ask = async (country) => {
		const request = new Request('https://spiritmediapublishing.com/store-checkout', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'https://fathersheartbible.com' },
			body: JSON.stringify({ shipToCredit: true, country, skus }),
		});
		const res = await onRequestPost({ request, env: { STRIPE_STORE_SECRET_KEY: 'sk_test_x' } });
		return { res, body: await res.json() };
	};
	const a = await ask('UA');
	assert.equal(a.res.headers.get('access-control-allow-origin'), 'https://fathersheartbible.com');
	assert.equal(a.body.credit.label, ua.label);
	for (const c of ['US', 'GB', 'DE']) {
		const r = await ask(c);
		assert.equal(r.body.credit, null, c);
		assert.doesNotMatch(JSON.stringify(r.body), /Nova Poshta/, c);
	}
	assert.equal(stripe, 0, 'no Stripe call, no session');
});

test('scope SETTING bibles: a book to UA rides no route (no credit, own costs); a Bible still does', async () => {
	const { forwarderFor, handlingFeeCents } = await import('../src/store-engine/lib/marginGuard.ts');
	const { shipToCredit } = await import('../src/store-engine/lib/storeEngine.ts');
	const { countryFor, buildLive, PENDING_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const ua = countryFor('UA');
	const bib = { ...ua, forwarder: { ...ua.forwarder, scope: 'bibles' } };
	assert.equal(forwarderFor('the-pyramid-principle-hb', bib), null);
	assert.ok(forwarderFor('moms-hb', bib));
	assert.ok(forwarderFor('the-pyramid-principle-hb', ua), 'scope all: the book rides it');
	assert.deepEqual(shipToCredit('UA', ['the-pyramid-principle-hb', 'moms-hb'], bib).eligible, ['moms-hb']);
	assert.deepEqual(shipToCredit('UA', ['the-pyramid-principle-hb', 'moms-hb'], ua).eligible, ['the-pyramid-principle-hb', 'moms-hb']);
	assert.equal(handlingFeeCents('moms-hb', 9999, bib), 0);
	// both settings build; anything else is a malformed route
	for (const scope of ['all', 'bibles'])
		assert.doesNotThrow(() => buildLive([], PENDING_COUNTRIES.map((p) => (p.code === 'UA' ? { ...p, forwarder: { ...p.forwarder, scope } } : p)), ['UA']), scope);
	assert.throws(() => buildLive([], PENDING_COUNTRIES.map((p) => (p.code === 'UA' ? { ...p, forwarder: { ...p.forwarder, scope: 'books' } } : p)), ['UA']), /malformed forwarder/);
});

// UKRAINE BYTE-FOR-BYTE (Kevin 2026-12-03 "Ukhraine is in a war. PH is not"): removing the PH credit must not move ONE
// byte of UA behaviour. The golden was recorded from the engine BEFORE that change (6024121): 5 UA checkout forms, the
// order form's shipToCredit answer, and [handling fee, net] for every SKU in it. Dates normalised; new SKUs ignored.
test('UA unchanged byte-for-byte vs the pre-PH-change golden: forms, $30 credit answer, every SKU fee + net', async () => {
	const { checkoutForm, shipToCredit } = await import('../src/store-engine/lib/storeEngine.ts');
	const { handlingFeeCents, netPerItemUsd } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const gold = JSON.parse(fs.readFileSync(new URL('./fixtures/ua-forwarder-golden.json', import.meta.url), 'utf8'));
	const { SOLD_ROWS: bs } = await import('../src/store-engine/lib/order-pricing.ts');
	const deps = { ...engineDeps(true), forwarderCoupon: async () => 'NOVA_POSHTA_30' };
	const norm = (o) => JSON.parse(JSON.stringify(o).replace(/date=\d{4}-\d{2}-\d{2}/g, 'date=D'));
	const carts = [
		{ 'lang-uk-pb': 1, 'lang-uk-hb': 2 },
		{ 'moms-hb': 1 },
		{ 'the-pyramid-principle-hb': 1 },
		{ 'the-pyramid-principle-pb': 2, 'moms-pb': 1 },
		{ 'soar-to-success-pb': 3, 'moms-hb': 1 },
	];
	assert.equal(gold.forms.length, carts.length);
	for (const [i, counts] of carts.entries())
		assert.deepEqual(norm(await checkoutForm({ counts, country: 'UA', email: 'new@y.co' }, A_SMP, deps)), gold.forms[i], JSON.stringify(counts));
	assert.deepEqual(shipToCredit('UA', ['the-pyramid-principle-hb', 'moms-hb', 'soar-to-success-pb']), gold.credit);
	assert.equal(gold.credit.cents, 3000);
	const ua = countryFor('UA');
	const { NOT_AT_PRINTER_SKUS } = await import('../src/store-engine/lib/order-pricing.ts');
	const skus = Object.keys(gold.nets).filter((k) => !NOT_AT_PRINTER_SKUS.includes(k)); // off sale = no fee to compare
	assert.ok(skus.length >= 200, `golden SKUs: ${skus.length}`);
	for (const sku of skus) {
		const list = bs[sku]?.list_cents ?? 9999;
		const fee = handlingFeeCents(sku, list, ua);
		assert.deepEqual([fee, netPerItemUsd(sku, list, ua, fee)], gold.nets[sku], sku);
	}
});

// ── PHILIPPINES / BUYANDSHIP FORWARDER ROUTE (Kevin 2026-12-03 ~21:15Z "Need this for barbara and all PH orders." + ~21:25Z
// Barbara's books to Edz = scope all) — the SAME machinery as UA: Ingram LS US Standard Ground to the receiver's Buyandship
// Portland address, NO first-order 15%, ONE per-order credit, no expedited, no direct DDP option, desk metadata. The text
// says who pays each leg (feedback_say_who_pays_every_leg) and works when the RECEIVER (not the buyer) registers.
// NO CREDIT ON PH (Kevin 2026-12-03 "Why are we giving $30 credit? Ukhraine is in a war. PH is not" + 2026-11-26 L3025
// "ONLY Ukhraine checkout forms should show this credit"): the route carries no credit block, never looks a coupon up,
// applies none, and no text anywhere on it says "credit". UA keeps its $30 Nova Poshta credit, unchanged.
// `coupons` counts every coupon lookup: on PH it must stay 0 (a stub that WOULD answer a coupon proves none is applied).
let coupons = 0;
const basDeps = (first = true, coupon = 'ANY_COUPON') => ({ ...engineDeps(first), forwarderCoupon: async () => (coupons++, coupon) });
const CREDIT_WORD = /credit|BUYANDSHIP_30|-\$30\b/i;

test('PH forwarder: a Bible cart gets NO credit, NO coupon, NO WELCOME15, list price, no expedited, receiver wording', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const { countryFor, forwarderCreditCents } = await import('../src/store-engine/lib/shipCountries.ts');
	const ph = countryFor('PH');
	assert.deepEqual([ph.forwarder.id, ph.forwarder.scope, ph.forwarder.sales_tax_rate, ph.forwarder.first_order], ['BAS_US', 'all', 0, false]);
	for (const k of ['credit_cents', 'coupon', 'credit_name', 'credit_note']) assert.equal(k in ph.forwarder, false, `PH carries no ${k}`);
	assert.equal(forwarderCreditCents(ph.forwarder), 0);
	let looked = 0;
	coupons = 0;
	const deps = { ...basDeps(true), isFirstOrder: async () => (looked++, true) };
	const f = (await checkoutForm({ counts: { 'moms-pb': 1, 'moms-hb': 2 }, country: 'PH', email: 'barbara@y.co' }, A_SMP, deps)).form;
	assert.ok(f);
	assert.equal(looked, 0, 'no first-order lookup on the forwarder route');
	assert.equal(coupons, 0, 'no coupon lookup on PH');
	assert.equal(Object.keys(f).filter((k) => k.startsWith('discounts[')).length, 0, 'no coupon, no WELCOME15: nothing off');
	assert.equal(f['metadata[credit_cents]'], undefined, 'no credit in the session metadata');
	assert.doesNotMatch(JSON.stringify(f), CREDIT_WORD, 'no credit wording anywhere in the Stripe session');
	assert.equal(f['metadata[pct_off]'], 0);
	assert.deepEqual([f['line_items[0][price_data][unit_amount]'], f['line_items[1][price_data][unit_amount]']], [9999, 7999], 'list prices');
	assert.equal(f['line_items[2][quantity]'], undefined, 'no handling line on a Bible');
	assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')), 'no expedited (DDP) option');
	// Kevin 2026-12-03 "Can't the order form for PH show You will need buyandship address to continue?": the receiver's
	// Buyandship US address is the Stripe shipping address (US only); the true destination rides in metadata
	assert.equal(f['shipping_address_collection[allowed_countries][0]'], 'US');
	assert.equal(f['shipping_address_collection[allowed_countries][1]'], undefined, 'US only');
	assert.deepEqual([f['metadata[ship_via]'], f['metadata[ship_country]']], ['BAS_US', 'PH']);
	const addr = f['custom_text[shipping_address][message]'];
	const submit = f['custom_text[submit][message]'];
	assert.equal(
		addr,
		"Orders to the Philippines ship through Buyandship. You will need the receiver's Buyandship US address and Buyandship member code to continue. The receiver registers free at buyandship.ph. Enter that address here: the receiver's name, 13822 NE Airport Way, Portland, OR 97251-9614, United States, with their Buyandship member code on address line 2. Buyandship delivers it on to the Philippines.",
	);
	assert.doesNotMatch(addr + submit, /after payment|reply to your order/i, 'no post-payment address step');
	// who pays each leg, plainly: us (print + US leg), the receiver (Buyandship leg); no credit sentence
	assert.equal(
		submit,
		"We print and ship to Buyandship's US warehouse. Buyandship bills the receiver for delivery to the Philippines (about $28 to $30 for one Bible). Sold and shipped by Spirit Media Publishing.",
	);
	assert.doesNotMatch(addr + submit, /Nova Poshta|npshopping|branch|collect your parcel/i, 'no Ukraine wording leaks');
	for (const t of [addr, submit]) assert.ok(t.length <= 1200, 'Stripe custom_text cap');
});

test('PH forwarder: every one of the 150 Bible SKUs nets list - Stripe - landed, NO credit deduction (Oregon tax 0), no fee', { skip: !fs.existsSync(NP_CSV) && 'Bethel-only CSV absent (CF build)' }, async () => {
	const { netPerItemUsd, handlingFeeCents, marginCheck } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const ph = countryFor('PH');
	const rows = fs.readFileSync(NP_CSV, 'utf8').trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r[1] === 'full');
	assert.equal(rows.length, 150);
	for (const [sku, , price, unit, ship, , exempt] of rows) {
		assert.ok(Math.abs(ph.forwarder.landed_usd[sku] - Number(exempt)) < 0.006, `${sku}: landed = unit + ground, no tax`);
		assert.ok(Math.abs(Number(unit) + Number(ship) - Number(exempt)) < 0.006, sku);
		const c = Math.round(Number(price) * 100);
		const net = netPerItemUsd(sku, c, ph);
		const want = Number(price) - (Number(price) * 0.044 + 0.3) - Number(exempt);
		assert.ok(Math.abs(net - want) < 0.011, `${sku}: ${net} vs ${want}`);
		assert.ok(net >= 0, `${sku} nets below $0`);
		assert.equal(handlingFeeCents(sku, c, ph), 0, `${sku}: no fee`);
		assert.ok(marginCheck([{ slug: sku, retail: c }], 0, 'PH', [ph]).ok, sku);
	}
});

test('PH ship-to: books ride the route too (scope all), NO credit; each book nets >= its floor; the $30-credit fee is gone', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const { netPerItemUsd, handlingFeeCents, forwarderLandedUsd, floorForSku } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	const ph = countryFor('PH');
	coupons = 0;
	const f = (await checkoutForm({ counts: { 'moms-hb': 1, 'soar-to-success-pb': 3 }, country: 'PH', email: 'barbara@y.co' }, A_SMP, basDeps(true))).form;
	assert.ok(f);
	assert.equal(coupons, 0, 'no coupon lookup');
	assert.equal(Object.keys(f).filter((k) => k.startsWith('discounts[')).length, 0, 'no credit, no coupon');
	assert.doesNotMatch(JSON.stringify(f), CREDIT_WORD);
	assert.equal(f['metadata[ship_via]'], 'BAS_US');
	// the per-copy handling fee on a small book was sized to absorb the $30 credit (SOAR PB $9.99: $34.99 a copy); with no
	// credit it is only the real shortfall of list against the landed cost ($12.48): $3.99
	assert.equal(handlingFeeCents('soar-to-success-pb', 999, ph), 399, 'SOAR PB fee without the credit');
	const ua = countryFor('UA');
	assert.equal(handlingFeeCents('soar-to-success-pb', 999, ua), 3599, 'UA keeps its credit-sized fee, unchanged');
	const soarLine = Object.entries(f).find(([k, v]) => /\[product_data\]\[name\]$/.test(k) && /handling/i.test(String(v)));
	assert.ok(soarLine, 'the book line still carries its (small) handling fee');
	// checkout charges SOAR PB at its raised list $10.99 (US 30% list raise, Kevin 2026-12-08 "1B"): its PH fee is $2.99
	assert.equal(f[soarLine[0].replace('[product_data][name]', '[unit_amount]')], 299);
	const { SOLD_ROWS: bs } = await import('../src/store-engine/lib/order-pricing.ts');
	let n = 0;
	for (const [sku, b] of Object.entries(bs)) {
		const landed = forwarderLandedUsd(sku, ph.forwarder);
		if (landed == null) continue;
		n++;
		const fee = handlingFeeCents(sku, b.list_cents, ph);
		assert.ok(netPerItemUsd(sku, b.list_cents, ph, fee) >= floorForSku(sku, ph) - 1e-9, sku);
	}
	assert.ok(n >= 50, `books priced to PH: ${n}`);
});

test('PH forwarder FAILURE PATHS: a session WITHOUT a coupon (no lookup at all); a Bible below $0 is refused; no other country names Buyandship', async () => {
	const { checkoutForm, shipToCredit, forwarderCoupon } = await import('../src/store-engine/lib/storeEngine.ts');
	const { marginCheck } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	// a caller with no coupon lookup, or a lookup that answers null, still gets a PH session: nothing waits on a credit
	for (const deps of [basDeps(true, null), engineDeps(true)]) {
		const r = await checkoutForm({ counts: { 'moms-hb': 1 }, country: 'PH', email: 'new@y.co' }, A_SMP, deps);
		assert.ok(r.form, JSON.stringify(r));
		assert.equal(r.form['metadata[ship_via]'], 'BAS_US', 'the forwarder route, never the direct DDP route');
		assert.equal(Object.keys(r.form).filter((k) => k.startsWith('discounts[')).length, 0);
	}
	const ph = countryFor('PH');
	// the Stripe coupon lookup refuses a route with no credit before any network call
	let net = 0;
	globalThis.fetch = async () => (net++, new Response(JSON.stringify({ id: 'X', valid: true, amount_off: 3000, currency: 'usd' })));
	assert.equal(await forwarderCoupon('sk_test', ph.forwarder), null);
	assert.equal(net, 0, 'no Stripe call for a route with no credit');
	const bad = { ...ph, forwarder: { ...ph.forwarder, landed_usd: { ...ph.forwarder.landed_usd, 'moms-hb': 80 } } };
	assert.ok(marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'PH', [ph]).ok, 'real cost passes');
	// injected: $100 landed -> 99.99 - 4.70 - 100 < 0, refused even with no credit to deduct
	const worse = { ...ph, forwarder: { ...ph.forwarder, landed_usd: { ...ph.forwarder.landed_usd, 'moms-hb': 100 } } };
	assert.equal(marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'PH', [worse]).ok, false);
	assert.ok(marginCheck([{ slug: 'moms-hb', retail: 9999 }], 0, 'PH', [bad]).ok, '$80 landed nets > $0 without a credit');
	assert.deepEqual(shipToCredit('ph', ['moms-hb']), {
		country: 'PH',
		cents: 0,
		label: '',
		notice: "Orders to the Philippines ship through Buyandship. You will need the receiver's Buyandship US address and Buyandship member code to continue. The receiver registers free at buyandship.ph.",
		via: "Shipped through Buyandship to the receiver's US address",
		name: '',
		eligible: ['moms-hb'],
	});
	assert.doesNotMatch(JSON.stringify(shipToCredit('ph', ['moms-hb'])), CREDIT_WORD, 'the order form is told no credit');
	// a route without its warehouse or code label cannot tell the buyer which address: the build fails closed
	const { buildLive, PENDING_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	for (const broke of [{ warehouse: undefined }, { code_label: '' }, { warehouse: { ...ph.forwarder.warehouse, postal_code: '9725' } }])
		assert.throws(() => buildLive([], PENDING_COUNTRIES.map((p) => (p.code === 'PH' ? { ...p, forwarder: { ...p.forwarder, ...broke } } : p)), ['PH']), /malformed forwarder/, JSON.stringify(broke));
	// the credit block is all-or-nothing: none (PH) builds; a partial block or a zero amount is malformed
	for (const broke of [{ coupon: 'X' }, { credit_cents: 3000 }, { credit_cents: 0, coupon: 'X', credit_name: 'n', credit_note: 'n' }, { credit_cents: 3000, coupon: 'X', credit_name: 'n' }])
		assert.throws(() => buildLive([], PENDING_COUNTRIES.map((p) => (p.code === 'PH' ? { ...p, forwarder: { ...p.forwarder, ...broke } } : p)), ['PH']), /malformed forwarder/, JSON.stringify(broke));
	assert.doesNotThrow(() => buildLive([], PENDING_COUNTRIES, ['PH', 'UA']));
	assert.match(shipToCredit('UA', ['moms-hb']).label, /^Nova Poshta/, 'UA keeps its own route');
	for (const c of ['US', 'GB', 'ID', 'IN']) {
		assert.equal(shipToCredit(c, ['moms-hb']), null, c);
		const f = (await checkoutForm({ counts: { 'moms-hb': 1 }, country: c, email: 'new@y.co' }, A_SMP, basDeps(true))).form;
		assert.doesNotMatch(JSON.stringify(f), /Buyandship|buyandship/, `${c}: the route is never named`);
	}
});

test('FORWARDER ONE ENGINE RULE (Kevin 2026-11-15 "NEVER bottleneck us"): a language Bible with NO measured route cost ships PH + UA on the route\'s costliest measured single-volume Bible of its binding; a set never borrows it', async () => {
	const { checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const { forwarderLandedUsd, marginCheck } = await import('../src/store-engine/lib/marginGuard.ts');
	const { countryFor } = await import('../src/store-engine/lib/shipCountries.ts');
	for (const code of ['PH', 'UA']) {
		const c = countryFor(code);
		const lu = c.forwarder.landed_usd;
		for (const [sku, b] of [['lang-ki-pb', 'pb'], ['lang-ki-hb', 'hb'], ['lang-nri-pb', 'pb'], ['lang-yaf-hb', 'hb']]) {
			assert.equal(typeof lu[sku], 'undefined', `${code} ${sku}: the case under test is UNMEASURED`);
			const max = Math.max(...Object.entries(lu).filter(([k, v]) => /^lang-.*-(hb|pb)$/.test(k) && k.endsWith(`-${b}`) && typeof v === 'number').map(([, v]) => v));
			assert.ok(forwarderLandedUsd(sku, c.forwarder) >= max - 1e-9, `${code} ${sku}: costed at the dearest measured ${b}`);
			assert.ok(marginCheck([{ slug: sku, retail: b === 'hb' ? 9999 : 7999 }], 0, code, [c]).ok, `${code} ${sku}`);
		}
		const r = await checkoutForm({ counts: { 'lang-ki-pb': 1, 'lang-ki-hb': 1 }, country: code, email: 'new@y.co' }, A_SMP, basDeps(true));
		assert.ok(r.form, `${code}: ${JSON.stringify(r.body ?? r).slice(0, 200)}`);
		assert.equal(r.form['metadata[ship_via]'], c.forwarder.id);
		// a measured SKU keeps its OWN cost (never the max)
		assert.equal(forwarderLandedUsd('lang-zh-hant-pb', c.forwarder), lu['lang-zh-hant-pb']);
		// a 3-volume set with no measured cost is never priced off a single volume
		const noSet = { ...c.forwarder, landed_usd: Object.fromEntries(Object.entries(lu).filter(([k]) => !k.startsWith('lp-set-'))) };
		assert.equal(forwarderLandedUsd('lp-set-pb', noSet), null, `${code}: an unmeasured set stays refused`);
	}
});

test('no built SMP page or bundle names the Nova Poshta route (it reaches a page only from the server)', () => {
	const dist = new URL('../dist/', import.meta.url);
	if (!fs.existsSync(dist)) return;
	const hits = [];
	const walk = (d) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = new URL(e.name + (e.isDirectory() ? '/' : ''), d);
			if (e.isDirectory()) walk(p);
			else if (/\.(html|js|json|xml|txt)$/.test(e.name) && /Nova Poshta|npshopping|Buyandship/i.test(fs.readFileSync(p, 'utf8'))) hits.push(p.pathname);
		}
	};
	walk(dist);
	assert.deepEqual(hits, [], 'static output must carry 0 "Nova Poshta"');
});

// SHIPS ON PUBLICATION (pmshipping 2026-11-25 option 2; Kevin 10-29 L1126 direct sale stands): a direct-sale language not yet
// on sale (isbn-list onSale:false) is still SOLD, and its Stripe line says it ships on publication; an on-sale one is unchanged.
test('direct-sale language not yet on sale: sold (200, session) with "(ships on publication)" on its Stripe line; on-sale unchanged', async () => {
	const fhb = { origin: 'https://fathersheartbible.com' };
	const line = (f) => [...f.entries()].find(([k]) => /^line_items\[0\]\[price_data\]\[product_data\]\[name\]$/.test(k))?.[1] ?? '';
	const hil = await post({ counts: { 'lang-hil-hb': 4 }, country: 'US', returnPath: '/print/order/' }, fhb);
	assert.equal(hil.status, 200);
	assert.equal(hil.json.url, 'https://stripe.test/s', 'still sells: Kevin 10-29 direct sale');
	const am = await post({ counts: { 'lang-am-hb': 1 }, country: 'US', returnPath: '/print/order/' }, fhb);
	assert.equal(am.status, 200);
	assert.doesNotMatch(line(am.form), /ships on publication/);
	const isbn = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/isbn-list.json', import.meta.url), 'utf8'));
	// hil was the not-yet-on-sale example until Ingram listed it (Title Available, on sale 2026-12-10); the line follows
	// hil's REAL state in isbn-list, so this still proves the label both ways as the catalogue moves.
	const hilOnSale = isbn.languages.find((l) => l.code === 'hil')?.onSale;
	if (hilOnSale === false) assert.match(line(hil.form), /Hiligaynon.*Hardback \(ships on publication\)$/);
	else assert.doesNotMatch(line(hil.form), /ships on publication/);
	const { shipsOnPublication } = await import('../src/store-engine/lib/storeEngine.ts');
	for (const l of isbn.languages)
		for (const b of ['hb', 'pb'])
			if (l.code === 'hil' || l.code === 'am')
				assert.equal(shipsOnPublication(`lang-${l.code}-${b}`), l.onSale === false, `${l.code}-${b}`);
	// "Never both": every edition still titled "(pre-order)" (no ISBN yet) keeps only that label. Checked as a RULE over
	// the live catalogue, not one hard-coded language: yaf was the example until its ISBNs landed on 11-26 and it became
	// an ordinary direct-sale line (which then correctly reads "(ships on publication)").
	// EDITIONS is not exported, so read the "(pre-order)" SKUs from the engine source itself (no hard-coded language).
	const src = fs.readFileSync(new URL('../src/store-engine/lib/storeEngine.ts', import.meta.url), 'utf8');
	const preorders = [...src.matchAll(/'(lang-[a-z]+-(?:hb|pb))':\s*\{\s*title:\s*'[^']*\(pre-order\)'/g)].map((m) => m[1]);
	for (const sku of preorders)
		assert.equal(shipsOnPublication(sku), false, `${sku}: a pre-order keeps its own (pre-order) label, never both`);
	// and every not-yet-on-sale direct-sale edition (an ISBN, onSale:false) does carry it — the rule yaf now follows
	for (const l of isbn.languages)
		if (l.onSale === false && !preorders.includes(`lang-${l.code}-hb`) && src.includes(`'lang-${l.code}-hb'`))
			assert.equal(shipsOnPublication(`lang-${l.code}-hb`), true, `${l.code}-hb: direct-sale not on sale must say ships on publication`);
});

// ONE TWI CODE (pmbuilder 2026-11-26): Twi sells as lang-tw-hb/pb; the old code's SKUs lang-ak-hb/pb (first sold
// under ak — existing links, carts, Stripe metadata) are ACCEPTED as the SAME product: same EDITIONS entry, same
// ISBN, same price, one line. Engine function only (checkoutForm renders the form; no Stripe call, no session).
test('old-code alias lang-ak-* = lang-tw-*: same ISBN, same price, one product, never a second SKU', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const isbn = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/isbn-list.json', import.meta.url), 'utf8'));
	const tw = isbn.languages.find((l) => l.code === 'tw');
	assert.ok(tw, 'isbn-list carries Twi under tw');
	assert.deepEqual(tw.aliases, ['ak'], 'Twi keeps ak as its alias (ISBNS.json code_aliases)');
	assert.ok(!isbn.languages.some((l) => l.code === 'ak'), 'no isbn-list row is coded ak (one code)');
	for (const b of ['hb', 'pb']) {
		assert.equal(E.SKU_ALIASES[`lang-ak-${b}`], `lang-tw-${b}`, `lang-ak-${b} aliases lang-tw-${b}`);
		assert.equal(E.canonicalSku(`lang-ak-${b}`), `lang-tw-${b}`);
		assert.equal(E.familyOfSku(`lang-tw-${b}`), 'bible', `lang-tw-${b} is sold`);
		assert.deepEqual(E.bibleSkuIsbn(`lang-ak-${b}`), E.bibleSkuIsbn(`lang-tw-${b}`));
		assert.equal(E.bibleSkuIsbn(`lang-tw-${b}`).isbn, tw[b]);
		assert.equal(E.familyOfSku(`lang-ak-${b}`), 'bible');
		assert.equal(E.shipsOnPublication(`lang-ak-${b}`), E.shipsOnPublication(`lang-tw-${b}`));
	}
	const deps = { enabled: true, isFirstOrder: async () => false, firstOrderPromo: async () => null };
	const render = async (counts) => {
		const r = await E.checkoutForm({ counts, country: 'US', returnPath: '/print/order/' }, 'https://fathersheartbible.com/api/dvc-checkout', deps);
		assert.ok(r.form, `form rendered for ${JSON.stringify(counts)}: ${JSON.stringify(r.body ?? '')}`);
		return r.form;
	};
	for (const b of ['hb', 'pb']) {
		const viaTw = await render({ [`lang-tw-${b}`]: 1 });
		const viaAk = await render({ [`lang-ak-${b}`]: 1 });
		assert.deepEqual(viaAk, viaTw, `lang-ak-${b} renders the identical checkout form as lang-tw-${b}`);
		const meta = Object.entries(viaAk).filter(([k]) => /^metadata\[bible_\d+\]$/.test(k)).map(([, v]) => v).join(';');
		assert.match(meta, new RegExp(`isbn=${tw[b]}`), 'the Stripe sale record carries the Twi ISBN');
		assert.equal(Number(viaAk['line_items[0][price_data][unit_amount]']), b === 'hb' ? 9999 : 7999, 'the language price');
		assert.match(viaAk['line_items[0][price_data][product_data][name]'], /\(Twi\)/);
	}
	// both spellings in one cart = ONE line of 2, never two products
	const both = await render({ 'lang-ak-hb': 1, 'lang-tw-hb': 1 });
	assert.equal(both['line_items[0][quantity]'], 2);
	assert.equal(both['line_items[1][price_data][unit_amount]'], undefined);
	// a bad alias count is refused like any other
	const bad = await E.checkoutForm({ counts: { 'lang-ak-hb': -1 }, country: 'US' }, 'https://fathersheartbible.com/x', deps);
	assert.equal(bad.status, 400);
});

// STRIPE TAX CODES (Kevin 2026-12-02 "1 impliment 1-5 above"; projects/shipper-desk/research/sales-tax-nexus-stripe-20261202.md
// Part 3 #1 #2 #4). Ids + names verified against GET /v1/tax_codes 2026-12-02. Every path that builds a Stripe line says what it sells.
test('TAX CODES: Bibles, books, eBooks, handling and shipping each carry their own Stripe tax code', async () => {
	const eng = await import('../src/store-engine/lib/storeEngine.ts');
	assert.equal(eng.BIBLE_TAX_CODE, 'txcd_35010410', 'Bibles');
	assert.equal(eng.BOOK_TAX_CODE, 'txcd_35010000', 'Books');
	assert.equal(eng.EBOOK_TAX_CODE, 'txcd_10302000', 'Digital Books - downloaded - permanent rights');
	assert.equal(eng.HANDLING_TAX_CODE, 'txcd_92010004', 'Handling Charge');
	// a mixed US cart through the real endpoint (Stripe mocked; Bibles sell from the FHB window): the Bible line is Bibles, the book line is Books
	const us = await post({ counts: { 'moms-hb': 1, 'who-am-i-pb': 1 }, email: 'tax@y.co', country: 'US' }, { origin: 'https://fathersheartbible.com' });
	assert.equal(us.status, 200, JSON.stringify(us.json));
	const lines = [0, 1].map((i) => [us.form.get(`line_items[${i}][price_data][product_data][name]`), us.form.get(`line_items[${i}][price_data][product_data][tax_code]`)]);
	assert.deepEqual(lines.map(([, c]) => c).sort(), ['txcd_35010000', 'txcd_35010410']);
	for (const [name, code] of lines) assert.equal(code, /Bible/.test(name) ? 'txcd_35010410' : 'txcd_35010000', name);
	// abroad (DE book, the golden book-abroad cart): the per-copy handling line is Handling; shipping options stay Shipping
	const gb = await post({ counts: { 'beloved-identity-pb': 1 }, email: 'tax@y.co', country: 'DE' });
	const codes = [...gb.form.entries()].filter(([k]) => k.endsWith('[tax_code]'));
	assert.ok(codes.some(([k, v]) => k.startsWith('line_items') && v === 'txcd_92010004'), 'handling line = Handling Charge');
	assert.ok(!codes.some(([k, v]) => k.startsWith('line_items') && v === 'txcd_92010001'), 'no line item coded as Shipping');
	const ship = codes.filter(([k]) => k.startsWith('shipping_options'));
	assert.ok(ship.length > 0 && ship.every(([, v]) => v === 'txcd_92010001'), 'shipping options = Shipping');
	assert.ok(!codes.some(([, v]) => v === 'txcd_99999999' || v === 'txcd_10202001'), 'no General Tangible Goods / Downloadable Software');
	// the FHB Bible eBook and the RIAB print lines
	const { bibleEbookForm } = await import('../src/lib/bibleEbook.ts');
	assert.equal(bibleEbookForm('https://fathersheartbible.com')['line_items[0][price_data][product_data][tax_code]'], 'txcd_10302000');
	const riab = await post({ counts: { 'raised-in-a-barn-hb': 1 }, email: 'tax@y.co', country: 'US' });
	const riabCodes = [...riab.form.entries()].filter(([k]) => /^line_items\[\d+\]\[price_data\]\[product_data\]\[tax_code\]$/.test(k)).map(([, v]) => v);
	assert.ok(riabCodes.length > 0 && riabCodes.every((v) => v === 'txcd_35010000' || v === 'txcd_00000000'), `RIAB print = Books (${riabCodes})`);
});

// RIAB RESELLER (riabOrder.ts (e), Kevin 2026-12-04 L3918-L3921): 40% at 10+ copies, reseller mode only, tax-exempt
// customer, optional certificate to the private bucket, missing certificate flagged (never refused). Stripe mocked.
async function resellerPost(payload, { bucket } = {}) {
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), body: String(init?.body ?? '') });
		if (String(url).endsWith('/v1/customers')) return new Response(JSON.stringify({ id: 'cus_test1' }));
		if (init?.method === 'POST') return new Response(JSON.stringify({ url: 'https://stripe.test/s' }));
		return new Response(JSON.stringify({ data: [] }));
	};
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const res = await onRequestPost({
		request: new Request(A, { method: 'POST', body: JSON.stringify(payload) }),
		env: { STRIPE_STORE_SECRET_KEY: 'sk_test_x', ...(bucket ? { STORE_EBOOK: bucket } : {}) },
	});
	const sess = calls.find((c) => c.url.endsWith('/sessions'));
	const cust = calls.find((c) => c.url.endsWith('/v1/customers'));
	return { status: res.status, json: await res.json(), form: new URLSearchParams(sess?.body ?? ''), cust: cust && new URLSearchParams(cust.body), calls };
}
const RS = { business: "Taylor's Wine Shop", state: 'NC', resale_number: '600123456' };

test('RIAB reseller: under 10 copies is refused before any Stripe call', async () => {
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 5, 'raised-in-a-barn-pb': 4 }, country: 'US', reseller: RS });
	assert.equal(r.status, 400);
	assert.equal(r.json.error, 'reseller_minimum');
	assert.match(r.json.message, /10 copies/);
	assert.equal(r.calls.length, 0);
});

test('RIAB reseller: 40% off ($17.99 / $11.99), tax-exempt customer, missing certificate flagged, no coupon', async () => {
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 6, 'raised-in-a-barn-pb': 4 }, country: 'US', reseller: RS });
	assert.equal(r.status, 200, JSON.stringify(r.json));
	const units = {};
	for (let i = 0; r.form.get(`line_items[${i}][quantity]`); i++)
		units[r.form.get(`line_items[${i}][price_data][product_data][name]`)] = Number(r.form.get(`line_items[${i}][price_data][unit_amount]`));
	assert.equal(units['Raised in a Barn — Hardback with dustjacket'], 1799);
	assert.equal(units['Raised in a Barn — Paperback'], 1199);
	assert.equal(r.cust.get('tax_exempt'), 'exempt');
	assert.equal(r.cust.get('name'), "Taylor's Wine Shop");
	assert.equal(r.form.get('customer'), 'cus_test1');
	assert.equal(r.form.get('customer_email'), null);
	assert.equal(r.form.get('automatic_tax[enabled]'), 'true');
	assert.equal(r.form.get('metadata[offer]'), 'riab_reseller');
	assert.equal(r.form.get('metadata[pct_off]'), '40');
	assert.equal(r.form.get('metadata[reseller_cert]'), 'missing');
	assert.equal(r.form.get('metadata[reseller_number]'), '600123456');
	assert.equal(r.form.get('discounts[0][promotion_code]'), null);
	assert.match(r.form.get('custom_text[submit][message]'), /E-595E/);
});

test('RIAB reseller: certificate upload goes to the private bucket and is marked on file', async () => {
	const puts = [];
	const bucket = { put: async (k, v, o) => (puts.push({ k, size: v.length, o }), {}) };
	const data = Buffer.from('%PDF-1.4 test').toString('base64');
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-pb': 10 }, country: 'US', reseller: { ...RS, certificate: { type: 'application/pdf', data } } }, { bucket });
	assert.equal(r.status, 200, JSON.stringify(r.json));
	assert.equal(puts.length, 1);
	assert.match(puts[0].k, /^resale-certificates\/riab\/\d{4}-\d{2}-\d{2}\/NC-600123456-[0-9a-f-]+\.pdf$/);
	assert.equal(r.form.get('metadata[reseller_cert]'), 'on_file');
	assert.equal(r.form.get('metadata[reseller_cert_key]'), puts[0].k);
});

test('RIAB public form never gets the reseller 40%: 10 copies without reseller = list price, no customer', async () => {
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 10 }, country: 'US' });
	assert.equal(r.status, 200);
	assert.equal(r.form.get('line_items[0][price_data][unit_amount]'), '2999');
	assert.equal(r.form.get('customer'), null);
	assert.equal(r.calls.filter((c) => c.url.endsWith('/v1/customers')).length, 0);
});

test('RIAB reseller: bad resale number / state refused', async () => {
	const a = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 10 }, country: 'US', reseller: { ...RS, resale_number: '' } });
	assert.equal(a.json.error, 'reseller_number');
	const b = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 10 }, country: 'US', reseller: { ...RS, state: 'ZZ' } });
	assert.equal(b.json.error, 'reseller_state');
});

// RIAB RESELLER SHIPPING (riabOrder.ts (f), Kevin 2026-12-04): the shop pays Ingram Commercial Ground + 10%, per copies
// band, as ONE paid Stripe shipping rate (tax code "Shipping"). The public form keeps free US shipping. Stripe mocked.
// 2026-12-04 fix: LINEAR INTERPOLATION between the quote points (band-top pricing charged 11 copies $62, 101 copies $391).
test('RIAB reseller shipping: exact at each quote point, linear in between (rounded up), never decreasing', async () => {
	const { RIAB_RESELLER_SHIP_POINTS: P, riabResellerShipping: ship } = await import('../src/lib/riabOrder.ts');
	const embed = await import('../src/lib/riabEmbed.ts');
	assert.equal(ship, embed.riabResellerShipping, 'ONE function: the form (riabEmbed.ts) and the server charge the same');
	assert.equal(P.length, 5);
	// each point = higher ZIP quote + 10%, rounded up to the next dollar (source table in riabEmbed.ts)
	const expected = { 10: 2900, 24: 6200, 48: 10400, 100: 19300, 250: 39100 };
	for (const [n, c] of Object.entries(expected)) assert.equal(ship(Number(n)), c, `${n} copies`);
	assert.ok(ship(11) > 2900 && ship(11) < 6200, `11 copies between $29 and $62 (got ${ship(11)})`);
	assert.equal(ship(11), 3200); // 28.864 + (61.545 - 28.864) / 14 = 31.198 -> $32
	assert.ok(ship(101) < 20000, `101 copies near the 100-copy cost (got ${ship(101)})`);
	assert.equal(ship(300), 46900); // 390.632 / 250 x 300 = 468.76 -> $469
	for (let n = 10; n <= 5000; n++) assert.equal(ship(n) % 100, 0, `whole dollars (n=${n})`);
	let prev = 0;
	for (let n = 10; n <= 600; n++) {
		const c = ship(n);
		assert.ok(c >= prev, `shipping never drops as copies rise (n=${n})`);
		prev = c;
	}
});

test('RIAB reseller checkout: one paid Ground shipping rate, Shipping tax code, no free/faster option, metadata', async () => {
	const { riabResellerShipping } = await import('../src/lib/riabOrder.ts');
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 14, 'raised-in-a-barn-pb': 10 }, country: 'US', reseller: RS });
	assert.equal(r.status, 200, JSON.stringify(r.json));
	const p = 'shipping_options[0][shipping_rate_data]';
	assert.equal(r.form.get(`${p}[fixed_amount][amount]`), String(riabResellerShipping(24)));
	assert.ok(Number(r.form.get(`${p}[fixed_amount][amount]`)) > 0);
	assert.equal(r.form.get(`${p}[display_name]`), 'Ground shipping');
	assert.equal(r.form.get(`${p}[tax_code]`), 'txcd_92010001');
	assert.equal(r.form.get(`${p}[fixed_amount][currency]`), 'usd');
	assert.equal([...r.form.keys()].filter((k) => k.startsWith('shipping_options[1]')).length, 0, 'no second option');
	assert.equal(r.form.get('metadata[reseller_shipping_cents]'), String(riabResellerShipping(24)));
	assert.doesNotMatch(r.form.get('line_items[0][price_data][product_data][description]'), /free shipping/);
});

test('RIAB public checkout shipping unchanged: free US shipping, no reseller shipping metadata', async () => {
	const r = await resellerPost({ brand: 'riab', counts: { 'raised-in-a-barn-hb': 24 }, country: 'US' });
	assert.equal(r.status, 200);
	assert.equal(r.form.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '0');
	assert.equal(r.form.get('shipping_options[0][shipping_rate_data][display_name]'), 'Free shipping');
	assert.equal(r.form.get('metadata[reseller_shipping_cents]'), null);
	assert.match(r.form.get('line_items[0][price_data][product_data][description]'), /free shipping/);
});

test('RIAB order form: reseller mode shows "Shipping: $X (Ground)" from the shared function; the fee lookup is null-safe', () => {
	const src = fs.readFileSync(new URL('../src/components/RiabOrderForm.astro', import.meta.url), 'utf8');
	assert.match(src, /data-ship>/);
	assert.match(src, /import \{[^}]*riabResellerShipping[^}]*\} from '\.\.\/lib\/riabEmbed\.ts'/);
	assert.match(src, /rs && copies > 0 \? riabResellerShipping\(copies\)/);
	assert.doesNotMatch(src, /shipFor|RIAB_RESELLER_SHIP_BANDS/, 'no second copy of the shipping arithmetic');
	assert.doesNotMatch(src, /\(form\.querySelector\('\[data-fee\]'\) as HTMLElement\)/, 'b63d03a bug: reseller has no [data-fee]');
});

// ── M10 LINE 8 (2026-12-24): SMP book-page stock from Ingram, PORTED from TBL (community/src/lib/ingram-availability.ts +
// scripts/gen-ingram-availability.mjs, same rule and cases as community's ingram-availability.test.ts). ──
test('M10 stock: gen-ingram-availability = the desk.py rule (expired/cancelled/Processing out; Revision Incomplete sells)', async () => {
	const { availabilityFrom } = await import('./gen-ingram-availability.mjs');
	const titles = { titles: [
		{ id: 'A1', isbn: '979-8-89307-121-4' }, { id: 'B1', isbn: '9798893070132' }, { id: 'B2', isbn: '9798893070132' },
		{ id: 'C1', isbn: '9781958304358' }, { id: 'D1', isbn: '9798893075946' }, { id: 'E1', isbn: '9798893073645' },
		{ id: 'F1', isbn: '9798893072914' }, { id: 'G1', isbn: '9781111111111' } ] };
	const state = { A1: { status: 'Title has expired' }, B1: { status: 'Title has expired' }, B2: { status: 'Title Available' },
		C1: { status: 'Revision Incomplete' }, D1: { status: 'Processing' }, E1: { status: 'Title has been cancelled' },
		F1: { status: 'Title has been cancelled' } };
	const r = availabilityFrom(titles, state, { '9798893073645': { status: 'Title Available' } });
	assert.deepEqual(r.outOfStock, { '9798893071214': 'Title has expired', '9798893072914': 'Title has been cancelled', '9798893075946': 'Processing' });
	assert.deepEqual(availabilityFrom(null, null, null).outOfStock, {});
});
test('M10 stock: page availability PreOrder > OutOfStock > InStock; an unreadable file (ok:false) marks nothing out', async () => {
	const A = await import('../src/lib/ingram-availability.ts');
	const t = A.outOfStockTable({ ok: true, outOfStock: { '9798893072914': 'Title has been cancelled' } });
	assert.equal(A.printAvailability(null, '979-8-89307-291-4', t), 'https://schema.org/OutOfStock');
	assert.equal(A.printAvailability('2027-02-01', '979-8-89307-291-4', t), 'https://schema.org/PreOrder');
	assert.equal(A.printAvailability(null, '9781958304358', t), 'https://schema.org/InStock');
	assert.deepEqual(A.outOfStockTable({ ok: false, outOfStock: { '9798893072914': 'x' } }), {});
	assert.deepEqual(A.outOfStockTable(undefined), {});
});
test('M10 stock: the book page no longer hard-codes InStock for print offers (it asks printAvailability)', async () => {
	const fs = await import('node:fs');
	const src = fs.readFileSync(new URL('../src/pages/books/[slug]/index.astro', import.meta.url), 'utf8');
	const offer = src.slice(src.indexOf('const offerFor'), src.indexOf('const offerFor') + 600);
	assert.match(offer, /printAvailability\(preorderShipAfter\(f\.sku\), f\.isbn, INGRAM_OUT\)/);
	assert.doesNotMatch(offer, /:\s*'https:\/\/schema\.org\/InStock'/);
});
// ---- Translation Edition pay step (Kevin 2026-12-20 00:15Z SIGN then PAY) -------------------------------------------
const TP_SECRET = 'translation-pay-test-secret-0123456789abcdef';
async function payToken(claim, secret = TP_SECRET) {
	const { createHmac } = await import('node:crypto');
	const body = Buffer.from(JSON.stringify(claim)).toString('base64url');
	return `tp1.${body}.${createHmac('sha256', secret).update(`tp1|${body}`).digest('base64url')}`;
}
const TP_CLAIM = { e: '11111111-2222-3333-4444-555555555555', a: 240000, t: 'Translation Edition (self-serve): Book in Spanish, US$2,400', x: Math.floor(Date.now() / 1000) + 3600 };
const TP_RET = 'https://sign.spiritmediapublishing.com/sign/es1.abc';
const tpReq = (host, fields) =>
	new Request(`https://${host}/store-checkout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

test('translation pay token: valid verifies; forged, expired, tiny amount refused', async () => {
	const { verifyPayToken } = await import('../functions/store-checkout.ts');
	assert.deepEqual(await verifyPayToken(TP_SECRET, await payToken(TP_CLAIM)), TP_CLAIM);
	assert.equal(await verifyPayToken(TP_SECRET, await payToken(TP_CLAIM, 'another-secret-0123456789abcdef-another')), null);
	assert.equal(await verifyPayToken(TP_SECRET, await payToken({ ...TP_CLAIM, x: 1 })), null);
	assert.equal(await verifyPayToken(TP_SECRET, await payToken({ ...TP_CLAIM, a: 50 })), null);
	assert.equal(await verifyPayToken(TP_SECRET, ''), null);
});
test('translation checkout form: exact amount, tagged, returns to the signing page; service family passes the tag gate', async () => {
	const { translationCheckoutForm } = await import('../functions/store-checkout.ts');
	const f = translationCheckoutForm(TP_CLAIM, TP_RET);
	assert.equal(f['line_items[0][price_data][unit_amount]'], 240000);
	assert.equal(f['metadata[kind]'], 'translation_edition');
	assert.equal(f['metadata[envelope]'], TP_CLAIM.e);
	assert.equal(f.success_url, `${TP_RET}?pay=done`);
	assert.equal(f.cancel_url, `${TP_RET}?pay=cancelled`);
	const { storeTagErrors } = await import('../src/store-engine/lib/storeEngine.ts');
	assert.deepEqual(storeTagErrors(f).filter((e) => !e.startsWith('family ')), []);
});
test('translation checkout: no token (unsigned) = 403, bad return = 400, preview with a live key = DRY RUN (no network)', async () => {
	const { translationCheckout } = await import('../functions/store-checkout.ts');
	const real = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = async () => {
		calls++;
		throw new Error('no network in tests');
	};
	try {
		const env = { TRANSLATION_PAY_SECRET: TP_SECRET, STRIPE_STORE_SECRET_KEY: 'sk_live_not_used' };
		const host = 'dev.spirit-media-publishing.pages.dev';
		assert.equal((await translationCheckout(tpReq(host, { kind: 'translation_edition', return_url: TP_RET }), env)).status, 403);
		assert.equal((await translationCheckout(tpReq(host, { kind: 'translation_edition', pay_token: await payToken(TP_CLAIM), return_url: 'https://evil.example/sign/x' }), env)).status, 400);
		const dry = await translationCheckout(tpReq(host, { kind: 'translation_edition', pay_token: await payToken(TP_CLAIM), return_url: TP_RET }), env);
		assert.equal(dry.status, 200);
		const j = await dry.json();
		assert.equal(j.dryRun, true);
		assert.equal(j.wouldCharge.amountCents, 240000);
		assert.equal(calls, 0);
	} finally {
		globalThis.fetch = real;
	}
});

// ---- Publishing service (M29, Kevin L5607; spec m29-tbl-ebook-audiobook-buy-SPEC-20261224.md 2a) -------------------
// Same sign-then-pay path as the Translation Edition, kind publishing_service + metadata[service]. Stripe is NEVER
// called: every case runs with fetch throwing (Kevin L5478: no Stripe test of any kind).
const PS_CLAIM = { ...TP_CLAIM, t: 'Publishing service: eBook (up to 25k words)', s: 'ebook' };
async function noNetwork(fn) {
	const real = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = async () => {
		calls++;
		throw new Error('no network in tests');
	};
	try {
		await fn();
	} finally {
		globalThis.fetch = real;
	}
	return calls;
}
/** Switch state for tests: only our own authors' eBook add-on is open, everything else goes to a person. */
const psAgreementsOff = () => ({
	ebook: { smp: true, new_author: false },
	audiobook: { smp: false, new_author: false },
	'ebook-audiobook': { smp: false, new_author: false },
	'audiobook-human': { smp: false, new_author: false },
	'ebook-audiobook-human': { smp: false, new_author: false },
});
/** Run fn with these agreement switches in the pricing file that the checkout and the intake read. */
async function withAgreements(agreements, fn) {
	const { default: file } = await import('../src/data/publishing-service-pricing.json');
	const was = structuredClone(file.agreements);
	Object.assign(file.agreements, structuredClone(agreements));
	try {
		return await fn();
	} finally {
		Object.assign(file.agreements, was);
	}
}

test('publishing service pricing: eBook doors carry Kevin L5633 prices, the computer voice L6000, the human narrator note 249; the other audiobook doors no number at all', async () => {
	const p = JSON.parse(fs.readFileSync(new URL('../src/data/publishing-service-pricing.json', import.meta.url), 'utf8'));
	assert.equal(p.approved, true);
	const doors = Object.entries(p.doors);
	const priced = (k) => k.startsWith('ebook') || ['audiobook-ai-voice', 'audiobook-human-voice'].includes(k);
	assert.ok(doors.some(([k]) => k.startsWith('audiobook-')));
	for (const [k, d] of doors) {
		assert.equal(d.approved, priced(k), k);
		if (!priced(k)) {
			assert.equal(d.over, null, k);
			for (const b of d.bands) assert.deepEqual(b, { max: b.max, price_cents: null }, `${k}: no number, not even a draft`);
		}
	}
	assert.deepEqual(p.doors.ebook.bands, [{ max: 25000, price_cents: 14900 }, { max: 50000, price_cents: 19900 }, { max: 100000, price_cents: 24900 }]);
	assert.deepEqual(p.doors.ebook.over, { per: 25000, price_cents: 5000 });
	assert.equal(p.doors['ebook-picture'].bands[0].price_cents, 19900);
	assert.deepEqual(p.doors['audiobook-ai-voice'].rate, { per: 1000, price_cents: 1500, up_to: 50000, after_cents: 500, min_cents: 19900 });
	assert.deepEqual(p.doors['audiobook-human-voice'].rate, { per: 1000, price_cents: 3000, up_to: 50000, after_cents: 3000, min_cents: 75000 });
	assert.deepEqual(p.doors['ebook-audiobook-human'].sum, ['ebook', 'audiobook-human-voice']);
	assert.deepEqual(p.doors['ebook-picture-audiobook-human'].sum, ['ebook-picture', 'audiobook-human-voice']);
	assert.deepEqual(p.doors['ebook-audiobook'].sum, ['ebook', 'audiobook-ai-voice']);
	assert.deepEqual(p.doors['ebook-picture-audiobook'].sum, ['ebook-picture', 'audiobook-ai-voice']);
	// 2027 release: these three agreements are open to every author; the human narrator's four switches move together
	for (const a of ['ebook', 'audiobook', 'ebook-audiobook']) assert.deepEqual(p.agreements[a], { smp: true, new_author: true }, a);
	const human = ['audiobook-human', 'ebook-audiobook-human'].flatMap((a) => [p.agreements[a].smp, p.agreements[a].new_author]);
	assert.ok(human.every((x) => x === true) || human.every((x) => x === false), 'human narrator: all four on, or all four off');
	const { publishingServiceApproved, PUBLISHING_SERVICES } = await import('../functions/store-checkout.ts');
	assert.deepEqual(PUBLISHING_SERVICES, Object.keys(p.doors));
	for (const k of PUBLISHING_SERVICES) assert.equal(publishingServiceApproved(k), priced(k), k);
	// the gate opens only when Kevin flips BOTH the file and the tier
	const open = { approved: true, doors: { ebook: { approved: true }, 'audiobook-ai-voice': { approved: false } } };
	assert.equal(publishingServiceApproved('ebook', open), true);
	assert.equal(publishingServiceApproved('audiobook-ai-voice', open), false);
	assert.equal(publishingServiceApproved('ebook', { ...open, approved: false }), false);
	assert.equal(publishingServiceApproved('toString', open), false, 'no prototype keys');
});
test('publishing service form: kind + family publishing_service, metadata[service], exact amount, passes the tag gate', async () => {
	const { serviceCheckoutForm, SERVICE_FAMILIES } = await import('../functions/store-checkout.ts');
	const f = serviceCheckoutForm('publishing_service', PS_CLAIM, TP_RET);
	assert.equal(f['metadata[kind]'], 'publishing_service');
	assert.equal(f['metadata[family]'], 'publishing_service');
	assert.equal(f['metadata[service]'], 'ebook');
	assert.equal(f['payment_intent_data[metadata][kind]'], 'publishing_service');
	assert.equal(f['payment_intent_data[metadata][service]'], 'ebook');
	assert.equal(f['line_items[0][price_data][unit_amount]'], PS_CLAIM.a);
	assert.equal(f.success_url, `${TP_RET}?pay=done`);
	assert.ok(SERVICE_FAMILIES.includes('publishing_service'));
	const { storeTagErrors } = await import('../src/store-engine/lib/storeEngine.ts');
	assert.deepEqual(storeTagErrors(f).filter((e) => !e.startsWith('family ')), []);
	// the translation form is unchanged: no service keys
	const { translationCheckoutForm } = await import('../functions/store-checkout.ts');
	assert.equal(translationCheckoutForm(TP_CLAIM, TP_RET)['metadata[service]'], undefined);
});
test('publishing service checkout (POST kind=publishing_service): preview = DRY RUN JSON; no Stripe call', async () => {
	const { onRequestPost } = await import('../functions/store-checkout.ts');
	const env = { TRANSLATION_PAY_SECRET: TP_SECRET, STRIPE_STORE_SECRET_KEY: 'sk_live_not_used' };
	const calls = await noNetwork(async () => {
		for (const host of ['dev.spirit-media-publishing.pages.dev', 'm29.spirit-media-publishing.pages.dev']) {
			const res = await onRequestPost({ request: tpReq(host, { kind: 'publishing_service', pay_token: await payToken(PS_CLAIM), return_url: TP_RET }), env });
			assert.equal(res.status, 200, host);
			const j = await res.json();
			assert.equal(j.dryRun, true);
			assert.deepEqual(j.wouldCharge, { kind: 'publishing_service', amountCents: PS_CLAIM.a, envelope: PS_CLAIM.e, service: 'ebook' });
			assert.equal(j.form['metadata[service]'], 'ebook');
		}
		// no key at all = DRY RUN too
		const nk = await onRequestPost({ request: tpReq('dev.spirit-media-publishing.pages.dev', { kind: 'publishing_service', pay_token: await payToken({ ...PS_CLAIM, a: 60000, t: 'Audiobook Edition Agreement: Book, 40,000 words, US$600', s: 'audiobook-ai-voice' }), return_url: TP_RET }), env: { TRANSLATION_PAY_SECRET: TP_SECRET } });
		assert.equal((await nk.json()).wouldCharge.service, 'audiobook-ai-voice');
	});
	assert.equal(calls, 0);
});
test('publishing service checkout refusals: unsigned, wrong/unknown service, translation token, bad return; production refused until approved', async () => {
	const { signedServiceCheckout, translationCheckout } = await import('../functions/store-checkout.ts');
	const env = { TRANSLATION_PAY_SECRET: TP_SECRET, STRIPE_STORE_SECRET_KEY: 'sk_live_not_used' };
	const dev = 'dev.spirit-media-publishing.pages.dev';
	const ps = (host, fields) => signedServiceCheckout(tpReq(host, { kind: 'publishing_service', return_url: TP_RET, ...fields }), env, 'publishing_service');
	const calls = await noNetwork(async () => {
		assert.equal((await ps(dev, {})).status, 403, 'no token (unsigned)');
		assert.equal((await ps(dev, { pay_token: await payToken(TP_CLAIM) })).status, 403, 'a translation token (no service) is not a publishing token');
		assert.equal((await ps(dev, { pay_token: await payToken({ ...PS_CLAIM, s: 'ebook-deluxe' }) })).status, 403, 'unknown service');
		assert.equal((await ps(dev, { pay_token: await payToken({ ...PS_CLAIM, s: 7 }) })).status, 403, 'non-string service');
		assert.equal((await ps(dev, { pay_token: await payToken(PS_CLAIM), return_url: 'https://evil.example/sign/x' })).status, 400);
		assert.equal((await ps(dev, { pay_token: await payToken(PS_CLAIM, 'another-secret-0123456789abcdef-another') })).status, 403, 'forged');
		// a publishing token cannot be spent as a Translation Edition
		assert.equal((await translationCheckout(tpReq(dev, { kind: 'translation_edition', pay_token: await payToken(PS_CLAIM), return_url: TP_RET }), env)).status, 403);
		// PRODUCTION: while no audiobook agreement is live, even a valid signed token with a live key is refused, before Stripe
		for (const host of ['spiritmediapublishing.com', 'www.spiritmediapublishing.com']) {
			const r = await withAgreements(psAgreementsOff(), async () => ps(host, { pay_token: await payToken({ ...PS_CLAIM, s: 'audiobook-ai-voice' }) }));
			assert.equal(r.status, 403, host);
			assert.match(await r.text(), /not open for orders yet/);
		}
	});
	assert.equal(calls, 0, 'Stripe never called');
});

// ---- ORDER: Kevin L5559 for both signed checkouts (Translation Edition + publishing service) ----------------------------
// account -> purchase (price from the ENTERED word count) -> agreement e-sign -> payment -> upload (only after a PAID,
// webhook-confirmed session) -> next steps. A file that differs = NEW QUOTE notice, never a charge (deploy 2026-12-24
// 06:28Z). Kevin L5478: NO Stripe call of any kind. Every case runs with globalThis.fetch stubbed to THROW and asserts 0
// calls; the paid state is a stub session object handed to the gate, never a request. Extra fix (coordinator 12-24):
// the server requires esign_consent on the author-offer sign-up.
{
	const { createHmac } = await import('node:crypto');
	const SECRET = 'translation-pay-test-secret-0123456789abcdef';
	const ENV = { TRANSLATION_PAY_SECRET: SECRET, STRIPE_STORE_SECRET_KEY: 'sk_live_not_used' };
	const DEV = 'translate-wow.spirit-media-publishing.pages.dev';
	const PROD = 'spiritmediapublishing.com';
	const E = '11111111-2222-3333-4444-555555555555';
	const RET = 'https://sign.spiritmediapublishing.com/sign/es1.abc';
	const offline = async (fn) => {
		const real = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = async () => {
			calls++;
			throw new Error('no network in tests (Kevin L5478)');
		};
		try {
			await fn();
		} finally {
			globalThis.fetch = real;
		}
		return calls;
	};
	const tp = (claim) => {
		const body = Buffer.from(JSON.stringify(claim)).toString('base64url');
		return `tp1.${body}.${createHmac('sha256', SECRET).update(`tp1|${body}`).digest('base64url')}`;
	};
	const exp = () => Math.floor(Date.now() / 1000) + 3600;
	const TE = () => ({ e: E, a: 150000, t: 'Translation Edition (self-serve): Book in French, 45,000 words, US$1,500', x: exp() });
	const PS = () => ({ e: E, a: 19900, t: 'Publishing service (self-serve, ebook): Book, 40,000 words, US$199', x: exp(), s: 'ebook' });
	const mp = (host, fields, files = [], path = '/api/author-survey') => {
		const fd = new FormData();
		for (const [k, v] of Object.entries(fields)) for (const one of [].concat(v)) fd.append(k, one);
		for (const f of files) fd.append('files', f, f.name);
		return new Request(`https://${host}${path}`, { method: 'POST', body: fd });
	};
	const TI = (o = {}) => ({
		door: 'all', name: 'Ann Author', email: 'ann@example.com', book_title: 'Book', languages: 'French', words: '45000',
		smp_published: 'yes', rights: 'yes', review: 'auto', quote: JSON.stringify({ total: 0 }), ...o,
	});
	const AO = (o = {}) => ({
		name: 'Ann Author', email: 'ann@example.com', book_title: 'Book', book_status: 'self',
		r1: 'yes', r2: 'yes', r3: 'yes', r4: 'yes', esign_consent: 'yes', ...o,
	});
	const pdf = () => new File([new Uint8Array(2000)], 'book.pdf', { type: 'application/pdf' });
	const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'));
	const valOf = (fd) => (k) => String(fd.get(k) || '').trim();

	test('ORDER translation: the agreement fee = the price of the word count the author ENTERED (server re-price)', async () => {
		const { tiSelfServe, tiPrice } = await import('../functions/api/author-survey.js');
		const P = readJson('../src/data/translation-pricing.json');
		for (const [words, langs] of [[45000, 'French'], [90000, 'French, Spanish, Portuguese'], [800, 'Hindi']]) {
			const door = words < 1000 ? 'childrens' : 'all';
			const price = tiPrice(P, { door, words, langCount: langs.split(',').length, reletterPages: 0 });
			const f = TI({ door, words: String(words), languages: langs, quote: JSON.stringify({ total: price }) });
			const fd = await mp(DEV, f).formData();
			const ss = tiSelfServe(valOf(fd), fd);
			assert.ok(ss.payload, `${words}: self-serve`);
			assert.equal(ss.payload.total_usd, price, `${words}: fee = word-count price`);
			assert.equal(ss.payload.words, words, 'the quoted word count travels to the agreement');
			const bad = await mp(DEV, { ...f, quote: JSON.stringify({ total: price + 1 }) }).formData();
			assert.ok(tiSelfServe(valOf(bad), bad).person, 'a total that is not the word-count price goes to a person');
		}
	});

	test('ORDER publishing service: eBook fee = the approved word-count price; an unapproved price or a book from elsewhere = a person', async () => {
		const { psSelfServe, psPrice } = await import('../functions/api/author-survey.js');
		const P = readJson('../src/data/publishing-service-pricing.json');
		const fd = await mp(DEV, AO({ addons: 'Accessible eBook', words: '40000' })).formData();
		const dev = psSelfServe(valOf(fd), fd, { prod: false });
		assert.equal(dev.payload.kind, 'publishing_service');
		assert.equal(dev.payload.service, 'ebook');
		assert.equal(dev.payload.words, 40000);
		assert.equal(dev.payload.total_usd * 100, psPrice(P, 'ebook', 40000, { draft: true }));
		assert.equal(psPrice(P, 'ebook', 40000, { draft: true }), 19900, '25,001-50,000 words band ');
		assert.equal(psPrice(P, 'ebook', 120000, { draft: true }), 24900 + 5000, 'over the top band adds per 25,000');
		assert.match(psSelfServe(valOf(fd), fd, { prod: true, P: { ...P, agreements: psAgreementsOff() } }).person, /book from elsewhere/, 'the add-on agreement needs an earlier agreement with us');
		assert.equal(dev.payload.price_approved, false, 'a DRAFT price is never sent as approved');
		// production with a price but approved:false (file or door) = a person; the e-sign host refuses it too
		const priced = structuredClone(P);
		priced.agreements.ebook.new_author = true;
		priced.approved = false;
		priced.doors.ebook.approved = false;
		assert.equal(psSelfServe(valOf(fd), fd, { prod: true, P: priced }).person, 'price not approved');
		priced.approved = true;
		assert.equal(psSelfServe(valOf(fd), fd, { prod: true, P: priced }).person, 'price not approved', 'door still unapproved');
		priced.doors.ebook.approved = true;
		const ok = psSelfServe(valOf(fd), fd, { prod: true, P: priced });
		assert.equal(ok.payload.price_approved, true, 'approved file + door: approved price travels to the agreement');
		assert.equal(ok.payload.total_usd, 199);
		const ab = await mp(DEV, AO({ addons: 'Audiobook', words: '40000' })).formData();
		assert.ok(psSelfServe(valOf(ab), ab, { prod: false }).person, 'an audiobook without a named voice');
	});

	test('ORDER: the order step refuses files for BOTH kinds (upload comes after payment); no network', async () => {
		const { onRequestPost } = await import('../functions/api/author-survey.js');
		const calls = await offline(async () => {
			const t = await onRequestPost({ request: mp(DEV, TI(), [pdf()]), env: ENV });
			assert.equal(t.status, 400);
			assert.match((await t.json()).error, /after you sign and pay/);
			const a = await onRequestPost({ request: mp(DEV, AO(), [pdf()], '/api/author-survey?offer=author'), env: ENV });
			assert.equal(a.status, 400);
			assert.match((await a.json()).error, /after you sign/);
			const l = await onRequestPost({ request: mp(DEV, TI({ files_link: 'https://drive.example/x' })), env: ENV });
			assert.equal(l.status, 400, 'a link counts as an upload too');
		});
		assert.equal(calls, 0);
	});

	test('ORDER translation (dry run): no file, word-count price -> sign-then-pay hand-off; no word count = 400', async () => {
		const { onRequestPost, tiPrice } = await import('../functions/api/author-survey.js');
		const price = tiPrice(readJson('../src/data/translation-pricing.json'), { door: 'all', words: 45000, langCount: 1, reletterPages: 0 });
		const calls = await offline(async () => {
			const r = await onRequestPost({ request: mp(DEV, TI({ quote: JSON.stringify({ total: price }) })), env: ENV });
			assert.equal(r.status, 200);
			const j = await r.json();
			assert.equal(j.dryRun, true);
			assert.equal(j.selfServe.quote.total_usd, price);
			assert.equal(j.selfServe.quote.words, 45000);
			assert.equal((await onRequestPost({ request: mp(DEV, TI({ words: '' })), env: ENV })).status, 400);
		});
		assert.equal(calls, 0);
	});

	test('ORDER author offer: esign_consent missing = 400 (server-side); consent present passes; no network', async () => {
		const { onRequestPost, aoMissing } = await import('../functions/api/author-survey.js');
		const path = '/api/author-survey?offer=author';
		const calls = await offline(async () => {
			const { esign_consent: _c, ...noConsent } = AO();
			const miss = await onRequestPost({ request: mp(DEV, noConsent, [], path), env: ENV });
			assert.equal(miss.status, 400);
			assert.match((await miss.json()).error, /sign electronically/);
			assert.equal((await onRequestPost({ request: mp(DEV, AO({ esign_consent: 'no' }), [], path), env: ENV })).status, 400);
			assert.equal((await onRequestPost({ request: mp(PROD, noConsent, [], path), env: ENV })).status, 400, 'production too, before anything is sent');
			const ok = await onRequestPost({ request: mp(DEV, AO(), [], path), env: ENV });
			assert.equal(ok.status, 200);
			assert.equal((await ok.json()).dryRun, true);
		});
		assert.equal(calls, 0);
		assert.equal(aoMissing((k) => AO()[k] || '', []), '');
		assert.match(aoMissing((k) => AO({ esign_consent: '' })[k] || '', []), /sign electronically/);
	});

	const coReq = (host, fields) =>
		new Request(`https://${host}/store-checkout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
	for (const [kind, claim, page, words] of [
		['translation_edition', TE, '/translate-your-book/', '45000'],
		['publishing_service', PS, '/additional-formats/', '40000'],
	]) {
		test(`ORDER ${kind}: no e-sign = no payment; signed = Checkout returns to ${page} upload with a valid ticket; Stripe 0 calls`, async () => {
			const { onRequestPost } = await import('../functions/store-checkout.ts');
			const { verifyUploadTicket } = await import('../functions/_lib/signed-order.js');
			const calls = await offline(async () => {
				assert.equal((await onRequestPost({ request: coReq(DEV, { kind, return_url: RET }), env: ENV })).status, 403, 'the pay token exists only after signing');
				const r = await onRequestPost({ request: coReq(DEV, { kind, pay_token: tp(claim()), return_url: RET }), env: ENV });
				assert.equal(r.status, 200);
				const j = await r.json();
				assert.equal(j.dryRun, true);
				assert.equal(j.wouldCharge.amountCents, claim().a, 'charge = the fee in the signed agreement');
				const su = j.form.success_url;
				assert.ok(su.startsWith(`https://${DEV}${page}?paid=1&session={CHECKOUT_SESSION_ID}&ut=tu1.`), su);
				assert.equal(j.form.cancel_url, `${RET}?pay=cancelled`);
				const t = await verifyUploadTicket(SECRET, new URL(su.replace('{CHECKOUT_SESSION_ID}', 'x')).searchParams.get('ut'));
				assert.equal(t.e, E);
				assert.equal(t.k, kind);
				assert.equal(j.form['metadata[quoted_words]'], words);
			});
			assert.equal(calls, 0, 'Stripe never called');
		});
	}

	const session = (kind, o = {}) => ({
		id: 'cs_live_abcdefghijklmnop',
		payment_status: 'paid',
		amount_total: 150000,
		customer_details: { email: 'ann@example.com' },
		...o.top,
		metadata: { kind, envelope: E, notified_at: '2026-12-24T07:00:00Z', quoted_words: '45000', ...(o.metadata || {}) },
	});
	for (const kind of ['translation_edition', 'publishing_service']) {
		test(`ORDER ${kind}: upload gate opens ONLY for a paid, webhook-stamped session of the same envelope + kind`, async () => {
			const { uploadGate, mintUploadTicket } = await import('../functions/_lib/signed-order.js');
			const ticket = await mintUploadTicket(SECRET, { e: E, k: kind });
			const gate = (s, o = {}) => uploadGate({ secret: SECRET, ticket, sessionId: 'cs_live_abcdefghijklmnop', getSession: async () => s, ...o });
			const calls = await offline(async () => {
				assert.equal((await gate(session(kind, { top: { payment_status: 'unpaid' } }))).error, 'not_paid');
				assert.equal((await gate(null)).error, 'not_paid', 'no session found');
				assert.equal((await gate(session(kind, { metadata: { notified_at: '' } }))).error, 'payment_confirming', 'paid, webhook not yet confirmed');
				assert.equal((await gate(session(kind, { metadata: { envelope: '99999999-2222-3333-4444-555555555555' } }))).error, 'not_paid', "another author's paid session");
				const other = kind === 'translation_edition' ? 'publishing_service' : 'translation_edition';
				assert.equal((await gate(session(kind, { metadata: { kind: other } }))).error, 'not_paid', 'other kind');
				assert.equal((await gate(session(kind), { sessionId: '' })).error, 'not_paid', 'no session id');
				assert.equal((await gate(session(kind), { ticket: 'tu1.forged.forged' })).status, 403);
				const ok = await gate(session(kind));
				assert.equal(ok.ok, true);
				assert.equal(ok.kind, kind);
				assert.equal(ok.quotedWords, 45000);
			});
			assert.equal(calls, 0);
		});
	}

	test('ORDER upload endpoint on PRODUCTION: refused before paid (nothing sent); no Stripe key = refused; Stripe 0 calls', async () => {
		const { uploadIntake, onRequestPost } = await import('../functions/api/author-survey.js');
		const { mintUploadTicket } = await import('../functions/_lib/signed-order.js');
		const ut = await mintUploadTicket(SECRET, { e: E, k: 'translation_edition' });
		const sid = 'cs_live_abcdefghijklmnop';
		let sent = 0;
		const calls = await offline(async () => {
			const r = await uploadIntake(mp(PROD, { ut, session: sid }, [pdf()], '/api/author-survey?upload=files'), ENV, {
				getSession: async () => session('translation_edition', { top: { payment_status: 'unpaid' } }),
				sendTeam: async () => ++sent,
			});
			assert.equal(r.status, 402);
			assert.equal(sent, 0, 'no file reaches the team before payment');
			const r2 = await onRequestPost({ request: mp(PROD, { ut, session: sid }, [pdf()], '/api/author-survey?upload=files'), env: { TRANSLATION_PAY_SECRET: SECRET } });
			assert.equal(r2.status, 402);
			const st = await onRequestPost({
				request: new Request(`https://${PROD}/api/author-survey?upload=status`, { method: 'POST', body: JSON.stringify({ ut, session: sid }) }),
				env: { TRANSLATION_PAY_SECRET: SECRET },
			});
			assert.equal(st.status, 402, 'status refuses (4xx) before payment');
			assert.deepEqual(await st.json(), { ok: true, open: false, reason: 'not_paid' });
		});
		assert.equal(calls, 0);
	});

	for (const kind of ['translation_edition', 'publishing_service']) {
		test(`ORDER ${kind}: paid upload with a different word count = NEW QUOTE notice, charged:false, session only READ`, async () => {
			const { uploadIntake } = await import('../functions/api/author-survey.js');
			const { mintUploadTicket } = await import('../functions/_lib/signed-order.js');
			const ut = await mintUploadTicket(SECRET, { e: E, k: kind });
			const notices = [];
			const reads = [];
			const calls = await offline(async () => {
				const up = (words) =>
					uploadIntake(
						mp(PROD, { ut, session: 'cs_live_abcdefghijklmnop', book_title: 'Book', auto_check: JSON.stringify({ kind: 'pdf', words }) }, [pdf()], '/api/author-survey?upload=files'),
						ENV,
						{
							getSession: async (sid) => {
								reads.push(sid);
								return session(kind, { metadata: { service: kind === 'publishing_service' ? 'ebook' : '' } });
							},
							sendTeam: async (n) => notices.push(n),
						},
					);
				const big = await up(61000);
				assert.equal(big.status, 200);
				assert.deepEqual(await big.json(), { ok: true, requote: true, charged: false });
				assert.match(notices[0].subject, /NEW QUOTE NEEDED/);
				assert.match(notices[0].body, /61,000 words vs quoted 45,000 words \(more\): a different price band/);
				assert.match(notices[0].body, /Nothing more was charged automatically/);
				const same = await up(45300);
				assert.deepEqual(await same.json(), { ok: true, requote: false, charged: false });
				assert.match(notices[1].subject, /FILES RECEIVED/);
			});
			assert.equal(calls, 0, 'no Stripe call, no charge: the only paid-state access is the injected READ');
			assert.equal(reads.length, 2);
		});
	}

	test('ORDER requoteCheck (deploy 06:41Z): same price band = no re-quote; a different band (or uncountable) = the team re-quotes', async () => {
		const { requoteCheck, priceBand } = await import('../functions/_lib/signed-order.js');
		const TD = readJson('../src/data/translation-pricing.json').doors.all;
		const PD = readJson('../src/data/publishing-service-pricing.json').doors.ebook;
		// translation bands: <=1k, <=10k, <=25k, <=50k, then every 10,000 over 50k is its own price step
		assert.equal(requoteCheck(45000, 30000, TD).requote, false, '25,001-50,000: same band, even 33% fewer');
		assert.equal(requoteCheck(45000, 50000, TD).requote, false, 'band edge is inclusive');
		assert.equal(requoteCheck(45000, 50001, TD).requote, true, 'one word over the band = new quote');
		assert.equal(requoteCheck(45000, 24000, TD).requote, true, 'a lower band = new quote too');
		assert.equal(requoteCheck(55000, 59000, TD).requote, false, 'same over-50k step (+$300)');
		assert.equal(requoteCheck(55000, 61000, TD).requote, true, 'next over-50k step');
		assert.equal(priceBand(TD, 61000), 5);
		// publishing-service eBook: <=25k, <=50k, <=100k, then per 25,000
		assert.equal(requoteCheck(40000, 26000, PD).requote, false);
		assert.equal(requoteCheck(40000, 61000, PD).requote, true);
		assert.equal(requoteCheck(45000, 0, TD).requote, true, 'uncountable file');
		assert.equal(requoteCheck(null, 45000, TD).requote, true, 'no quoted count');
		assert.equal(requoteCheck(45000, 45000, null).requote, true, 'no pricing table = a person checks');
	});

	test('ORDER distribution-only (deploy 06:41Z): SIGNED agreement opens the upload with no payment; unsigned = refused; Stripe 0 calls', async () => {
		const { uploadGate, mintUploadTicket, signedUploadUrl, verifyUploadTicket } = await import('../functions/_lib/signed-order.js');
		const { uploadIntake, onRequestPost } = await import('../functions/api/author-survey.js');
		const now = Math.floor(Date.now() / 1000);
		const signed = await mintUploadTicket(SECRET, { e: E, k: 'distribution', sg: now - 60 });
		const unsigned = await mintUploadTicket(SECRET, { e: E, k: 'distribution' });
		assert.equal(signedUploadUrl('https://spiritmediapublishing.com', signed), `https://spiritmediapublishing.com/take-your-book-to-the-nations/?signed=1&ut=${signed}#checkout`);
		assert.equal((await verifyUploadTicket(SECRET, signed)).sg, now - 60);
		const notices = [];
		let reads = 0;
		const calls = await offline(async () => {
			const getSession = async () => {
				reads++;
				return null;
			};
			const ok = await uploadGate({ secret: SECRET, ticket: signed, getSession });
			assert.equal(ok.ok, true, 'signed, no payment needed');
			assert.equal(ok.kind, 'distribution');
			const no = await uploadGate({ secret: SECRET, ticket: unsigned, getSession });
			assert.deepEqual([no.ok, no.status, no.error], [false, 403, 'not_signed']);
			const future = await mintUploadTicket(SECRET, { e: E, k: 'distribution', sg: now + 86400 });
			assert.equal((await uploadGate({ secret: SECRET, ticket: future })).error, 'not_signed', 'a signed-at in the future is not signed');
			// a PAID kind can never skip payment by carrying sg
			const paidKind = await mintUploadTicket(SECRET, { e: E, k: 'translation_edition', sg: now - 60 });
			assert.equal((await uploadGate({ secret: SECRET, ticket: paidKind, getSession })).error, 'not_paid');
			// the production upload endpoint: signed = FILES RECEIVED (no quote, no charge); unsigned = 403, nothing sent
			const up = (ut) =>
				uploadIntake(mp(PROD, { ut, book_title: 'Book', auto_check: JSON.stringify({ kind: 'pdf', words: 90000 }) }, [pdf()], '/api/author-survey?upload=files'), ENV, {
					getSession,
					sendTeam: async (n) => notices.push(n),
				});
			const r = await up(signed);
			assert.deepEqual(await r.json(), { ok: true, requote: false, charged: false });
			assert.match(notices[0].subject, /^Distribution agreement FILES RECEIVED/);
			assert.match(notices[0].body, /signed \(no fee\)/);
			const r2 = await up(unsigned);
			assert.equal(r2.status, 403);
			assert.equal(notices.length, 1, 'nothing reaches the team before signing');
			// preview status: signed shows the panel (dry run), unsigned does not; nothing sent either way
			const st = async (ut) =>
				(await onRequestPost({ request: new Request(`https://${DEV}/api/author-survey?upload=status`, { method: 'POST', body: JSON.stringify({ ut }) }), env: ENV })).json();
			assert.equal((await st(signed)).open, true);
			assert.equal((await st(unsigned)).open, false);
		});
		assert.equal(calls, 0, 'no Stripe call');
		assert.equal(reads, 0, 'distribution never even reads a session');
	});

	test('ORDER preview (dry run) upload + status: no Stripe call, nothing sent, upload stays closed', async () => {
		const { onRequestPost } = await import('../functions/api/author-survey.js');
		const { mintUploadTicket } = await import('../functions/_lib/signed-order.js');
		const ut = await mintUploadTicket(SECRET, { e: E, k: 'publishing_service' });
		const calls = await offline(async () => {
			const st = await onRequestPost({
				request: new Request(`https://${DEV}/api/author-survey?upload=status`, { method: 'POST', body: JSON.stringify({ ut, session: 'cs_test_x' }) }),
				env: ENV,
			});
			const j = await st.json();
			assert.equal(j.dryRun, true);
			assert.equal(j.open, false);
			assert.equal(j.ticket, 'valid');
			const up = await onRequestPost({ request: mp(DEV, { ut, session: 'cs_test_x' }, [pdf()], '/api/author-survey?upload=files'), env: ENV });
			assert.equal((await up.json()).dryRun, true);
			// no ticket / forged ticket = refused (403) on the preview too
			const bad = await onRequestPost({
				request: new Request(`https://${DEV}/api/author-survey?upload=status`, { method: 'POST', body: JSON.stringify({ ut: 'tu1.forged.forged', session: '' }) }),
				env: ENV,
			});
			assert.equal(bad.status, 403);
			assert.equal((await bad.json()).open, false);
			const badUp = await onRequestPost({ request: mp(DEV, { ut: '' }, [pdf()], '/api/author-survey?upload=files'), env: ENV });
			assert.equal(badUp.status, 403);
		});
		assert.equal(calls, 0);
	});

	test('ORDER webhook team notice carries the quoted word count and says the upload is now open', async () => {
		const { signedServiceStartedNotice } = await import('../functions/store-webhook.ts');
		for (const kind of ['translation_edition', 'publishing_service']) {
			const n = signedServiceStartedNotice({ id: 'cs_live_x', payment_status: 'paid', amount_total: 150000, currency: 'usd', metadata: { kind, envelope: E, quoted_words: '45000', service: 'ebook' } });
			assert.match(n.body, /Quoted word count: 45000/);
			assert.match(n.body, /uploads them on the SMP page now/);
			assert.equal(signedServiceStartedNotice({ payment_status: 'unpaid', metadata: { kind } }), null, 'unpaid starts nothing');
		}
	});
}

// ---- SELF-SERVICE PAID ORDERS: one payment per agreement, book status, picture books, and the team notice when the
// e-sign app makes no agreement. EVERY network call is answered by a stub; any other address throws. Nothing leaves
// this process: "Stripe" below is an in-memory list.
{
	const { createHmac } = await import('node:crypto');
	const { onRequestPost: checkout } = await import('../functions/store-checkout.ts');
	const survey = await import('../functions/api/author-survey.js');
	const { mintUploadTicket, quotedWordsFromTitle, requoteCheck } = await import('../functions/_lib/signed-order.js');
	const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'));
	const PRICING = { ...readJson('../src/data/publishing-service-pricing.json'), agreements: psAgreementsOff() };
	const TI_PRICING = readJson('../src/data/translation-pricing.json');
	const SECRET = 'translation-pay-test-secret-0123456789abcdef';
	const E = '11111111-2222-3333-4444-555555555555';
	const OTHER = '99999999-2222-3333-4444-555555555555';
	const PROD = 'spiritmediapublishing.com';
	const answer = (o, status = 200) => new Response(JSON.stringify(o), { status });

	/** Run fn with fetch replaced by reply(url, init); an address it does not answer throws. */
	const stubbed = async (reply, fn) => {
		const real = globalThis.fetch;
		const calls = [];
		globalThis.fetch = async (url, init = {}) => {
			calls.push({ url: String(url), method: init.method || 'GET', init });
			const r = await reply(String(url), init);
			if (!r) throw new Error(`unexpected address in a test: ${url}`);
			return r;
		};
		try {
			return { out: await fn(), calls };
		} finally {
			globalThis.fetch = real;
		}
	};

	// one payment per agreement
	const SESSIONS = 'https://api.stripe.com/v1/checkout/sessions';
	const SEARCH = 'https://api.stripe.com/v1/payment_intents/search';
	/** The in-memory stand-in. o.list / o.search / o.create / o.expire = a status to fail with; o.onCreate = a side effect. */
	const standIn = (sessions = [], payments = [], o = {}) => {
		const made = [];
		const closed = [];
		const reply = (url, init) => {
			if (init.method === 'POST' && url === SESSIONS) {
				if (o.create) return answer({ error: 'x' }, o.create);
				const f = new URLSearchParams(init.body);
				const s = {
					id: `cs_live_new${made.length}`,
					status: 'open',
					payment_status: 'unpaid',
					created: 2000 + made.length,
					url: `https://pay.test/new${made.length}`,
					amount_total: Number(f.get('line_items[0][price_data][unit_amount]')),
					metadata: { envelope: f.get('metadata[envelope]') },
				};
				made.push(s);
				sessions.unshift(s);
				o.onCreate?.(sessions);
				return answer(s);
			}
			const x = /\/sessions\/([^/]+)\/expire$/.exec(url);
			if (init.method === 'POST' && x) {
				if (o.expire) return answer({ error: 'x' }, o.expire);
				closed.push(x[1]);
				sessions.find((s) => s.id === x[1]).status = 'expired';
				return answer({});
			}
			if (init.method === 'POST') return null;
			if (url.startsWith(`${SESSIONS}?`)) {
				if (o.list && (!o.listAfterCreate || made.length)) return answer({ error: 'x' }, o.list);
				const after = new URL(url).searchParams.get('starting_after');
				const from = after ? sessions.findIndex((s) => s.id === after) + 1 : 0;
				const size = o.pageSize || 100;
				return answer({ data: sessions.slice(from, from + size), has_more: sessions.length > from + size });
			}
			if (url.startsWith(`${SEARCH}?`)) {
				if (o.search) return answer({ error: 'x' }, o.search);
				const q = new URL(url).searchParams.get('query');
				return answer({ data: payments.filter((p) => q === `metadata['envelope']:'${p.envelope}'`) });
			}
			return null;
		};
		return { reply, made, closed };
	};
	const session = (id, o = {}) => ({
		id: `cs_live_${id}`,
		status: 'open',
		payment_status: 'unpaid',
		created: 1000,
		url: `https://pay.test/${id}`,
		amount_total: 19900,
		metadata: { envelope: E },
		...o,
	});
	const payToken = (o = {}) => {
		const claim = { e: E, a: 19900, t: 'eBook Edition Agreement: Book, 40,000 words, US$199', x: Math.floor(Date.now() / 1000) + 3600, s: 'ebook', ...o };
		const body = Buffer.from(JSON.stringify(claim)).toString('base64url');
		return `tp1.${body}.${createHmac('sha256', SECRET).update(`tp1|${body}`).digest('base64url')}`;
	};
	const press = (s, claim) =>
		stubbed(s.reply, () =>
			checkout({
				request: new Request(`https://${PROD}/store-checkout`, {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({ kind: 'publishing_service', pay_token: payToken(claim), return_url: 'https://sign.spiritmediapublishing.com/sign/es1.abc' }).toString(),
				}),
				env: { TRANSLATION_PAY_SECRET: SECRET, STRIPE_STORE_SECRET_KEY: 'sk_live_stub' },
			}),
		);
	const click = async (s, claim) => (await press(s, claim)).out;

	test('SELF-SERVE first click: one payment page; a repeat click or an old tab gets that same page', async () => {
		const s = standIn([session('someone', { metadata: { envelope: OTHER } })]);
		for (const n of [1, 2]) {
			const r = await click(s);
			assert.equal(r.status, 303, `click ${n}`);
			assert.equal(r.headers.get('location'), 'https://pay.test/new0', `click ${n}`);
		}
		assert.equal(s.made.length, 1, 'no second page was made');
		assert.deepEqual(s.closed, []);
	});

	test('SELF-SERVE already paid = 409, no page opens, and a page still open is closed', async () => {
		const cases = {
			'paid session': standIn([session('p', { status: 'complete', payment_status: 'paid' }), session('o')]),
			'old payment, found only by the search': standIn([session('o')], [{ envelope: E, status: 'succeeded' }]),
			'payment still processing': standIn([session('o')], [{ envelope: E, status: 'processing' }]),
		};
		for (const [name, s] of Object.entries(cases)) {
			const r = await click(s);
			assert.equal(r.status, 409, name);
			assert.match(await r.text(), /already paid/, name);
			assert.equal(s.made.length, 0, name);
			assert.deepEqual(s.closed, ['cs_live_o'], name);
		}
	});

	test('SELF-SERVE not paid: a failed payment, or another agreement being paid, does not block this one', async () => {
		const s = standIn(
			[session('x', { status: 'complete', payment_status: 'paid', metadata: { envelope: OTHER } })],
			[{ envelope: E, status: 'requires_payment_method' }, { envelope: OTHER, status: 'succeeded' }],
		);
		assert.equal((await click(s)).status, 303);
		assert.equal(s.made.length, 1);
	});

	test('SELF-SERVE a paid session on the second page of the list is still found', async () => {
		const fill = [1, 2, 3].map((i) => session(`f${i}`, { metadata: {} }));
		const s = standIn([...fill, session('p', { status: 'complete', payment_status: 'paid' })], [], { pageSize: 2 });
		assert.equal((await click(s)).status, 409);
	});

	test('SELF-SERVE Stripe unreadable = 502 and no payment page', async () => {
		for (const o of [{ list: 500 }, { list: 403 }, { search: 403 }, { search: 500 }]) {
			const s = standIn([], [], o);
			const r = await click(s);
			assert.equal(r.status, 502, JSON.stringify(o));
			assert.equal(r.headers.get('location'), null);
			assert.equal(s.made.length, 0, JSON.stringify(o));
		}
		const after = await click(standIn([], [], { list: 500, listAfterCreate: true }));
		assert.equal(after.status, 502, 'unreadable after the page was made: the page is not shown');
		assert.equal(after.headers.get('location'), null);
		assert.equal((await click(standIn([], [], { create: 400 }))).status, 502, 'page refused by Stripe');
	});

	test('SELF-SERVE an open page for another amount is closed first; if it cannot be closed, no page opens', async () => {
		const s = standIn([session('old', { amount_total: 14900 })]);
		assert.equal((await click(s)).headers.get('location'), 'https://pay.test/new0');
		assert.deepEqual(s.closed, ['cs_live_old']);
		const stuck = standIn([session('old', { amount_total: 14900 })], [], { expire: 400 });
		assert.equal((await click(stuck)).status, 502);
		assert.equal(stuck.made.length, 0);
	});

	test('SELF-SERVE two clicks at the same moment: the older page is kept, the later one is closed', async () => {
		const s = standIn([], [], { onCreate: (all) => all.push(session('rival', { created: 1999 })) });
		assert.equal((await click(s)).headers.get('location'), 'https://pay.test/rival');
		assert.deepEqual(s.closed, ['cs_live_new0']);
		const late = standIn([], [], { onCreate: (all) => all.splice(0, 1, session('rival', { created: 1999 })) });
		assert.equal((await click(late)).headers.get('location'), 'https://pay.test/rival', 'the new page is missing from the list: only the older one is given out');
		const paid = standIn([], [], { onCreate: (all) => all.push(session('rival', { status: 'complete', payment_status: 'paid' })) });
		assert.equal((await click(paid)).status, 409, 'paid while the page was being made');
		assert.deepEqual(paid.closed, ['cs_live_new0']);
	});

	test('SELF-SERVE "eBook Edition Agreement: " title: accepted at checkout, its words read; a picture title has none', async () => {
		for (const [t, s, words] of [
			['eBook Edition Agreement: Book, 40,000 words, US$199', 'ebook', '40000'],
			['eBook Edition Add-On Agreement: Book, 40,000 words, US$199', 'ebook', '40000'],
			['eBook Edition Agreement: Book, picture book, US$199', 'ebook-picture', null],
		]) {
			const { out, calls } = await press(standIn(), { t, s });
			assert.equal(out.status, 303, t);
			const form = new URLSearchParams(calls.find((c) => c.method === 'POST').init.body);
			assert.equal(form.get('line_items[0][price_data][product_data][name]'), t);
			assert.equal(form.get('metadata[service]'), s);
			assert.equal(form.get('metadata[quoted_words]'), words);
			assert.equal(quotedWordsFromTitle(t), words && Number(words));
		}
	});

	// book status, picture books
	const ORDER = {
		from_page: 'additional-formats', addons: 'Accessible eBook', name: 'A Writer', email: 'writer@example.com', book_title: 'Book',
		book_status: 'smp', book_type: 'text', has_ebook: 'no', words: '40000', r1: 'yes', r2: 'yes', r3: 'yes', r4: 'yes', esign_consent: 'yes',
	};
	const formOf = (o) => {
		const fd = new FormData();
		for (const [k, v] of Object.entries(o)) for (const x of [].concat(v)) fd.append(k, x);
		return fd;
	};
	const OPEN = structuredClone(PRICING);
	OPEN.agreements.ebook.new_author = true; // as if the stand-alone agreement were live
	const handOff = (o, P = OPEN) => {
		const fd = formOf({ ...ORDER, ...o });
		return survey.psSelfServe((k) => String(fd.get(k) || '').trim(), fd, { prod: true, P });
	};

	test('SELF-SERVE book_status: every form value reaches the e-sign app in its own words; self = self_published', () => {
		for (const [form, sent] of [['smp', 'smp'], ['self', 'self_published'], ['in_print', 'in_print'], ['out_of_print', 'out_of_print']])
			assert.equal(handOff({ book_status: form }).payload?.book_status, sent, form);
	});

	test('SELF-SERVE book_status failure paths: not finished, missing, unknown or inherited names go to a person', () => {
		assert.match(handOff({ book_status: 'not_published' }).person, /not finished/);
		for (const bad of ['', 'self_published', 'constructor', 'toString']) assert.equal(handOff({ book_status: bad }).person, 'no book status', bad);
		assert.match(handOff({ book_status: 'self' }, PRICING).person, /book from elsewhere/, 'while the stand-alone agreement is off');
	});

	test('SELF-SERVE picture book: no word count asked or sent; a text book still needs one', () => {
		for (const words of ['', '900']) {
			const p = handOff({ book_type: 'picture', words }).payload;
			assert.equal(p.service, 'ebook-picture');
			assert.equal(p.total_usd, 199);
			assert.equal('words' in p, false, 'words is left out');
		}
		for (const words of ['', '0', 'many']) assert.equal(handOff({ words }).person, 'no word count');
		assert.equal(handOff({}).payload.words, 40000);
	});

	// the upload after payment
	const upload = async ({ service, quoted, counted }) => {
		const ut = await mintUploadTicket(SECRET, { e: E, k: 'publishing_service' });
		const fd = formOf({ ut, session: 'cs_live_abcdefghijklmnop', book_title: 'Book' });
		if (counted) fd.append('auto_check', JSON.stringify({ kind: 'pdf', words: counted }));
		fd.append('files', new File([new Uint8Array(2000)], 'book.pdf', { type: 'application/pdf' }));
		const notices = [];
		const metadata = { kind: 'publishing_service', envelope: E, service, notified_at: '2026-12-31T00:00:00Z', ...(quoted ? { quoted_words: String(quoted) } : {}) };
		const { out } = await stubbed(() => null, () =>
			survey.uploadIntake(new Request(`https://${PROD}/api/author-survey?upload=files`, { method: 'POST', body: fd }), { TRANSLATION_PAY_SECRET: SECRET }, {
				getSession: async () => ({ payment_status: 'paid', amount_total: 19900, metadata }),
				sendTeam: async (n) => notices.push(n),
			}),
		);
		assert.equal(out.status, 200);
		return { body: await out.json(), notice: notices[0] };
	};

	test('SELF-SERVE picture book upload: no new quote, counted or not; the notice says why', async () => {
		for (const counted of [0, 900, 60000]) {
			const r = await upload({ service: 'ebook-picture', counted });
			assert.deepEqual(r.body, { ok: true, requote: false, charged: false });
			assert.match(r.notice.subject, /FILES RECEIVED/);
			assert.match(r.notice.body, /picture book has one price/);
			assert.doesNotMatch(r.notice.body, /NEW QUOTE/);
		}
	});

	test('SELF-SERVE a normal eBook keeps the re-quote rule: another price band or no count = new quote', async () => {
		for (const [quoted, counted, requote] of [[40000, 26000, false], [40000, 50001, true], [40000, 25000, true], [40000, 0, true], [0, 40000, true]]) {
			const r = await upload({ service: 'ebook', quoted, counted });
			assert.equal(r.body.requote, requote, `${quoted} -> ${counted}`);
			assert.match(r.notice.subject, requote ? /NEW QUOTE NEEDED/ : /FILES RECEIVED/);
		}
		assert.equal(requoteCheck(null, 0, undefined).requote, true, 'an unknown service is not a flat price');
	});

	// audiobook orders (Kevin L6000), alone or with the eBook in one agreement and one payment
	const AUDIO = { addons: 'Audiobook', audio_door: 'audiobook-ai-voice', has_ebook: '' };
	const LIVE = structuredClone(OPEN); // as if the audiobook agreements were live
	for (const a of ['audiobook', 'ebook-audiobook', 'audiobook-human', 'ebook-audiobook-human']) LIVE.agreements[a] = { smp: true, new_author: true };
	/** The form's fields -> psSelfServe; addons may be a list. */
	const audioHand = (o, { prod = true, P = LIVE } = {}) => {
		const { addons, ...rest } = { ...ORDER, ...AUDIO, ...o };
		const fd = formOf(rest);
		for (const a of [].concat(addons)) fd.append('addons', a);
		return survey.psSelfServe((k) => String(fd.get(k) || '').trim(), fd, { prod, P });
	};
	const BOTH = ['Accessible eBook', 'Audiobook'];
	// written by hand from the signing side's RESULT, not computed: words, audiobook, both
	const AUDIO_PRICES = [[1, 199, 348], [13000, 199, 348], [14000, 210, 359], [50000, 750, 949], [50001, 755, 1004], [100000, 1000, 1249], [120000, 1100, 1399]];

	test('AUDIOBOOK hand-off: service, words and total exactly as the e-sign app expects them; both = one order, the sum', () => {
		for (const [words, audio, both] of AUDIO_PRICES)
			for (const [addons, service, usd] of [['Audiobook', 'audiobook-ai-voice', audio], [BOTH, 'ebook-audiobook', both]]) {
				const p = audioHand({ addons, words: String(words) }).payload;
				assert.deepEqual([p.kind, p.service, p.words, p.total_usd, p.price_approved, p.book_status], ['publishing_service', service, words, usd, true, 'smp'], `${service} ${words}`);
			}
		const pic = audioHand({ addons: BOTH, book_type: 'picture', words: '1200' }).payload;
		assert.deepEqual([pic.service, pic.words, pic.total_usd], ['ebook-picture-audiobook', 1200, 398]);
		assert.equal(audioHand({ book_type: 'picture', words: '1200' }).payload.service, 'audiobook-ai-voice');
	});

	test('AUDIOBOOK orders that go to a person: other voices, no voice, no words, one already on sale, agreement not live', () => {
		for (const door of ['audiobook-human-narrator', 'audiobook-own-voice', 'audiobook-author-narrated', 'ebook', 'toString', ''])
			for (const addons of ['Audiobook', BOTH])
				for (const prod of [true, false])
					assert.match(audioHand({ addons, audio_door: door }, { prod }).person ?? '', /quoted by a person/, `${door} ${addons}`);
		for (const book_type of ['text', 'picture'])
			for (const addons of ['Audiobook', BOTH]) assert.equal(audioHand({ book_type, addons, words: '' }).person, 'no word count');
		assert.match(audioHand({ has_audiobook: 'yes' }).person, /already has an audiobook/);
		assert.match(audioHand({ addons: BOTH, has_ebook: 'yes' }).person, /already has an eBook/);
		assert.ok(audioHand({ has_ebook: 'yes' }).payload, 'an eBook on sale does not stop an audiobook-only order');
		for (const addons of ['Audiobook', BOTH])
			for (const book_status of ['smp', 'self']) {
				assert.match(audioHand({ addons, book_status }, { P: PRICING }).person, /no self-serve agreement with an audiobook yet/, 'production while the switch is off');
				assert.equal(audioHand({ addons, book_status }, { P: PRICING, prod: false }).payload.price_approved, false, 'preview shows the flow');
			}
	});

	const audioClaim = (service, words, usd, o = {}) => ({
		s: service,
		a: usd * 100,
		t: `${service.startsWith('audiobook-') ? 'Audiobook' : 'eBook and Audiobook'} Edition Agreement: Book, ${service.startsWith('ebook-picture-') ? 'picture book, ' : ''}${/-human/.test(service) ? 'human narrator, ' : ''}${words.toLocaleString('en-US')} words, US$${usd.toLocaleString('en-US')}`,
		...o,
	});
	/** Run fn as if the audiobook agreements were live in the pricing file that the checkout reads. */
	const withLive = (fn) => withAgreements(LIVE.agreements, fn);

	test('AUDIOBOOK checkout: refused on production while no agreement is live, before Stripe is asked', async () => {
		for (const [service, usd] of [['audiobook-ai-voice', 600], ['ebook-audiobook', 799]]) {
			const { out, calls } = await withAgreements(PRICING.agreements, () => press(standIn(), audioClaim(service, 40000, usd)));
			assert.equal(out.status, 403);
			assert.match(await out.text(), /not open for orders yet/);
			assert.equal(calls.length, 0);
		}
	});

	test('AUDIOBOOK checkout once live: the right price opens one page; a wrong price or no word count is refused before Stripe', async () => {
		await withLive(async () => {
			for (const [words, audio, both] of AUDIO_PRICES)
				for (const [service, usd] of [['audiobook-ai-voice', audio], ['ebook-audiobook', both]]) {
					const { out, calls } = await press(standIn(), audioClaim(service, words, usd));
					assert.equal(out.status, 303, `${service} ${words}`);
					const form = new URLSearchParams(calls.find((c) => c.method === 'POST').init.body);
					assert.equal(form.get('line_items[0][price_data][unit_amount]'), String(usd * 100));
					assert.equal(form.get('metadata[service]'), service);
					assert.equal(form.get('metadata[quoted_words]'), String(words));
					for (const off of [-1, 1]) {
						const bad = await press(standIn(), audioClaim(service, words, usd + off));
						assert.equal(bad.out.status, 409, `${service} ${words} ${off}`);
						assert.match(await bad.out.text(), /nothing was charged/);
						assert.equal(bad.calls.length, 0);
					}
				}
			assert.equal((await press(standIn(), audioClaim('ebook-picture-audiobook', 1200, 398))).out.status, 303);
			for (const c of [
				audioClaim('audiobook-ai-voice', 40000, 600, { t: 'Audiobook Edition Agreement: Book, US$600' }),
				audioClaim('ebook-audiobook', 40000, 600), // the audiobook's price for both formats
				audioClaim('audiobook-ai-voice', 40000, 799),
			]) {
				const { out, calls } = await press(standIn(), c);
				assert.equal(out.status, 409, c.t);
				assert.equal(calls.length, 0);
			}
			const human = await press(standIn(), audioClaim('audiobook-own-voice', 40000, 600));
			assert.equal(human.out.status, 403);
			assert.equal(human.calls.length, 0);
		});
	});

	// human narrator (Kevin note 249: $750 minimum, 50,000 words = $1,500), written by hand: words, audiobook, both
	const HUMAN_PRICES = [[1, 750, 899], [25000, 750, 899], [25001, 780, 979], [50000, 1500, 1699], [50001, 1530, 1779], [100000, 3000, 3249]];
	const HUMAN = { audio_door: 'audiobook-human-voice' };

	test('HUMAN VOICE hand-off: priced like the others once live; a person on production until its own agreement is live', () => {
		for (const [words, audio, both] of HUMAN_PRICES)
			for (const [addons, service, usd] of [['Audiobook', 'audiobook-human-voice', audio], [BOTH, 'ebook-audiobook-human', both]]) {
				const o = { ...HUMAN, addons, words: String(words) };
				const p = audioHand(o).payload;
				assert.deepEqual([p.service, p.words, p.total_usd, p.price_approved], [service, words, usd, true], `${service} ${words}`);
				const pre = audioHand(o, { P: PRICING, prod: false }).payload;
				assert.deepEqual([pre.service, pre.total_usd, pre.price_approved], [service, usd, false], 'preview shows the flow');
			}
		const pic = audioHand({ ...HUMAN, addons: BOTH, book_type: 'picture', words: '1200' }).payload;
		assert.deepEqual([pic.service, pic.total_usd], ['ebook-picture-audiobook-human', 949]);
		const computerLive = structuredClone(LIVE); // the computer voice's switches never open the human voice
		for (const a of ['audiobook-human', 'ebook-audiobook-human']) computerLive.agreements[a] = { smp: false, new_author: false };
		for (const P of [PRICING, computerLive])
			for (const addons of ['Audiobook', BOTH])
				for (const book_status of ['smp', 'self'])
					assert.match(audioHand({ ...HUMAN, addons, book_status }, { P }).person, /no self-serve agreement with an audiobook yet/);
		assert.equal(audioHand({ ...HUMAN, words: '' }).person, 'no word count');
		assert.match(audioHand({ ...HUMAN, has_audiobook: 'yes' }).person, /already has an audiobook/);
	});

	test('HUMAN VOICE checkout: refused on production while its agreement is off; once live only the right price opens a page', async () => {
		for (const [service, usd] of [['audiobook-human-voice', 1200], ['ebook-audiobook-human', 1399], ['ebook-picture-audiobook-human', 1399]]) {
			const { out, calls } = await withAgreements(PRICING.agreements, () => press(standIn(), audioClaim(service, 40000, usd)));
			assert.equal(out.status, 403, service);
			assert.equal(calls.length, 0);
		}
		await withLive(async () => {
			for (const [words, audio, both] of HUMAN_PRICES)
				for (const [service, usd] of [['audiobook-human-voice', audio], ['ebook-audiobook-human', both]]) {
					const { out, calls } = await press(standIn(), audioClaim(service, words, usd));
					assert.equal(out.status, 303, `${service} ${words}`);
					const form = new URLSearchParams(calls.find((c) => c.method === 'POST').init.body);
					assert.equal(form.get('line_items[0][price_data][unit_amount]'), String(usd * 100));
					assert.equal(form.get('metadata[service]'), service);
					for (const off of [-1, 1]) {
						const bad = await press(standIn(), audioClaim(service, words, usd + off));
						assert.equal(bad.out.status, 409, `${service} ${words} ${off}`);
						assert.equal(bad.calls.length, 0);
					}
				}
			assert.equal((await press(standIn(), audioClaim('ebook-picture-audiobook-human', 1200, 949))).out.status, 303);
			for (const c of [
				audioClaim('audiobook-human-voice', 40000, 600), // the computer voice's price
				audioClaim('ebook-audiobook-human', 40000, 1200), // the audiobook's price for both formats
				audioClaim('audiobook-human-voice', 40000, 1200, { t: 'Audiobook Edition Agreement: Book, human narrator, US$1,200' }), // no word count
			]) {
				const { out, calls } = await press(standIn(), c);
				assert.equal(out.status, 409, c.t);
				assert.equal(calls.length, 0);
			}
		});
	});

	test('AUDIOBOOK the same agreement paid twice: the second click gets the same page, a paid one is refused', async () => {
		await withLive(async () => {
			const c = audioClaim('ebook-audiobook', 40000, 799);
			const s = standIn();
			for (const n of [1, 2]) assert.equal((await click(s, c)).headers.get('location'), 'https://pay.test/new0', `click ${n}`);
			assert.equal(s.made.length, 1);
			const paid = standIn([session('p', { status: 'complete', payment_status: 'paid' })]);
			assert.equal((await click(paid, c)).status, 409);
			assert.equal(paid.made.length, 0);
		});
	});

	test('AUDIOBOOK upload: a new quote only when the count changes the price', async () => {
		for (const [service, quoted, counted, requote] of [
			['audiobook-ai-voice', 40000, 39001, false],
			['audiobook-ai-voice', 40000, 40001, true],
			['audiobook-ai-voice', 40000, 39000, true],
			['audiobook-ai-voice', 1, 13000, false],
			['audiobook-ai-voice', 120000, 121000, true],
			['audiobook-ai-voice', 40000, 0, true],
			['ebook-audiobook', 40000, 39500, false],
			['ebook-audiobook', 40000, 41000, true],
			['ebook-audiobook', 13000, 900, false],
			['ebook-picture-audiobook', 1200, 9000, false],
			['ebook-picture-audiobook', 1200, 14000, true],
			['ebook-picture-audiobook', 1200, 0, true],
			['audiobook-human-voice', 1, 25000, false],
			['audiobook-human-voice', 25000, 25001, true],
			['audiobook-human-voice', 50000, 49001, false],
			['audiobook-human-voice', 50000, 50001, true],
			['audiobook-human-voice', 40000, 0, true],
			['ebook-audiobook-human', 40000, 39500, false],
			['ebook-audiobook-human', 40000, 41000, true],
			['ebook-picture-audiobook-human', 1200, 9000, false],
			['ebook-picture-audiobook-human', 1200, 26000, true],
		]) {
			const r = await upload({ service, quoted, counted });
			assert.deepEqual([r.body.requote, r.body.charged], [requote, false], `${service} ${quoted} -> ${counted}`);
			assert.match(r.notice.subject, requote ? /NEW QUOTE NEEDED/ : /FILES RECEIVED/);
			assert.match(r.notice.body, new RegExp(`Quoted word count: ${quoted}`));
		}
	});

	// the order notice when no agreement was made
	const ESIGN = 'https://sign.spiritmediapublishing.com/api/esign/selfserve';
	const KEY = 'selfserve-test-secret-0123456789abcdefgh';
	/** In-memory stand-in for the private bucket: a put with etagDoesNotMatch '*' writes only when the name is free.
	 *  o.put / o.get(n) = throw on the n-th call. */
	const bucket = (o = {}) => {
		const m = new Map();
		let puts = 0;
		let gets = 0;
		return {
			m,
			put: async (k, v, opt) => {
				if (o.put?.(++puts)) throw new Error('R2 down');
				if (opt?.onlyIf?.etagDoesNotMatch === '*' && m.has(k)) return null;
				m.set(k, v);
				return { key: k };
			},
			get: async (k) => {
				if (o.get?.(++gets)) throw new Error('R2 down');
				const v = m.get(k);
				return v === undefined ? null : { json: async () => JSON.parse(v) };
			},
			delete: async (k) => {
				if (o.delete) throw new Error('R2 down');
				m.delete(k);
			},
		};
	};
	/** Post one order on the production host; esign(init) answers for the e-sign app. -> page answer + team notice. */
	const order = async ([path, fields], esign, env = {}, mailStatus = 200, stripe = () => null) => {
		const { out, calls } = await stubbed(
			(url, init) => (url === ESIGN ? esign(init) : url.startsWith('https://api.mailgun.net/') ? answer({}, mailStatus) : stripe(url, init)),
			() =>
				survey.onRequestPost({
					request: new Request(`https://${PROD}/api/author-survey${path}`, { method: 'POST', body: formOf(fields) }),
					env: { MAILGUN_API_KEY: 'stub', NOTIFY_TO: 'team@example.com', ESIGN_SELFSERVE_URL: ESIGN, ESIGN_SELFSERVE_SECRET: KEY, STORE_EBOOK: bucket(), ...env },
				}),
		);
		const mail = calls.filter((c) => c.url.startsWith('https://api.mailgun.net/'));
		assert.equal(mail.length, 1, 'one notice');
		const get = (k) => String(mail[0].init.body.get(k));
		return { status: out.status, page: await out.json(), asked: calls.filter((c) => c.url === ESIGN), subject: get('subject'), text: get('text'), html: get('html') };
	};
	const FORMATS = (o = {}) => ['?offer=author', { ...ORDER, ...o }];
	const TRANSLATION = (o = {}) => ['', {
		door: 'all', name: 'A Writer', email: 'writer@example.com', book_title: 'Book', languages: 'French', formats: 'eBook', words: '45000',
		smp_published: 'yes', rights: 'yes', review: 'auto',
		quote: JSON.stringify({ total: survey.tiPrice(TI_PRICING, { door: 'all', words: 45000, langCount: 1, reletterPages: 0 }) }),
		...o,
	}];
	const signUrl = 'https://sign.spiritmediapublishing.com/sign/es1.x';

	test('SELF-SERVE agreement made: the author gets the link, the notice does not mention a problem', async () => {
		for (const o of [FORMATS(), TRANSLATION()]) {
			const r = await order(o, () => answer({ ok: true, envelopeId: E, signUrl }));
			assert.equal(r.page.signUrl, signUrl);
			assert.doesNotMatch(r.subject + r.text + r.html, /NOT CREATED/);
			assert.match(r.html, /the author signs the agreement and pays/);
			assert.equal(r.asked.length, 1);
			assert.equal(r.asked[0].init.headers['x-selfserve-key'], KEY);
		}
		const r = await order(FORMATS(), () => answer({ ok: true, signUrl }));
		const q = JSON.parse(r.asked[0].init.body);
		assert.deepEqual([q.kind, q.service, q.book_status, q.words, q.total_usd, q.price_approved], ['publishing_service', 'ebook', 'smp', 40000, 199, true]);
	});

	test('SELF-SERVE agreement refused: the order still goes through and the notice says so, with the reason code', async () => {
		for (const [status, body, code] of [
			[409, { error: 'price_mismatch' }, 'price_mismatch'],
			[409, { error: 'agreement_not_ready', why: 'template_not_live' }, 'agreement_not_ready/template_not_live'],
			[503, { error: 'selfserve_not_enabled' }, 'selfserve_not_enabled'],
			[400, { error: 'something_new' }, 'something_new'],
		])
			for (const o of [FORMATS(), TRANSLATION()]) {
				const r = await order(o, () => answer({ ok: false, ...body }, status));
				assert.equal(r.status, 200, code);
				assert.equal(r.page.ok, true);
				assert.equal('signUrl' in r.page, false);
				assert.match(r.subject, / — AGREEMENT NOT CREATED$/, code);
				for (const part of [r.text, r.html]) {
					assert.match(part, /NOT CREATED AUTOMATICALLY/, code);
					assert.ok(part.includes(`reason code: ${code})`), code);
					assert.match(part, /prepare it and send it/);
				}
				assert.doesNotMatch(r.text, /may already hold/, code);
				assert.doesNotMatch(r.html, /the author signs the agreement and pays/, code);
			}
	});

	test('SELF-SERVE agreement outcome unknown: the notice says to look on the signing site first', async () => {
		const silent = () => {
			throw new Error('timed out');
		};
		for (const [esign, code] of [
			[silent, 'no_answer'],
			[() => new Response('<html>', { status: 502 }), 'http_502'],
			[() => answer({ ok: false, error: 'create_failed' }, 500), 'create_failed'],
			[() => answer({ ok: true, signUrl: 'https://evil.example/sign/x' }), 'no_signing_link'],
		]) {
			const r = await order(FORMATS(), esign);
			assert.equal(r.status, 200);
			assert.equal('signUrl' in r.page, false, code);
			assert.ok(r.text.includes(`reason code: ${code})`), code);
			assert.match(r.text, /may already hold this agreement/, code);
		}
	});

	test('SELF-SERVE settings missing, or an order that needs a person: the notice says it; the e-sign app is not called', async () => {
		const ask = async (o, env) => {
			const r = await order(o, () => answer({ ok: true, signUrl }), env);
			assert.equal(r.asked.length, 0);
			return r.text;
		};
		assert.match(await ask(FORMATS(), { ESIGN_SELFSERVE_SECRET: '' }), /reason code: website_not_set_up/);
		assert.match(await ask(FORMATS({ r2: 'no' })), /NOT CREATED AUTOMATICALLY: rights review\./);
		assert.match(await ask(TRANSLATION({ quote: '{"total":1}' })), /NOT CREATED AUTOMATICALLY: quote mismatch/);
		// these authors were not told that an agreement is on its way
		assert.doesNotMatch(await ask(TRANSLATION({ review: 'person' })), /NOT CREATED/);
		assert.doesNotMatch(await ask(FORMATS({ addons: 'Audiobook' })), /NOT CREATED/);
		// while its switch is off, an order for the computer voice is accepted and a person prepares its agreement
		assert.match(await withAgreements(PRICING.agreements, () => ask(FORMATS(AUDIO))), /NOT CREATED AUTOMATICALLY: no self-serve agreement with an audiobook yet\./);
	});

	test('SELF-SERVE the notice itself fails: the author is told to try again and gets no signing link', async () => {
		const r = await order(FORMATS(), () => answer({ ok: true, signUrl }), {}, 500);
		assert.equal(r.status, 502);
		assert.equal('signUrl' in r.page, false);
	});

	// the same order sent twice = one agreement
	const E2 = '22222222-2222-3333-4444-555555555555';
	/** The e-sign app as it is today: a NEW agreement on every call. */
	const esignApp = () => {
		const made = [];
		return { made, reply: () => (made.push(1), answer({ ok: true, envelopeId: made.length === 1 ? E : E2, signUrl: `https://sign.spiritmediapublishing.com/sign/es1.n${made.length}` })) };
	};
	const FIRST = 'https://sign.spiritmediapublishing.com/sign/es1.n1';
	const quoteFor = (words, langCount) => JSON.stringify({ total: survey.tiPrice(TI_PRICING, { door: 'all', words, langCount, reletterPages: 0 }) });
	/** One bucket + one e-sign app + one Stripe for a run of orders. */
	const shop = (sessions = [], payments = [], o = {}, box = bucket()) => {
		const app = esignApp();
		const s = standIn(sessions, payments, o);
		return { app, box, s, send: (ord, esign = app.reply) => order(ord, esign, { STORE_EBOOK: box, STRIPE_STORE_SECRET_KEY: 'sk_live_stub' }, 200, s.reply) };
	};

	test('SENT TWICE unpaid: the second order gets the FIRST link, no second agreement, and the team is told', async () => {
		for (const [ord, again] of [
			[FORMATS(), FORMATS({ email: ' Writer@Example.com', book_title: ' book ' })],
			[TRANSLATION({ languages: 'French, German', quote: quoteFor(45000, 2) }), TRANSLATION({ languages: 'german, French', quote: quoteFor(45000, 2) })],
		]) {
			const t = shop();
			assert.equal((await t.send(ord)).page.signUrl, FIRST);
			const r = await t.send(again);
			assert.equal(r.status, 200);
			assert.equal(r.page.signUrl, FIRST);
			assert.equal(t.app.made.length, 1);
			assert.match(r.subject, / — SENT AGAIN, same agreement$/);
			assert.ok(r.text.includes(E));
			assert.doesNotMatch(r.text, /NOT CREATED|could not be read/);
			assert.equal(t.s.made.length, 0, 'no payment page was opened');
			assert.doesNotMatch([...t.box.m].join(), /writer|book/i, 'no email or title is stored');
		}
	});

	test('EBOOK ALREADY SIGNED, then both ordered: the author gets the message and the audiobook-alone offer, no agreement', async () => {
		const message = 'You already have a signed eBook agreement with us for this book.';
		const both = FORMATS({ ...HUMAN, addons: BOTH, has_audiobook: 'no' });
		await withLive(async () => {
			for (const o of [{}, { delete: true }]) {
				const box = bucket(o);
				const t = shop([], [], {}, box);
				const no = () => answer({ error: 'ebook_already_ordered', message, offer: { service: 'audiobook-human-voice', total_usd: 1200 } }, 409);
				const r = await t.send(both, no);
				assert.equal(r.status, 409);
				assert.deepEqual(r.page, { ok: false, error: message, offer: { service: 'audiobook-human-voice', total_usd: 1200 } });
				assert.match(r.subject, / — EBOOK ALREADY ORDERED$/);
				assert.doesNotMatch(r.text + r.html, /NOT CREATED|prepare it and send it/);
				assert.equal(box.m.size, o.delete ? 1 : 0);
				// the audiobook alone goes through as its own order
				const next = await t.send(FORMATS({ ...HUMAN, addons: 'Audiobook', has_ebook: '', has_audiobook: 'no' }));
				assert.equal(next.page.signUrl, FIRST);
				assert.equal(JSON.parse(next.asked[0].init.body).service, 'audiobook-human-voice');
				// the same order for both again: asked again, or left to a person when the record could not be deleted
				const again = await t.send(both, no);
				assert.equal(again.status, o.delete ? 200 : 409);
				assert.equal(again.asked.length, o.delete ? 0 : 1);
			}
			// an answer without a usable offer goes to a person, as every other refusal
			for (const bad of [{}, { message }, { message, offer: { service: 'ebook', total_usd: 199 } }]) {
				const r = await shop().send(both, () => answer({ error: 'ebook_already_ordered', ...bad }, 409));
				assert.equal(r.status, 200);
				assert.match(r.text, /NOT CREATED AUTOMATICALLY: the author already signed an eBook agreement/);
			}
		});
	});

	test('SENT TWICE and the first is PAID: the author is told plainly, nothing is opened', async () => {
		for (const [sessions, payments] of [
			[[session('p', { status: 'complete', payment_status: 'paid' })], []],
			[[], [{ envelope: E, status: 'succeeded' }]],
		])
			for (const ord of [FORMATS(), TRANSLATION()]) {
				const t = shop(sessions, payments);
				await t.send(ord);
				const r = await t.send(ord);
				assert.equal(r.status, 409);
				assert.equal(r.page.ok, false);
				assert.match(r.page.error, /already paid for this order/);
				assert.equal('signUrl' in r.page, false);
				assert.match(r.subject, / — SENT AGAIN, ALREADY PAID$/);
				assert.match(r.html, /nothing to prepare/);
				assert.equal(t.app.made.length, 1);
				assert.equal(t.s.made.length, 0);
			}
	});

	test('A DIFFERENT order goes through as new: other title, email, languages or service', async () => {
		for (const [a, b] of [
			[FORMATS(), FORMATS({ book_title: 'Second Book' })],
			[FORMATS(), FORMATS({ email: 'other@example.com' })],
			[TRANSLATION(), TRANSLATION({ languages: 'German' })],
			[TRANSLATION(), TRANSLATION({ languages: 'French, German', quote: quoteFor(45000, 2) })],
			[FORMATS(), TRANSLATION()],
		]) {
			// the first one is paid: that must not touch the new one
			const t = shop([], [{ envelope: E, status: 'succeeded' }]);
			await t.send(a);
			const r = await t.send(b);
			assert.equal(r.status, 200);
			assert.match(r.page.signUrl, /es1\.n2$/);
			assert.doesNotMatch(r.subject, /SENT AGAIN|NOT CREATED/);
		}
	});

	test('SENT AGAIN with other words, formats, or as a picture book: no second agreement, a person decides', async () => {
		for (const paid of [false, true])
			for (const [a, b] of [
				[FORMATS(), FORMATS({ words: '60000' })],
				[FORMATS(), FORMATS({ book_type: 'picture' })],
				[TRANSLATION(), TRANSLATION({ words: '46000', quote: quoteFor(46000, 1) })],
				[TRANSLATION(), TRANSLATION({ formats: 'Paperback' })],
			]) {
				const t = shop([], paid ? [{ envelope: E, status: 'succeeded' }] : []);
				await t.send(a);
				const r = await t.send(b);
				assert.equal(r.status, 200);
				assert.equal('signUrl' in r.page, false);
				assert.equal(t.app.made.length, 1);
				assert.match(r.subject, / — AGREEMENT NOT CREATED$/);
				assert.match(r.text, /sent_again_changed/);
				assert.ok(r.text.includes(E));
				assert.equal(/ALREADY PAID/.test(r.text), paid);
			}
	});

	test('TWO AT THE SAME MOMENT: one agreement, both authors\' tabs get the same link', async () => {
		const t = shop();
		const env = { STORE_EBOOK: t.box, ESIGN_SELFSERVE_URL: ESIGN, ESIGN_SELFSERVE_SECRET: KEY };
		const p = { kind: 'publishing_service', service: 'ebook', email: 'writer@example.com', book_title: 'Book', words: 40000, total_usd: 199 };
		const slow = async () => {
			await new Promise((r) => setTimeout(r, 30));
			return t.app.reply();
		};
		const { out } = await stubbed((url) => (url === ESIGN ? slow() : null), () =>
			Promise.all([1, 2, 3].map(() => survey.orderAgreement(env, p, { tries: 100, ms: 5 }))),
		);
		assert.equal(t.app.made.length, 1);
		assert.deepEqual(out.map((o) => o.signUrl), [FIRST, FIRST, FIRST]);
		// the first never answers: the second gives up waiting and goes to a person
		const box = bucket();
		await stubbed(() => new Promise(() => {}), async () => {
			survey.orderAgreement({ ...env, STORE_EBOOK: box }, p);
			while (!box.m.size) await new Promise((r) => setTimeout(r, 1));
			assert.equal((await survey.orderAgreement({ ...env, STORE_EBOOK: box }, p, { tries: 2, ms: 1 })).code, 'sent_again_first_unknown');
		});
	});

	test('NOT CERTAIN: no second agreement, the order still reaches the team', async () => {
		// the first outcome is unknown, or it was refused and left to a person
		for (const bad of [() => { throw new Error('timed out'); }, () => answer({ error: 'create_failed' }, 500), () => answer({ error: 'price_mismatch' }, 409)]) {
			const t = shop();
			await t.send(FORMATS(), bad);
			const r = await t.send(FORMATS());
			assert.equal(r.status, 200);
			assert.equal('signUrl' in r.page, false);
			assert.equal(t.app.made.length, 0);
			assert.match(r.text, /sent_again_by_hand/);
		}
		// the record cannot be read or written, or there is no bucket
		for (const box of [undefined, bucket({ put: () => true })]) {
			const t = shop();
			const r = await order(FORMATS(), t.app.reply, { STORE_EBOOK: box });
			assert.equal(r.status, 200);
			assert.equal(t.app.made.length, 0);
			assert.match(r.text, /order_record_unavailable/);
		}
		const unread = shop([], [], {}, bucket({ get: () => true }));
		await unread.send(FORMATS());
		assert.match((await unread.send(FORMATS())).text, /order_record_unavailable/);
		assert.equal(unread.app.made.length, 1);
		// the answer could not be saved: the first author still gets the link, the repeat goes to a person
		const lost = shop([], [], {}, bucket({ put: (n) => n === 2 }));
		assert.equal((await lost.send(FORMATS())).page.signUrl, FIRST);
		const key = [...lost.box.m.keys()][0];
		assert.equal(JSON.parse(lost.box.m.get(key)).state, 'asking');
	});

	test('Stripe unreadable: the first link again (never a second agreement), and the team is told to check', async () => {
		const t = shop([], [], { list: 500 });
		await t.send(FORMATS());
		const r = await t.send(FORMATS());
		assert.equal(r.page.signUrl, FIRST);
		assert.equal(t.app.made.length, 1);
		assert.match(r.text, /Stripe could not be read/);
	});

	test('An old link (7 days): not sent out again, no second agreement, a person decides; paid still says paid', async () => {
		for (const paid of [false, true]) {
			const t = shop([], paid ? [{ envelope: E, status: 'succeeded' }] : []);
			await t.send(FORMATS());
			const [k, v] = [...t.box.m][0];
			t.box.m.set(k, JSON.stringify({ ...JSON.parse(v), at: Date.now() - 7 * 86400e3 }));
			const r = await t.send(FORMATS());
			assert.equal('signUrl' in r.page, false);
			assert.equal(t.app.made.length, 1);
			if (paid) assert.equal(r.status, 409);
			else assert.match(r.text, /sent_again_link_old/);
		}
	});

	test('the payment-problem mail has plain words for bad_body, countersigner_required and try_again', async () => {
		const { esignFailedNotice } = await import('../functions/store-webhook.ts');
		for (const error of ['bad_body', 'countersigner_required', 'try_again'])
			assert.doesNotMatch(esignFailedNotice({}, { state: 'final', error }).body, /see the code/, error);
		assert.match(esignFailedNotice({}, { state: 'final', error: 'zzz' }).body, /see the code/);
	});
}

test('TEST EMAIL (pmbuilder 2027-01-01, Hold It Daniel bot): reserved/disposable addresses refused 400 BEFORE Stripe', async () => {
	for (const email of ['test@example.com', 'checkout-test@example.org', 'testbuyer2024@example.net', 'emma.chen.test@mailinator.com', 'x@shop.test', 'a@b.invalid', ' Test@Example.COM ']) {
		const r = await post({ counts: { 'moms-hb': 1 }, country: 'US', email });
		assert.deepEqual([r.status, r.json.error], [400, 'test_email'], email);
		assert.equal(r.calls.filter((u) => u.includes('stripe.com')).length, 0, `${email}: no Stripe call`);
	}
});

test('TEST EMAIL: a real address, a look-alike domain or no email still checks out', async () => {
	const { isTestEmail } = await import('../functions/store-checkout.ts');
	for (const email of ['jane@gmail.com', 'bob@examples.com', 'a@testing.org', 'ann@example.co.uk', undefined, ''])
		assert.equal(isTestEmail(email), false, String(email));
	const r = await post({ counts: { 'who-am-i-pb': 1 }, country: 'US', email: 'jane@gmail.com' });
	assert.notEqual(r.json.error, 'test_email');
	assert.equal(r.status, 200);
});
