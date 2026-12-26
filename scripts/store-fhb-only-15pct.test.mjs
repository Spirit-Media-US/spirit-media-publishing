// node --test scripts/store-fhb-only-15pct.test.mjs — the first-order 15% is for FHB BIBLES ONLY (Kevin L4316, L5477;
// 315 "Fix completely NOT some!" L5692). Every engine BOOK (print or eBook) stays at list on a first order, and a TBL
// cart purchase ends the first order like any store order. Stand-ins only: the engine's form builders run with fake
// deps and a fake fetch; nothing reaches Stripe, no session, no order, no charge. Both selling sites (SMP and FHB).
import { register } from 'tsx/esm/api';
register();
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';

const E = await import('../src/store-engine/lib/storeEngine.ts');
const P = await import('../src/store-engine/lib/order-pricing.ts');
const deps = (first) => ({ enabled: true, isFirstOrder: async () => first, firstOrderPromo: async () => 'promo_1' });
const ORIGINS = { smp: 'https://spiritmediapublishing.com/store-checkout', fhb: 'https://fathersheartbible.com/store-checkout' };
const base = { country: 'US', email: 'buyer@example.com', returnPath: '/store/' };
const BIBLE = 'moms-hb';
const PRINT_BOOKS = ['beloved-identity-pb', 'who-am-i-pb', 'who-am-i-hb'];
const EBOOKS = ['beloved-identity-ebook', 'who-am-i-ebook'];

/** name -> unit_amount of every line, the session code, and the offer tag. */
function read(r) {
	assert.ok(r.form, `expected a form, got ${JSON.stringify(r.body)}`);
	const f = r.form;
	const units = {};
	for (const [k, v] of Object.entries(f)) {
		const m = k.match(/^line_items\[(\d+)\]\[price_data\]\[unit_amount\]$/);
		if (m) units[f[`line_items[${m[1]}][price_data][product_data][name]`]] = Number(v);
	}
	return { units, code: f['discounts[0][promotion_code]'] ?? null, offer: f['metadata[offer]'] };
}
const unitOf = (units, re) => {
	const k = Object.keys(units).find((n) => re.test(n));
	assert.ok(k, `no line matching ${re} in ${Object.keys(units).join(' | ')}`);
	return units[k];
};
const bibleRe = /Mom/;
const SKUS = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).skus;
const listOf = (sku) => SKUS[sku].list_cents;
// the Bible's list price = what a returning buyer pays (no offer at all)
const bibleList = Object.values((await E.checkoutForm({ ...base, counts: { [BIBLE]: 1 } }, ORIGINS.smp, deps(false))).form).length
	? read(await E.checkoutForm({ ...base, counts: { [BIBLE]: 1 } }, ORIGINS.smp, deps(false))).units[Object.keys(read(await E.checkoutForm({ ...base, counts: { [BIBLE]: 1 } }, ORIGINS.smp, deps(false))).units)[0]]
	: 0;

for (const [site, url] of Object.entries(ORIGINS)) {
	test(`${site}: a first order of a Bible alone takes the 15%`, async () => {
		const r = read(await E.checkoutForm({ ...base, counts: { [BIBLE]: 1 } }, url, deps(true)));
		assert.equal(r.offer, 'first_order');
		assert.ok(r.code === 'promo_1' || unitOf(r.units, bibleRe) === P.unitAfter(bibleList, 15), 'Bible discounted');
	});
	for (const sku of PRINT_BOOKS)
		test(`${site}: FAILING PATH: ${sku} on a first order stays at full price, no code`, async () => {
			const list = listOf(sku);
			const r = read(await E.checkoutForm({ ...base, counts: { [sku]: 1 } }, url, deps(true)));
			assert.equal(r.code, null, 'no first-order code on a book');
			assert.notEqual(r.offer, 'first_order');
			assert.equal(Object.values(r.units)[0], list, 'book at list');
		});
	for (const sku of EBOOKS)
		test(`${site}: FAILING PATH: ${sku} on a first order stays at full price, no code`, async () => {
			const r = read(await E.ebookCheckoutForm({ ...base, counts: { [sku]: 1 } }, url, deps(true)));
			assert.equal(r.code, null);
			assert.notEqual(r.offer, 'first_order');
			assert.equal(Object.values(r.units)[0], E.EBOOK_SKUS[sku].listCents);
		});
	test(`${site}: FAILING PATH: Bible + book on a first order: the Bible takes 15%, the book stays at list, no session code`, async () => {
		const r = read(await E.checkoutForm({ ...base, counts: { [BIBLE]: 1, 'who-am-i-pb': 1 } }, url, deps(true)));
		assert.equal(r.code, null, 'per-unit, never a session-wide code that would cut the book');
		assert.equal(unitOf(r.units, bibleRe), P.unitAfter(bibleList, 15));
		assert.equal(unitOf(r.units, /Who Am I/), listOf('who-am-i-pb'));
	});
	test(`${site}: a returning buyer gets nothing off, Bible or book`, async () => {
		const r = read(await E.checkoutForm({ ...base, counts: { [BIBLE]: 1, 'who-am-i-pb': 1 } }, url, deps(false)));
		assert.equal(r.code, null);
		assert.notEqual(r.offer, 'first_order');
		assert.equal(unitOf(r.units, bibleRe), bibleList);
	});
}


test('FAILING PATH (edit 3): a buyer with one earlier paid TBL cart order is no longer a first order', async () => {
	assert.ok(E.STORE_ORDER_KINDS.includes('tbl_cart'), 'tbl_cart counts as a store order');
	const real = globalThis.fetch;
	globalThis.fetch = async (u) => {
		assert.match(String(u), /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\?/); // a read, answered by the stand-in
		return new Response(JSON.stringify({ data: [{ payment_status: 'paid', metadata: { kind: 'tbl_cart' } }] }));
	};
	try {
		assert.equal(await E.isFirstOrder('buyer@example.com', 'sk_test_standin'), false);
	} finally {
		globalThis.fetch = real;
	}
});
