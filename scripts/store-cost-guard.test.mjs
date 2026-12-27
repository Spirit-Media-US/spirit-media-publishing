// node --test scripts/store-cost-guard.test.mjs — FULFILMENT-COST GUARD (Kevin 2026-12-07 L4139/L4168, Gregson AU: "We can
// not allow this to happen - EVER"). Engine-only: storeEngine.checkoutForm with stubbed deps (no network, no Stripe).
// (1) Gregson's cart (God's Dream PB x3 to AU, first order) is repriced so what he pays covers the fulfilment cost INCLUDING
// the 10% GST Ingram adds to AU orders (the shipper's own tax_factor); (2) a US Bible order is unchanged; (3) a book with
// no measured US cost is refused; (4) a US book whose 15% price is under cost drops the discount, never sells below cost.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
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
	const skus = (await import('../src/store-engine/data/book-skus.json')).default.skus;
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
	const costs = (await import('../src/store-engine/data/book-us-costs.json')).default.usd;
	assert.equal(costs['sms-ultimate-book-marketing-guide-pb'], undefined, 'fixture: still unmeasured');
	const r = await form(E, { 'sms-ultimate-book-marketing-guide-pb': 1 }, 'US');
	if (E.US_REFUSE_UNMEASURED_BOOKS) assert.equal(r.body?.error, 'country_not_served');
	else assert.ok(r.form, 'flag off: sells as before');
});

test('a measured US book whose cost exceeds even list price is refused, never sold at a loss', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const costs = (await import('../src/store-engine/data/book-us-costs.json')).default.usd;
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
	const costs = (await import('../src/store-engine/data/book-us-costs.json')).default.usd;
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
	const costs = (await import('../src/store-engine/data/book-us-costs.json')).default.usd;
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
	// and repeat orders; an SMP book never takes the first-order 15% (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP
	// books."; was: 3 copies first order at $11.89), so a first order is list like a repeat one
	for (const [qty, first, unit, ship] of [
		[1, false, 1399, 1599],
		[1, true, 1399, 1599],
		[3, false, 1399, 1599],
		[3, true, 1399, 1599],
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

test("1A: US cart: God's Dream PB x3 first order (NO 15% on an SMP book, free shipping)", async () => {
	const [E] = await engine();
	const f = await form1A(E, { [GODS]: 3 }, 'US', true);
	assert.deepEqual(lines1A(f).map((l) => l.slice(1)), [[1399, 3]]);
	// Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books." (was: the 15% promo code)
	assert.equal(f['discounts[0][promotion_code]'], undefined);
	assert.equal(f['metadata[offer]'], 'none');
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

// FIRST-ORDER 15% IS FHB ONLY (Kevin 2026-12-08 ~12:3xZ "15% off is FHB only. No 15% off SMP books."): an SMP book
// (book-skus.json owner_site 'smp') never takes it, any country, print or eBook; FHB products keep it exactly as before.
test('FHB-only 15%: SMP-only cart, first-order email, US and abroad: no promo, list units, offer none, no lookup', async () => {
	const [E] = await engine();
	for (const code of ['US', 'AU', 'GB', 'DE']) {
		let looked = false;
		const log = console.log;
		console.log = () => {};
		let r;
		try {
			r = await E.checkoutForm(
				{ counts: { [GODS]: 3, [PYR]: 1 }, country: code, email: 'new@buyer.co', returnPath: '/print/' },
				'https://example.test/x',
				{ ...deps1A(true), isFirstOrder: async () => ((looked = true), true) },
			);
		} finally {
			console.log = log;
		}
		assert.ok(r.form, `${code}: ${JSON.stringify(r.body ?? r)}`);
		const f = r.form;
		assert.equal(f['discounts[0][promotion_code]'], undefined, `${code}: no coupon`);
		assert.equal(f['metadata[offer]'], 'none', `${code}: offer none`);
		assert.equal(Number(f['metadata[pct_off]']), 0, `${code}: pct_off 0`);
		assert.equal(looked, false, `${code}: an SMP-only cart never looks the first order up`);
		const units = lines1A(f).filter(([n]) => n !== 'Shipping & handling');
		assert.deepEqual(units.map((l) => l.slice(1)).sort((x, y) => x[0] - y[0]), [[1399, 3], [1899, 1]], `${code}: list units`);
		if (code !== 'US') {
			const q = E.shipQuote(code, { [GODS]: 3, [PYR]: 1 });
			assert.deepEqual(q.first, q.repeat, `${code}: the first-order quote is the repeat quote`);
		}
	}
});

test('FHB-only 15%: mixed Bible + SMP book, first order: 15% on the Bible units only, SMP book at list, no coupon', async () => {
	const [E] = await engine();
	const bibleList = 7999; // athletes-pb list (the repeat order below proves it)
	const bibleFirst = 6799; // its first-order unit, as the 1A mixed-cart test pins it
	for (const code of ['US', 'GB']) {
		const f = await form1A(E, { 'athletes-pb': 1, [GODS]: 2 }, code, true);
		const l = lines1A(f);
		assert.deepEqual(l[0].slice(1), [bibleFirst, 1], `${code}: Bible at the first-order unit`);
		assert.deepEqual(l[1].slice(1), [1399, 2], `${code}: SMP book at list`);
		assert.equal(f['discounts[0][promotion_code]'], undefined, `${code}: no order-wide coupon (it would discount the book)`);
		assert.equal(f['metadata[offer]'], 'first_order');
		assert.match(f['line_items[0][price_data][product_data][description]'], /15% off your first order/);
	}
	// FAILURE PATH of the check: the same cart for a repeat buyer is list on both lines
	const rep = await form1A(E, { 'athletes-pb': 1, [GODS]: 2 }, 'US', false);
	assert.deepEqual(lines1A(rep).map((l) => l.slice(1)), [[bibleList, 1], [1399, 2]]);
	assert.equal(rep['metadata[offer]'], 'none');
});

test('FHB-only 15%: a Bible cart keeps the US coupon; Who Am I / Beloved Identity take NO first-order 15% (315, Kevin L5692)', async () => {
	const [E] = await engine();
	const us = await form1A(E, { 'athletes-hb': 2 }, 'US', true);
	assert.equal(us['discounts[0][promotion_code]'], 'promo_1', 'US Bible: the order-wide coupon as before');
	assert.deepEqual(lines1A(us).map((l) => l.slice(1)), [[9999, 2]]);
	assert.equal(us['metadata[offer]'], 'first_order');
	// 315 (2026-12-26): the first-order 15% is for FHB Bible editions only; a book of any owner stays at list
	const who = await form1A(E, { 'who-am-i-pb': 1 }, 'US', true);
	assert.equal(who['discounts[0][promotion_code]'], undefined, 'Who Am I: no first-order code');
	assert.notEqual(who['metadata[offer]'], 'first_order');
	const bi = await form1A(E, { 'beloved-identity-pb': 3 }, 'US', true);
	assert.equal(bi['discounts[0][promotion_code]'], undefined, 'Beloved Identity: no first-order code');
	assert.notEqual(bi['metadata[offer]'], 'first_order');
});

test('FHB-only 15%: no engine eBook takes the first-order 15%, SMP or FHB (315, Kevin L5692)', async () => {
	const [E] = await engine();
	const now = new Date('2030-01-01T00:00:00Z');
	const smp = Object.keys(E.EBOOK_SKUS).find((k) => E.EBOOK_SKUS[k].ownerSite === 'smp' && E.ebookOnSale(k, now));
	const fhb = Object.keys(E.EBOOK_SKUS).find((k) => E.EBOOK_SKUS[k].ownerSite !== 'smp' && E.ebookOnSale(k, now));
	assert.ok(smp && fhb, 'one SMP and one FHB eBook on sale');
	let looked = false;
	const a = await E.ebookCheckoutForm(
		{ counts: { [smp]: 1 }, email: 'new@buyer.co' },
		'https://example.test/x',
		{ ...deps1A(true), isFirstOrder: async () => ((looked = true), true) },
		now,
	);
	assert.equal(a.form['discounts[0][promotion_code]'], undefined, `${smp}: no coupon`);
	assert.equal(a.form['metadata[offer]'], 'none');
	assert.equal(a.form['metadata[pct_off]'], 0);
	assert.match(a.form['metadata[book_1]'], new RegExp(`unit_cents=${E.EBOOK_SKUS[smp].listCents}\\|`));
	assert.equal(looked, false, 'an SMP eBook never looks the first order up');
	let looked2 = false;
	const b = await E.ebookCheckoutForm(
		{ counts: { [fhb]: 1 }, email: 'new@buyer.co' },
		'https://example.test/x',
		{ ...deps1A(true), isFirstOrder: async () => ((looked2 = true), true) },
		now,
	);
	assert.equal(b.form['discounts[0][promotion_code]'], undefined, `${fhb}: an FHB book eBook is list price too`);
	assert.equal(b.form['metadata[offer]'], 'none');
	assert.match(b.form['metadata[book_1]'], new RegExp(`unit_cents=${E.EBOOK_SKUS[fhb].listCents}\\|`));
	assert.equal(looked2, false, 'no engine eBook looks the first order up');
});

test('ONE CHECKOUT (plan s8d #3): print + one eBook = the print form unchanged + one eBook line; desk sees only print', async () => {
	const [E] = await engine();
	const now = new Date('2030-01-01T00:00:00Z');
	const eb = Object.keys(E.EBOOK_SKUS).find((k) => E.EBOOK_SKUS[k].ownerSite === 'smp' && E.ebookOnSale(k, now));
	assert.ok(eb, 'an SMP eBook on sale');
	const quiet = async (fn) => {
		const log = console.log;
		console.log = () => {};
		try {
			return await fn();
		} finally {
			console.log = log;
		}
	};
	const pay = (counts, first = false) =>
		quiet(() =>
			E.mixedCheckoutForm(
				{ counts, country: 'US', email: 'buyer@example.com', returnPath: '/print/' },
				'https://example.test/x',
				deps1A(first),
				now,
			),
		);
	const printOnly = await form1A(E, { [GODS]: 2 }, 'US', false);
	const m = await pay({ [GODS]: 2, [eb]: 1 });
	assert.ok(m.form, JSON.stringify(m.body ?? m));
	const f = m.form;
	// the print part is exactly checkoutForm's: every print line + every non-eBook key identical
	const pl = lines1A(printOnly);
	const ml = lines1A(f);
	assert.deepEqual(ml.slice(0, pl.length), pl, 'print lines unchanged');
	assert.equal(ml.length, pl.length + 1, 'one more line');
	assert.deepEqual(ml.at(-1).slice(1), [E.EBOOK_SKUS[eb].listCents, 1], 'eBook at list, qty 1');
	assert.equal(f['metadata[kind]'], 'dvc_print', 'still a print order: the shipper desk ingests it');
	assert.equal(f['metadata[breakdown]'], printOnly['metadata[breakdown]'], 'breakdown = print SKUs only');
	assert.ok(!String(f['metadata[breakdown]']).includes(eb), 'the eBook never reaches the Ingram lines');
	assert.equal(f['metadata[ebook_sku]'], eb);
	assert.equal(Number(f['metadata[ebook_cents]']), E.EBOOK_SKUS[eb].listCents);
	const k = Number(f['metadata[book_lines]']);
	assert.equal(k, Number(printOnly['metadata[book_lines]'] ?? 0) + 1, 'one more author line');
	assert.match(f[`metadata[book_${k}]`], /format=eBook\|qty=1\|/);
	assert.equal(f.success_url, printOnly.success_url, 'lands on /order, which offers the download');
	assert.ok(Object.keys(f).filter((x) => x.startsWith('metadata[')).length <= 50);
	// refusals: two eBooks / two copies -> check out the eBook alone; not a mixed cart -> invalid
	const eb2 = Object.keys(E.EBOOK_SKUS).find((x) => x !== eb && E.ebookOnSale(x, now));
	if (eb2) assert.equal((await pay({ [GODS]: 1, [eb]: 1, [eb2]: 1 })).body.error, 'ebook_separate');
	assert.equal((await pay({ [GODS]: 1, [eb]: 2 })).body.error, 'ebook_separate');
	assert.equal((await pay({ [eb]: 1 })).body.error, 'invalid_selection');
	assert.equal((await pay({ [GODS]: 1 })).body.error, 'invalid_selection');
	// an order-wide discount (the first-order code on a Bible) would also cut the eBook: refused, never silently discounted
	const bible = await pay({ 'athletes-hb': 1, [eb]: 1 }, true);
	assert.equal(bible.body?.error, 'ebook_separate', JSON.stringify(bible.body ?? 'form'));
	// 315 (2026-12-26): an FHB BOOK takes no first-order 15%, so book + eBook is one checkout at list, no code
	const fhbBook = await pay({ 'who-am-i-pb': 1, [eb]: 1 }, true);
	assert.ok(fhbBook.form, JSON.stringify(fhbBook.body ?? 'form'));
	assert.equal(fhbBook.form['discounts[0][promotion_code]'], undefined);
});

test('INGRAM-SUPPLIED titles (Kevin 2026-12-19): net = paid - card - (wholesale + fees + shipping), NO tax, NO 30%; Buy only when discount >= 20% AND net > 0; NOT live', async () => {
	const [, M] = await engine();
	const live = { ...M.SUPPLIER_CONFIG, live: true };
	// SWITCHED ON 2026-12-27 (Kevin L5742, deploy switch-on word 18:14Z): live; a switched-off config still never Buys
	assert.equal(M.SUPPLIER_CONFIG.live, true);
	const off = { ...M.SUPPLIER_CONFIG, live: false };
	// the minimum retailer discount is a named value: Kevin 2026-12-19 02:12Z (L5183) "Let's set 20% as the lowest"
	assert.equal(M.SUPPLIER_MIN_DISCOUNT, 0.2);
	const rich = { isbn: '9780000000001', listCents: 3000, wholesaleUsd: 10 };
	assert.equal(M.supplierBuyable(rich, 'US', off), false, 'not live = never Buy');
	// US, 1 copy of a $30 book, wholesale $10: the buyer pays the store's CURRENT shipping, $3.99 under $35 (L5648, no new
	// charge): total 33.99; card 2.9% + 0.30; cost 10 + 0.65 fee + 8.40 Ground Residential = 19.05 (no tax); net 13.65
	const r = M.supplierOrderNet(rich, 1, 'US', live);
	assert.equal(r.ok, true);
	assert.equal(r.shippingCents, 399);
	assert.equal(r.total, 33.99);
	assert.equal(r.cost, 19.05);
	assert.equal(r.net, 13.65);
	assert.equal(M.supplierBuyable(rich, 'US', live), true);
	// the usual 40% (wholesale $18) on a $30 book: cost 18 + 0.65 + 8.40 = 27.05; net 33.99 - 1.29 - 27.05 = 5.65
	const std = M.supplierOrderNet({ isbn: '9780000000002', listCents: 3000, wholesaleUsd: 18 }, 1, 'US', live);
	assert.equal(std.ok, true);
	assert.equal(std.cost, 27.05);
	assert.equal(std.net, 5.65);
	// 20% MINIMUM DISCOUNT (L5183), Ingram shipping/fee zeroed so only the discount decides:
	const free = { ...live, dropShipFeeUsd: 0, itemFeeUsd: 0, ratesUsd: { US: { first: 0, each: 0 } } };
	// $24.03 on $30 = 19.9% off: it would make money (net 8.67) but is under 20% -> NO Buy
	const u = M.supplierOrderNet({ isbn: '9780000000007', listCents: 3000, wholesaleUsd: 24.03 }, 1, 'US', free);
	assert.equal(u.net, 8.67);
	assert.equal(u.ok, false);
	assert.equal(u.reason, 'under_discount');
	assert.equal(M.supplierBuyable({ isbn: '9780000000007', listCents: 3000, wholesaleUsd: 24.03 }, 'US', free), false, '19.9% off is NOT buyable');
	// exactly 20% off ($24.00 on $30) is the lowest that may Buy
	assert.equal(M.supplierBuyable({ isbn: '9780000000008', listCents: 3000, wholesaleUsd: 24 }, 'US', free), true, '20% off is buyable');
	// 20% off on $10: 13.99 - 0.71 - (8 + 0.65 + 8.40) = -3.77 -> loses money, NO Buy
	const lm = M.supplierOrderNet({ isbn: '9780000000009', listCents: 1000, wholesaleUsd: 8 }, 1, 'US', live);
	assert.equal(lm.net, -3.77);
	assert.equal(lm.reason, 'loses_money');
	// FAILURE PATH: a short-discount title (wholesale $27 on $30, 10% off) is refused on the discount
	const loser = { isbn: '9780000000004', listCents: 3000, wholesaleUsd: 27 };
	assert.equal(M.supplierOrderNet(loser, 1, 'US', live).reason, 'under_discount');
	assert.equal(M.supplierBuyable(loser, 'US', live), false, 'a short-discount title is NOT buyable');
	// net exactly 0 is not > 0 ($35 ships free; no minimum discount, fee 0: 35 - 1.315 - (33.37 + 0.315) = 0)
	const even = { isbn: '9780000000005', listCents: 3500, wholesaleUsd: 33.37 };
	const evenCfg = { ...free, minDiscount: 0, ratesUsd: { US: { first: 0.315, each: 0 } } };
	assert.ok(Math.abs(M.supplierOrderNet(even, 1, 'US', evenCfg).net) < 1e-9);
	assert.equal(M.supplierOrderNet(even, 1, 'US', evenCfg).ok, false, 'net = 0 is not buyable');
	// no wholesale cost from the feed: never a flat-discount guess, NOT buyable
	assert.equal(M.supplierOrderNet({ isbn: '9780000000006', listCents: 3000 }, 1, 'US', live).reason, 'no_cost');
	assert.equal(M.supplierBuyable({ isbn: '9780000000006', listCents: 3000, wholesaleUsd: null }, 'US', live), false);
	// a bad offer = refuse
	assert.equal(M.supplierOrderNet(rich, 0, 'US', live).reason, 'bad_offer');
	assert.equal(M.supplierOrderNet({ ...rich, listCents: 29.5 }, 1, 'US', live).reason, 'bad_offer');
	// EVERY quantity 1..9: one copy makes money but further copies lose -> a 5-copy order would lose -> no Buy
	const perCopy = { live: true, dropShipFeeUsd: 0, ratesUsd: { US: { first: 0, each: 12 } } };
	const w20 = { isbn: '9780000000003', listCents: 3000, wholesaleUsd: 20 };
	assert.equal(M.SUPPLIER_MAX_QTY, 9);
	assert.equal(M.supplierOrderNet(w20, 1, 'US', perCopy).ok, true, 'one copy ok');
	assert.equal(M.supplierOrderNet(w20, 4, 'US', perCopy).ok, true, 'four copies ok');
	assert.equal(M.supplierOrderNet(w20, 5, 'US', perCopy).ok, false, 'five copies lose money');
	assert.equal(M.supplierBuyable(w20, 'US', perCopy), false, 'so Buy is not shown');
	assert.equal(M.supplierBuyable({ ...w20, wholesaleUsd: 18 }, 'US', perCopy), true, 'every qty 1..9 makes money at $18');
});

test('INGRAM DIRECT TO HOME real cost (TBL Buy Now, brief 2026-12-24 ADDED item 1): $0.65/item (caps $4 per title, $20 per shipment) + tracked shipping; one US copy = $9.05', async () => {
	const [, M, S] = await engine();
	const C = M.SUPPLIER_CONFIG;
	assert.equal(C.live, true, 'switched on 2026-12-27 (Kevin L5742, deploy 18:14Z)');
	assert.equal(C.dropShipFeeUsd, 0, 'no per-order fee on DTH');
	// one US copy: fee 0.65 + Ground Residential 8.40 = 9.05 (the placeholder said 2.00 + 4.00 = 6.00)
	assert.equal(M.supplierFeeUsd(1) + C.ratesUsd.US.first, 9.05);
	// fee caps: 6 copies 3.90, 7+ copies capped at 4.00 (same title); shipment cap 20.00
	assert.deepEqual([1, 6, 7, 40].map((n) => M.supplierFeeUsd(n)), [0.65, 3.9, 4, 4]);
	assert.equal(M.supplierFeeUsd(40, { ...C, titleFeeCapUsd: undefined }), 20, 'shipment cap');
	// US = Ground Residential, tracked; never Economy / Media Mail anywhere
	assert.equal(C.ratesUsd.US.service, 'Ground Residential (tracked)');
	assert.doesNotMatch(JSON.stringify([C.ratesUsd, C.intlDefault]), /Economy|Media Mail/);
	// the 6 countries International Mail can track say so
	for (const cc of ['CA', 'AU', 'NZ', 'MX', 'GB', 'JP']) assert.match(C.ratesUsd[cc].service, /tracked/, `${cc} is tracked`);
	// SAME countries as every other print book (Kevin 21:12Z L5648, no country block): every live ship-to country has an
	// Ingram rate AND a buyer charge
	for (const c of S.LIVE_COUNTRIES) {
		assert.ok(M.supplierRate(c.code), `${c.code} has an Ingram rate`);
		assert.notEqual(M.supplierShippingCents({ isbn: 'x', listCents: 1000 }, 1, c.code), null, `${c.code} served`);
	}
	assert.equal(M.supplierShippingCents({ isbn: 'x', listCents: 1000 }, 1, 'XX'), null, 'not a ship-to country = refused');
	assert.ok(C.dailyOrderCap > 0, 'a proposed daily cap exists (Kevin sets the number)');
	assert.equal('buyerPaysShipping' in C, false, 'no separate buyer shipping rule (L5648)');
});

test('BUYER SHIPPING (pmsmp correction 21:36Z, L4312 1A): US unchanged ($3.99 under $35, free at $35+); abroad ONE buyer-paid line at Ingram DTH cost (the 1A arithmetic), 30% line reported, never free', async () => {
	const [, M, S] = await engine();
	const live = { ...M.SUPPLIER_CONFIG, live: true };
	const o = (listCents, wholesaleUsd) => ({ isbn: '9780000000001', listCents, wholesaleUsd });
	// US: the exact TBL base rule (the same function the checkout uses), both sides of $35.00; no upgrade, no 30% line
	assert.deepEqual([3499, 3500, 9000].map((c) => M.supplierShippingCents(o(c, 1), 1, 'us')), [399, 0, 0]);
	assert.equal(M.supplierShippingCents(o(3499, 1), 1, 'US'), S.baseShippingCents(S.TBL_BASE_SHIPPING, 'US', 3499));
	assert.equal(M.supplierShipLine(o(2000, 12), 1, 'US', 'upgrade'), null, 'no upgrade in the US');
	assert.equal(M.supplierShipLine(o(2000, 12), 1, 'US').at30Cents, null);
	assert.deepEqual(M.supplierServices('US'), ['standard']);
	assert.equal(M.supplierOrderNet(o(2000, 12), 1, 'US', live).shippingCents, 399);
	assert.equal(M.supplierOrderNet(o(2000, 12), 2, 'US', live).shippingCents, 0);
	// Kevin's example: free shipping at $35+ at the 20% minimum discount LOSES money in the US (35 - 1.32 - 37.05)
	const k = M.supplierOrderNet(o(3500, 28), 1, 'US', live);
	assert.deepEqual([k.shippingCents, k.net, k.reason], [0, -3.36, 'loses_money']);
	// ABROAD: standard = International Mail $15.00 + $10.50 each + $0.65 an item, up to x.99 (the 1A rounding)
	const ca = M.supplierShipLine(o(2000, 12), 1, 'CA');
	assert.deepEqual([ca.cents, ca.costUsd, ca.service, ca.tracked], [1599, 15.65, 'standard', true]);
	const de3 = M.supplierShipLine(o(2000, 12), 3, 'DE');
	assert.deepEqual([de3.cents, de3.costUsd, de3.tracked], [3799, 37.95, false], '15 + 2 x 10.50 + 3 x 0.65');
	// upgrade = Courier Express $29.00 + $9.50 + the item fee, tracked everywhere abroad
	const up = M.supplierShipLine(o(2000, 12), 2, 'KE', 'upgrade');
	assert.deepEqual([up.cents, up.costUsd, up.tracked], [3999, 39.8, true]);
	assert.deepEqual(M.supplierServices('DE'), ['standard', 'upgrade']);
	// it IS the 1A arithmetic: atCost = the pass-through, at30 = what lifts net to 30% of the total after the intl card fee
	const L = M.shippingLinesCents(12 + 15.65, 15.65, 20);
	assert.equal(Math.round(L.atCost), 1565);
	assert.equal(M.supplierShipLine(o(2000, 12), 1, 'GB').at30Cents, Math.ceil((L.at30 - 99) / 100) * 100 + 99);
	// the 30% line is REPORTED, never charged: charge stays the cost line
	assert.ok(M.supplierShipLine(o(2000, 12), 1, 'GB').at30Cents > 1599);
	assert.equal(M.supplierOrderNet(o(2000, 12), 1, 'GB', live).shippingCents, 1599);
	// no wholesale = no 30% line (cannot be computed), the charge is still known
	assert.equal(M.supplierShipLine(o(2000, null), 1, 'GB').at30Cents, null);
	// NEVER FREE ABROAD and never less for more: every non-US live country charges > 0, rising with copies
	for (const c of S.LIVE_COUNTRIES.filter((x) => x.code !== 'US')) {
		const a = [1, 2, 3].map((n) => M.supplierShippingCents(o(4000, 24), n, c.code));
		assert.ok(a[0] > 0 && a[1] > a[0] && a[2] > a[1], `${c.code} ${a}`);
	}
	// the $30 / 40% book to CA that LOST 5.27 under free shipping now nets 10.02 (paying 15.99)
	assert.equal(M.supplierOrderNet(o(3000, 18), 1, 'CA', live).net, 10.02);
	// BOTH SIDES OF BREAK-EVEN abroad at the 20% floor (net = list + 15.99 - 4.4% card - 0.30 - wholesale - 15.65):
	// a $4.00 book (wholesale 3.20) loses 0.04; a $5.00 book (4.00) makes 0.12
	const lose = M.supplierOrderNet(o(400, 3.2), 1, 'DE', live);
	const win = M.supplierOrderNet(o(500, 4), 1, 'DE', live);
	assert.deepEqual([lose.ok, lose.net, lose.reason], [false, -0.04, 'loses_money']);
	assert.deepEqual([win.ok, win.net], [true, 0.12]);
	// the upgrade is checked too: the $5.00 book makes money on International Mail but loses on Courier (the card fee on
	// a $29.99 line), so no Buy; a $9.99 / 40% book makes money on both
	assert.equal(M.supplierOrderNet(o(500, 4), 1, 'DE', live, 'upgrade').ok, false);
	assert.equal(M.supplierBuyable(o(500, 4), 'DE', live), false);
	assert.equal(M.supplierBuyable(o(999, 5.994), 'DE', live), true);
	// FHB untouched: the SMP 1A line for an SMP book still charges max(cost, 30%) exactly as before (paysOrderShipping)
	assert.equal(M.paysOrderShipping('beloved-identity-pb', { code: 'DE' }), false, 'FHB product: no order line');
});

test('MARGIN FLAG (Buy Now Stage C): every title x country that loses money or nets under $3 is FLAGGED, both sides of each line; flags never change a charge', async () => {
	const [, M, S] = await engine();
	const o = (listCents, wholesaleUsd) => ({ isbn: '9780000000001', listCents, wholesaleUsd });
	assert.equal(M.SUPPLIER_FLAG_NET_USD, 3);
	// US, 40% off, one copy paying $3.99: $22.50 nets 2.87 (under_3), $23.00 nets 3.06 (no flag)
	assert.deepEqual(
		[M.supplierMarginFlag(o(2250, 13.5)).flag, M.supplierMarginFlag(o(2250, 13.5)).net],
		['under_3', 2.87],
	);
	assert.deepEqual([M.supplierMarginFlag(o(2300, 13.8)).flag, M.supplierMarginFlag(o(2300, 13.8)).net], [null, 3.06]);
	// the loss line: $14.50 loses (loss), $15.00 just makes money (under_3)
	assert.equal(M.supplierMarginFlag(o(1450, 8.7)).flag, 'loss');
	assert.equal(M.supplierMarginFlag(o(1500, 9)).flag, 'under_3');
	// Kevin's example ($35+ ships free at the 20% minimum) is a LOSS flag
	assert.deepEqual(
		[M.supplierMarginFlag(o(3500, 28)).flag, M.supplierMarginFlag(o(3500, 28)).shippingCents],
		['loss', 0],
	);
	// the worst of 1 copy and the first free-shipping count is reported: $30 at 22% off makes money alone (paying 3.99,
	// net 0.25) but 2 copies ($60) ship free and lose 0.04
	const n1 = M.supplierOrderNet(o(3000, 23.4), 1, 'US', { ...M.SUPPLIER_CONFIG, live: true });
	assert.equal(n1.ok, true);
	const two = M.supplierMarginFlag(o(3000, 23.4));
	assert.deepEqual([two.qty, two.flag, two.net, two.shippingCents], [2, 'loss', -0.04, 0]);
	// no wholesale cost = flagged as a loss (cannot be shown to make money)
	assert.equal(M.supplierMarginFlag({ isbn: '9780000000001', listCents: 2000 }).flag, 'loss');
	// supplierFlags walks the ONE Ship-to list: with the buyer paying Ingram's cost abroad a $30 / 40% book is flagged
	// nowhere; a $9.99 / 40% book is flagged everywhere (US loss, abroad under $3)
	assert.equal(M.supplierFlags(o(3000, 18)).length, 0);
	const fl = M.supplierFlags(o(999, 5.994));
	assert.equal(fl.length, S.LIVE_COUNTRIES.length);
	assert.equal(fl.find((f) => f.country === 'US').flag, 'loss');
	const de = fl.find((f) => f.country === 'DE');
	assert.deepEqual([de.flag, de.service], ['under_3', 'upgrade'], 'the worse service (Courier) is reported');
	// a flag never alters the charge: the US still pays the base rule's 3.99 on a flagged title
	assert.equal(M.supplierShippingCents(o(2250, 13.5), 1, 'US'), 399);
});

test('BASE SHIPPING RULE (TBL, Kevin 2026-12-19 + L5560 222-10): free at $35.00 and over, US $3.99 under it; an unruled country = no change', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const S = await import('../src/store-engine/lib/shipCountries.ts');
	const o0 = 'shipping_options[0][shipping_rate_data]';
	const run = (counts, country, rule) =>
		E.checkoutForm({ counts, country, returnPath: '/bookstore/' }, 'https://engine.invalid/', { ...stubDeps(false), ...(rule ? { baseShipping: rule } : {}) });
	// the live rule: threshold $35.00 INCLUSIVE, US buyer pays $3.99 under it; no other country ruled -> untouched
	assert.equal(S.TBL_BASE_SHIPPING.smpPaysFromCents, 3500);
	assert.deepEqual(S.TBL_BASE_SHIPPING.buyerBaseCents, { US: 399 });
	for (const [counts, cc] of [[{ 'gods-dream-pb': 1 }, 'AU']]) {
		const a = await run(counts, cc);
		const b = await run(counts, cc, S.TBL_BASE_SHIPPING);
		assert.deepEqual(b, a, `${JSON.stringify(counts)} ${cc}: unruled country changes nothing`);
	}
	const live1 = (await run({ 'gods-dream-pb': 1 }, 'US', S.TBL_BASE_SHIPPING)).form;
	assert.equal(live1[`${o0}[fixed_amount][amount]`], 399, 'live rule: one $13.99 book in the US pays $3.99');
	const live3 = (await run({ 'gods-dream-pb': 3 }, 'US', S.TBL_BASE_SHIPPING)).form;
	assert.equal(live3[`${o0}[fixed_amount][amount]`], 0, 'live rule: $41.97 ships free');
	// with a TEST rate (499 is a test value): $13.99 x2 = $27.98 < $35 -> the buyer pays base shipping
	const rule = { smpPaysFromCents: 3500, buyerBaseCents: { US: 499 } };
	const under = (await run({ 'gods-dream-pb': 2 }, 'US', rule)).form;
	assert.equal(under[`${o0}[fixed_amount][amount]`], 499);
	assert.match(under[`${o0}[display_name]`], /^Standard shipping/);
	assert.equal(under['metadata[base_shipping_cents]'], 499);
	for (const [k, v] of Object.entries(under)) if (k.endsWith('[description]')) assert.doesNotMatch(String(v), /free shipping/i, k);
	// $13.99 x3 = $41.97 > $35 -> SMP pays base shipping
	const over = (await run({ 'gods-dream-pb': 3 }, 'US', rule)).form;
	assert.equal(over[`${o0}[fixed_amount][amount]`], 0);
	assert.match(over[`${o0}[display_name]`], /^Free standard shipping/);
	// the faster option stays the buyer's: identical with and without the rule
	const plain = (await run({ 'gods-dream-pb': 2 }, 'US')).form;
	for (const k of Object.keys(plain)) if (k.startsWith('shipping_options[1]')) assert.equal(under[k], plain[k], k);
	// INCLUSIVE "$35+": a subtotal EQUAL to the threshold ships free (threshold set to the cart's own $27.98); 1 cent under pays
	const equal = (await run({ 'gods-dream-pb': 2 }, 'US', { ...rule, smpPaysFromCents: 2798 })).form;
	assert.equal(equal[`${o0}[fixed_amount][amount]`], 0, 'exactly the threshold = free');
	const below = (await run({ 'gods-dream-pb': 2 }, 'US', { ...rule, smpPaysFromCents: 2799 })).form;
	assert.equal(below[`${o0}[fixed_amount][amount]`], 499, '1 cent under the threshold = buyer pays');
	// a country with no ruled rate is untouched; the rule never rides the buyer's payload
	assert.deepEqual(await run({ 'gods-dream-pb': 1 }, 'AU', rule), await run({ 'gods-dream-pb': 1 }, 'AU'));
	const injected = (await E.checkoutForm({ counts: { 'gods-dream-pb': 2 }, country: 'US', returnPath: '/bookstore/', baseShipping: rule }, 'https://engine.invalid/', stubDeps(false))).form;
	assert.equal(injected[`${o0}[fixed_amount][amount]`], plain[`${o0}[fixed_amount][amount]`]);
	assert.equal(S.baseShippingCents(rule, 'us', 3501), 0);
	assert.equal(S.baseShippingCents(rule, 'US', 3500), 0, '$35.00 exactly = free');
	assert.equal(S.baseShippingCents(rule, 'US', 3499), 499);
	assert.equal(S.baseShippingCents(rule, 'GB', 100), null);
});

test('DELIVERY ESTIMATE (plan s8d #1): US paperback 8-12, hardcover 14-17 business days (measured print time); Stripe = page', async () => {
	const [E, , S] = await engine();
	assert.deepEqual(S.deliveryEstimate('US', false), [8, 12]);
	assert.deepEqual(S.deliveryEstimate('US', true), [14, 17]);
	assert.equal(S.deliveryEstimate('XX', true), null);
	const k = (m) => `shipping_options[0][shipping_rate_data][delivery_estimate][${m}][value]`;
	const f = await form1A(E, { 'the-pyramid-principle-hb': 1 }, 'US', false);
	assert.deepEqual([f[k('minimum')], f[k('maximum')]], S.deliveryEstimate('US', true), 'SMP hardcover: Stripe = page');
	const p = await form1A(E, { [GODS]: 1 }, 'US', false);
	assert.deepEqual([p[k('minimum')], p[k('maximum')]], S.deliveryEstimate('US', false), 'paperback unchanged');
});
