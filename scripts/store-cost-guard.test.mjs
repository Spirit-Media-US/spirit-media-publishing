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
				// an SMP book abroad (1A, Kevin 2026-12-08): the ORDER clears 30% of what the buyer pays, its shipping line included
				if (M.paysOrderShipping(slug, c)) {
					for (const n of [1, 3]) {
						const plan = M.smpOrderPlan({ [slug]: n }, () => row.list_cents, first ? 15 : 0, first, c);
						const o = plan && M.orderNetUsd([{ slug, qty: n, unitCents: plan.units[slug] }], c, plan.shippingCents);
						if (o && o.net < M.MIN_PROFIT_PCT * o.total - 1e-9) bad.push(`${slug}x${n}->${c.code} ${first} ${o.net.toFixed(2)}/${o.total}`);
					}
					continue;
				}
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

// ---------------------------------------------------------------------------------------------------------------------
// 1A SMP ORDER SHIPPING (Kevin 2026-12-08: "1A 30% min and buyer pays for shipping. - except on FHB."). An SMP book
// shipped abroad carries ONE per-order "Shipping & handling" line sized so the order nets >= 30% (MIN_PROFIT_PCT) of what
// the buyer pays; that line never falls as copies are added (deploy 2026-12-08). FHB products (Bibles,
// beloved-identity-pb, who-am-i-*) and US orders are pinned to their pre-1A checkout lines.
const GODS = 'gods-dream-pb';
const PYR = 'the-pyramid-principle-pb';
const engine = () =>
	Promise.all([
		import('../src/store-engine/lib/storeEngine.ts'),
		import('../src/store-engine/lib/marginGuard.ts'),
		import('../src/store-engine/lib/shipCountries.ts'),
	]);
const deps1A = (first) => ({
	enabled: true,
	isFirstOrder: async () => first,
	firstOrderPromo: async () => 'promo_1',
	forwarderCoupon: async () => 'UA30',
});
async function form1A(E, counts, country, first) {
	const log = console.log;
	console.log = () => {};
	try {
		const r = await E.checkoutForm(
			{ counts, country, email: 'buyer@example.com', returnPath: '/print/' },
			'https://example.test/x',
			deps1A(first),
		);
		assert.ok(r.form, JSON.stringify(r.body ?? r));
		return r.form;
	} finally {
		console.log = log;
	}
}
const lines1A = (f) => {
	const out = [];
	for (let i = 0; f[`line_items[${i}][quantity]`]; i++)
		out.push([
			f[`line_items[${i}][price_data][product_data][name]`],
			Number(f[`line_items[${i}][price_data][unit_amount]`]),
			Number(f[`line_items[${i}][quantity]`]),
		]);
	return out;
};
const options1A = (f) => {
	const out = [];
	for (let i = 0; f[`shipping_options[${i}][shipping_rate_data][display_name]`]; i++)
		out.push([
			f[`shipping_options[${i}][shipping_rate_data][display_name]`],
			Number(f[`shipping_options[${i}][shipping_rate_data][fixed_amount][amount]`]),
		]);
	return out;
};
const shipLine1A = (f) => lines1A(f).filter(([n]) => n === 'Shipping & handling');
const netShare1A = (M, S, sku, qty, unitCents, shipCents, code) => {
	const n = M.orderNetUsd([{ slug: sku, qty, unitCents }], S.LIVE_COUNTRIES.find((c) => c.code === code), shipCents);
	return n.net / n.total;
};

test("1A: God's Dream PB to AU, 1/3/10 copies: units + ONE shipping line pinned, net >= 30% of the total", async () => {
	const [E, M, S] = await engine();
	// [qty, first, unit, shipping] at list $13.99 (US 30% list raise, Kevin 2026-12-08 "1B"): shipping is the same for first
	// and repeat orders; the first-order 15% applies only where the order still clears 30% (3 copies), else list
	for (const [qty, first, unit, ship] of [
		[1, false, 1399, 1599],
		[1, true, 1399, 1599],
		[3, false, 1399, 1599],
		[3, true, 1189, 1599],
		[10, false, 1399, 5699],
		[10, true, 1399, 5699],
	])
		{
			const f = await form1A(E, { [GODS]: qty }, 'AU', first);
			const l = lines1A(f);
			assert.deepEqual(l[0].slice(1), [unit, qty], `${qty} ${first}`);
			assert.deepEqual(shipLine1A(f), [['Shipping & handling', ship, 1]], `${qty} ${first}`);
			assert.equal(l.length, 2, 'no per-copy handling line on an SMP book abroad');
			assert.equal(f['metadata[shipping_cents]'], ship);
			assert.equal(options1A(f)[0][0], 'Standard shipping');
			const share = netShare1A(M, S, GODS, qty, unit, ship, 'AU');
			assert.ok(share >= 0.3 - 1e-9, `${qty} copies first=${first}: net ${(share * 100).toFixed(1)}% < 30%`);
		}
});

test('1A: SHIP_SAFETY is the Ian SPK-15163145 measurement (AUD 15.12 billed / 8.09 modelled); MIN_PROFIT_PCT is 30%', async () => {
	const [, M] = await engine();
	assert.equal(M.MIN_PROFIT_PCT, 0.3);
	assert.equal(M.SHIP_SAFETY, Math.round((15.12 / 8.09) * 100) / 100);
});

test("1A: shipping never falls as copies are added: God's Dream PB to AU, Pyramid PB to GB, q = 1..25, each >= 30%", async () => {
	const [E, M, S] = await engine();
	for (const [sku, code] of [
		[GODS, 'AU'],
		[PYR, 'GB'],
	])
		for (const kind of ['repeat', 'first']) {
			let prev = 0;
			for (let q = 1; q <= 25; q++) {
				const quote = E.shipQuote(code, { [sku]: q })[kind];
				assert.ok(quote.cents >= prev, `${sku} ${code} ${kind}: ${q} copies ship ${quote.cents} < ${q - 1} copies ${prev}`);
				prev = quote.cents;
				const share = netShare1A(M, S, sku, q, quote.units[sku], quote.cents, code);
				assert.ok(share >= 0.3 - 1e-9, `${sku} ${code} ${kind} x${q}: net ${(share * 100).toFixed(1)}%`);
			}
		}
});

test('1A: server quote == checkout shipping line (first and repeat, single and multi-SKU)', async () => {
	const [E] = await engine();
	for (const [counts, code] of [
		[{ [GODS]: 1 }, 'AU'],
		[{ [GODS]: 3 }, 'AU'],
		[{ [GODS]: 10 }, 'AU'],
		[{ [PYR]: 1 }, 'GB'],
		[{ [PYR]: 10 }, 'GB'],
		[{ [PYR]: 5 }, 'DE'],
		[{ [PYR]: 2, [GODS]: 3 }, 'FR'],
	])
		for (const first of [false, true]) {
			const q = E.shipQuote(code, counts)[first ? 'first' : 'repeat'];
			const f = await form1A(E, counts, code, first);
			assert.deepEqual(shipLine1A(f), [['Shipping & handling', q.cents, 1]], `${JSON.stringify(counts)} ${code} ${first}`);
			for (const [sku, unit] of Object.entries(q.units))
				assert.ok(
					lines1A(f).some(([, u, n]) => n === counts[sku] && u === unit),
					`${sku} unit ${unit} on the checkout`,
				);
		}
	assert.equal(E.shipQuote('US', { [GODS]: 1 }), null, 'no quote in the US');
	assert.equal(E.shipQuote('AU', { 'athletes-hb': 1 }), null, 'no quote for an FHB Bible');
});

test("1A: US cart unchanged: God's Dream PB x3 first order (15% promo code, free shipping)", async () => {
	const [E] = await engine();
	const f = await form1A(E, { [GODS]: 3 }, 'US', true);
	assert.deepEqual(lines1A(f).map((l) => l.slice(1)), [[1399, 3]]);
	assert.equal(f['discounts[0][promotion_code]'], 'promo_1');
	assert.deepEqual(options1A(f), [
		['Free shipping', 0],
		['Expedited delivery', 3499],
	]);
	assert.equal(f['metadata[shipping_cents]'], undefined);
});

test('1A: FHB Bible cart unchanged, US and AU (athletes-hb x2, first order)', async () => {
	const [E] = await engine();
	const us = await form1A(E, { 'athletes-hb': 2 }, 'US', true);
	assert.deepEqual(lines1A(us).map((l) => l.slice(1)), [[9999, 2]]);
	assert.equal(us['discounts[0][promotion_code]'], 'promo_1');
	assert.deepEqual(options1A(us).slice(0, 2), [
		['Free shipping', 0],
		['Expedited delivery', 2399],
	]);
	const au = await form1A(E, { 'athletes-hb': 2 }, 'AU', true);
	assert.deepEqual(lines1A(au).map((l) => l.slice(1)), [[8499, 2]]);
	assert.deepEqual(options1A(au).slice(0, 2), [
		['Free standard shipping', 0],
		['Expedited delivery', 2899],
	]);
	assert.equal(au['metadata[shipping_cents]'], undefined);
});

test('1A: beloved-identity-pb x3 to AU unchanged (per-copy International handling, free standard shipping)', async () => {
	const [E] = await engine();
	const f = await form1A(E, { 'beloved-identity-pb': 3 }, 'AU', true);
	assert.deepEqual(lines1A(f).map((l) => l.slice(1)), [
		[999, 3],
		[299, 3],
	]);
	assert.equal(lines1A(f)[1][0], 'International handling');
	assert.equal(options1A(f)[0][0], 'Free standard shipping');
});

test('1A: mixed FHB Bible + SMP book: the Bible keeps its own lines, the SMP book gets the ONE order shipping line', async () => {
	const [E] = await engine();
	// GB: the Athlete's PB has no per-copy fee to GB (nor before 1A); the SMP book's old per-copy 0.99 is gone
	const gb = await form1A(E, { 'athletes-pb': 1, [GODS]: 2 }, 'GB', true);
	const lg = lines1A(gb);
	assert.deepEqual(lg[0].slice(1), [6799, 1], 'Bible unit as before 1A');
	assert.ok(!lg.some(([n]) => n === 'International handling'));
	assert.deepEqual(shipLine1A(gb), [['Shipping & handling', E.shipQuote('GB', { [GODS]: 2 }).first.cents, 1]]);
	// DE: the Bible keeps its per-copy Import & handling 9.99 x1 exactly as before 1A; the SMP book's 5.99 x2 is replaced
	const de = await form1A(E, { 'athletes-pb': 1, [GODS]: 2 }, 'DE', true);
	const ld = lines1A(de);
	assert.deepEqual(ld[0].slice(1), [6799, 1]);
	assert.deepEqual(
		ld.filter(([n]) => n === 'Import & handling'),
		[['Import & handling', 999, 1]],
	);
	assert.deepEqual(shipLine1A(de), [['Shipping & handling', E.shipQuote('DE', { [GODS]: 2 }).first.cents, 1]]);
});
