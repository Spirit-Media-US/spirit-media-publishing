// node --test scripts/store-cost-guard.test.mjs — FULFILMENT-COST GUARD (Kevin 2026-12-07 L4139/L4168, Gregson AU: "We can
// not allow this to happen - EVER"). Engine-only: storeEngine.checkoutForm with stubbed deps (no network, no Stripe).
// (1) Gregson's cart (God's Dream PB x3 to AU, first order) is repriced so what he pays covers the fulfilment cost INCLUDING
// the 10% GST Ingram adds to AU orders (the shipper's own tax_factor); (2) a US Bible order is unchanged; (3) a book with
// no measured US cost is refused; (4) a US book whose 15% price is under cost drops the discount, never sells below cost.
import assert from 'node:assert/strict';
import test from 'node:test';

const stubDeps = (first) => ({ enabled: true, isFirstOrder: async () => first, firstOrderPromo: async () => (first ? 'promo_stub' : null) });
const form = (E, counts, country, first = true) =>
	E.checkoutForm({ counts, country, email: 'buyer@example.com', returnPath: '/bookstore/' }, 'https://engine.invalid/', stubDeps(first));
function totals(f) {
	let item = 0;
	let fee = 0;
	for (let i = 0; f[`line_items[${i}][quantity]`]; i++) {
		const amt = Number(f[`line_items[${i}][price_data][unit_amount]`]) * Number(f[`line_items[${i}][quantity]`]);
		if (/handling/i.test(f[`line_items[${i}][price_data][product_data][name]`])) fee += amt;
		else item += amt;
	}
	const coupon = f['discounts[0][promotion_code]'] ? Math.round(item * 0.15) : 0;
	return { item, fee, total: item - coupon + fee };
}

test('Gregson: God\'s Dream PB x3 to AU pays at least its fulfilment cost incl. AU GST (was $41.94 against a ~$41.64 taxed per-copy cost)', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const M = await import('../src/store-engine/lib/marginGuard.ts');
	const S = await import('../src/store-engine/lib/shipCountries.ts');
	const au = S.LIVE_COUNTRIES.find((c) => c.code === 'AU');
	const r = await form(E, { 'gods-dream-pb': 3 }, 'AU');
	assert.ok(r.form, JSON.stringify(r.body ?? ''));
	const t = totals(r.form);
	const cost = M.landedUnitCost('gods-dream-pb', au.landed_cost_usd, 'AU') * 3 * 1.1;
	const net = t.total / 100 - (t.total / 100) * M.STRIPE_INTL_PCT - M.STRIPE_FIXED_USD - cost;
	assert.notEqual(t.total, 4194, 'the accepted $41.94 is no longer what this cart costs');
	assert.ok(net >= 0, `AU net ${net.toFixed(2)} on paid ${t.total} vs taxed cost ${cost.toFixed(2)}`);
	assert.equal(M.costTaxFactor('AU'), 1.1);
});

test('every live country x every sold book: first-order checkout price covers fulfilment cost (tax-loaded) or is refused', async () => {
	const M = await import('../src/store-engine/lib/marginGuard.ts');
	const S = await import('../src/store-engine/lib/shipCountries.ts');
	const P = await import('../src/store-engine/lib/order-pricing.ts');
	const skus = (await import('../src/store-engine/data/book-skus.json', { with: { type: 'json' } })).default.skus;
	const bad = [];
	for (const c of S.LIVE_COUNTRIES) {
		if (c.code === 'US' || !c.landed_cost_usd) continue;
		for (const [slug, row] of Object.entries(skus)) {
			if (!row.list_cents || !P.BOOK_SKUS[slug] || /ebook|audio/.test(slug)) continue;
			for (const first of [true, false]) {
				const paid = M.chargedUnit(slug, row.list_cents, first ? 15 : 0, first, c);
				const net = M.netPerItemUsd(slug, paid, c, M.handlingFeeCents(slug, paid, c));
				if (net != null && net < -1e-9) bad.push(`${slug}->${c.code} ${first} ${net.toFixed(2)}`);
			}
		}
	}
	assert.deepEqual(bad.slice(0, 10), [], `${bad.length} combos below cost`);
});

test('US Bible order passes unchanged (guard touches books only)', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const r = await form(E, { 'moms-hb': 1 }, 'US');
	assert.ok(r.form, JSON.stringify(r.body ?? ''));
	assert.equal(r.form['discounts[0][promotion_code]'], 'promo_stub', 'US first-order coupon kept');
	assert.equal(totals(r.form).fee, 0);
});

test('unknown fulfilment cost for a product+country is refused (fail closed): God\'s Dream to AU with its cost data removed', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const M = await import('../src/store-engine/lib/marginGuard.ts');
	const S = await import('../src/store-engine/lib/shipCountries.ts');
	const au = S.LIVE_COUNTRIES.find((c) => c.code === 'AU');
	const savedLc = au.landed_cost_usd;
	const savedGrid = M.COST_MODEL.grid;
	const savedZones = M.COST_MODEL.zones;
	au.landed_cost_usd = { basis: 'MEASURED' }; // a live row with no cost for this book and no Bible bound
	M.COST_MODEL.grid = {};
	M.COST_MODEL.zones = {};
	try {
		const r = await form(E, { 'gods-dream-pb': 3 }, 'AU');
		assert.equal(r.form, undefined, 'no Stripe form for an unknown cost');
		assert.equal(r.status, 400);
		assert.equal(r.body.error, 'country_not_served');
	} finally {
		au.landed_cost_usd = savedLc;
		M.COST_MODEL.grid = savedGrid;
		M.COST_MODEL.zones = savedZones;
	}
});

test('US book with no measured US cost: refused only when Kevin turns US_REFUSE_UNMEASURED_BOOKS on (pending decision)', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json', { with: { type: 'json' } })).default.usd;
	assert.equal(costs['get-out-of-the-fast-pb'], undefined, 'fixture: still unmeasured');
	const r = await form(E, { 'get-out-of-the-fast-pb': 1 }, 'US');
	if (E.US_REFUSE_UNMEASURED_BOOKS) assert.equal(r.body?.error, 'country_not_served');
	else assert.ok(r.form, 'flag off: sells as before');
});

test('a measured US book whose cost exceeds even list price is refused, never sold at a loss', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json', { with: { type: 'json' } })).default.usd;
	const saved = costs['the-pyramid-principle-pb'];
	costs['the-pyramid-principle-pb'] = 100;
	try {
		const r = await form(E, { 'the-pyramid-principle-pb': 1 }, 'US');
		assert.equal(r.body?.error, 'country_not_served');
	} finally {
		costs['the-pyramid-principle-pb'] = saved;
	}
});

test('Maggio class: a measured US book whose 15% first-order price is under cost drops the coupon and sells at list', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json', { with: { type: 'json' } })).default.usd;
	const S = 'the-pyramid-principle-pb'; // list $18.99
	const saved = costs[S];
	costs[S] = 15.5 / 1.0825; // nets > 0 at list $18.99, < 0 at $16.14
	try {
		const r = await form(E, { [S]: 1 }, 'US', true);
		assert.ok(r.form, JSON.stringify(r.body ?? ''));
		assert.equal(r.form['discounts[0][promotion_code]'], undefined, 'coupon dropped');
		assert.equal(totals(r.form).total, 1899);
	} finally {
		costs[S] = saved;
	}
});

test('a measured US book still sells; its net after the charged price clears the tax-loaded cost', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json', { with: { type: 'json' } })).default.usd;
	const r = await form(E, { 'the-pyramid-principle-pb': 1 }, 'US');
	assert.ok(r.form, JSON.stringify(r.body ?? ''));
	const t = totals(r.form);
	assert.ok(E.usBookNet(t.total, costs['the-pyramid-principle-pb'] * 1.0825) >= 0, `paid ${t.total}`);
});
