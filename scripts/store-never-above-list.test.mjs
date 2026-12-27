// node --test scripts/store-never-above-list.test.mjs — SMP store engine fixes of 2026-11-28 (pmprint brief, Kevin L803
// accuracy): (1) a first-order discount never raises the total above list, and the order box shows the first-order fee
// Stripe charges; (3) AX (Ingram: no ship method) is off sale; (4) the Forever Changed eBook devices line.
// Engine-only: storeEngine.checkoutForm with stubbed deps (no network, no Stripe, no session). Build-gating (package.json).
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// NEVER ABOVE LIST (pmprint 2026-11-28, defects found by a read-only research worker, Kevin L803 accuracy). The handling fee
// is sized on the PAID price, so the first-order 15% could RAISE the total: Forever Changed PB to ES/ZA (and 116 more
// countries) was $16.14 + $2.99 "Import & handling" = $19.13 > $18.99 list, while the order box said -$2.85 and no fee.
// The engine now charges the lower of the two per line (marginGuard.chargedUnit), and the box shows the first-order fee.
const stubDeps = (first) => ({ enabled: true, isFirstOrder: async () => first, firstOrderPromo: async () => (first ? 'promo_stub' : null) });
async function engineTotal(E, sku, country, first) {
	const r = await E.checkoutForm({ counts: { [sku]: 1 }, country, email: 'buyer@example.com', returnPath: '/books/forever-changed/' }, 'https://engine.invalid/', stubDeps(first));
	assert.ok(r.form, `${sku} ${country}: ${JSON.stringify(r.body ?? '')}`);
	const f = r.form;
	let item = 0;
	let fee = 0;
	for (let i = 0; f[`line_items[${i}][quantity]`]; i++) {
		const amt = Number(f[`line_items[${i}][price_data][unit_amount]`]) * Number(f[`line_items[${i}][quantity]`]);
		if (/handling/i.test(f[`line_items[${i}][price_data][product_data][name]`])) fee += amt;
		else item += amt;
	}
	const coupon = f['discounts[0][promotion_code]'] ? Math.round(item * 0.15) : 0;
	return { item, fee, total: item - coupon + fee, offer: f['metadata[offer]'] };
}

test('never above list: a first order never costs more than a repeat order (FC PB ES/ZA, every live country, both FC formats)', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	// the reported case. Since 1A (Kevin 2026-12-08 "1A 30% min and buyer pays for shipping. - except on FHB.") FC, an
	// SMP book, ships abroad on ONE order shipping line sized to the 30% minimum; where that minimum binds the 15% would
	// only move money from the book line to the shipping line, so the order is charged list (never above list, per ORDER)
	for (const [sku, code] of [['forever-changed-pb', 'ES'], ['forever-changed-pb', 'ZA'], ['forever-changed-hb', 'ZA']]) {
		const first = await engineTotal(E, sku, code, true);
		const q = E.shipQuote(code, { [sku]: 1 });
		assert.deepEqual(first, { item: q.first.units[sku], fee: q.first.cents, total: q.first.units[sku] + q.first.cents, offer: 'none' }, `${sku} first order to ${code}`);
		assert.equal(q.first.units[sku], q.repeat.units[sku], `${sku} ${code}: 15% saves nothing at the 30% minimum: list`);
	}
	// FC is an SMP book: no first-order 15% anywhere (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books."; was 1614
	// with the coupon), so a US first order is list
	assert.deepEqual(await engineTotal(E, 'forever-changed-pb', 'US', true), { item: 1899, fee: 0, total: 1899, offer: 'none' }, 'US first order: list, no coupon');
	let n = 0;
	for (const c of LIVE_COUNTRIES)
		for (const sku of ['forever-changed-pb', 'forever-changed-hb']) {
			const r = await E.checkoutForm({ counts: { [sku]: 1 }, country: c.code, email: 'buyer@example.com' }, 'https://engine.invalid/', stubDeps(true));
			if (!r.form) continue; // a refused country is not a price
			const a = await engineTotal(E, sku, c.code, true);
			const b = await engineTotal(E, sku, c.code, false);
			assert.ok(a.total <= b.total, `${sku} ${c.code}: first ${a.total} <= repeat ${b.total}`);
			n++;
		}
	assert.ok(n > 400, `${n} country x format pairs checked`);
});

test('never above list, the rule itself: chargedUnit is the lower of discounted+fee and list+fee for every book x country', async () => {
	const mg = await import('../src/store-engine/lib/marginGuard.ts');
	const { BOOK_SKUS, FIRST_ORDER_PCT } = await import('../src/store-engine/lib/order-pricing.ts');
	const { LIVE_COUNTRIES } = await import('../src/store-engine/lib/shipCountries.ts');
	const reg = JSON.parse(fs.readFileSync(new URL('../src/store-engine/data/book-skus.json', import.meta.url), 'utf8')).skus;
	let capped = 0;
	for (const sku of Object.keys(BOOK_SKUS)) {
		const list = reg[sku]?.list_cents;
		if (!Number.isInteger(list)) continue;
		for (const c of LIVE_COUNTRIES) {
			if (c.code === 'US' || !c.landed_cost_usd) continue;
			const u = mg.chargedUnit(sku, list, FIRST_ORDER_PCT, true, c);
			const paid = u + mg.handlingFeeCents(sku, u, c);
			const atList = list + mg.handlingFeeCents(sku, list, c);
			assert.ok(paid <= atList, `${sku} ${c.code}: ${paid} <= ${atList}`);
			if (u === list) capped++;
		}
	}
	assert.ok(capped > 100, `the cap is exercised (${capped} book x country pairs charged list)`);
});

test('the FC order box shows the first-order price AND fee Stripe charges, per country (page = charge)', async () => {
	const E = await import('../src/store-engine/lib/storeEngine.ts');
	const f = new URL('../dist/books/forever-changed/index.html', import.meta.url);
	if (!fs.existsSync(f)) return; // runs after astro build
	const html = fs.readFileSync(f, 'utf8');
	const m = html.match(/<form id="order" class="bo-wrap" data-box[^>]*data-fees="([^"]+)"/);
	assert.ok(m, 'the order box carries its fee table');
	const cfg = JSON.parse(m[1].replace(/&#34;/g, '"').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
	assert.ok(cfg.first, 'a first-order table is on the page');
	// 1A (Kevin 2026-12-08): FC is an SMP book, so abroad the page carries NO fee for it (0) and lists it under `order`;
	// the box adds the SERVER's shipping quote (storeEngine.shipQuote), and page unit + quote = what Stripe charges
	assert.deepEqual(cfg.order, ['forever-changed-pb', 'forever-changed-hb'].filter((k) => k in cfg.list));
	assert.deepEqual(cfg.first.ES['forever-changed-pb'], [1899, 0], 'ES PB first order: list (15% saves nothing at the 30% minimum)');
	for (const code of ['ZA', 'ES', 'IE', 'GB', 'US', 'FR', 'IN', 'NZ'])
		for (const sku of ['forever-changed-pb', 'forever-changed-hb']) {
			const [u, fee] = cfg.first[code][sku];
			const q = E.shipQuote(code, { [sku]: 1 });
			if (code === 'US') assert.equal(q, null, 'US: no quote, nothing changes');
			else assert.equal(fee, 0, `${sku} ${code}: no per-copy fee on the page`);
			const first = await engineTotal(E, sku, code, true);
			assert.equal(u + fee + (q?.first.cents ?? 0), first.total, `${sku} ${code}: page first-order ${u}+${fee}+quote = charge ${first.total}`);
			assert.equal(fee + (q?.first.cents ?? 0), first.fee, `${sku} ${code}: page first-order shipping = Stripe line`);
			const repeat = await engineTotal(E, sku, code, false);
			assert.equal(cfg.list[sku] + (cfg.fee[code]?.[sku] ?? 0) + (q?.repeat.cents ?? 0), repeat.total, `${sku} ${code}: page repeat = charge`);
		}
	const msgs = html.match(/data-msgs="([^"]+)"/);
	assert.ok(msgs, 'the box carries its messages');
	assert.equal(JSON.parse(msgs[1].replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&')).saveFee, 'First order? At checkout: -{a}, {handling} {h}, total {t}', 'the box names the first-order fee');
});

// AX (Åland Islands): in the dropdown, but Ingram offers NO ship method (shipper desk rate-table no_method on every print
// site) so every order parked NO_METHOD. Removed from sale; buildLive refuses a no_method country without a forwarder.
test('AX is not sold: no_method countries never go live without a forwarder; ship-count copy follows the live list', async () => {
	const sc = await import('../src/store-engine/lib/shipCountries.ts');
	assert.ok(!sc.SHIP_CODES.includes('AX'), 'AX is not in the live list');
	const ax = sc.PENDING_COUNTRIES.find((p) => p.code === 'AX');
	assert.equal(ax?.no_method, true, 'the AX row records Ingram has no ship method');
	// FAILURE PATH: putting AX back on sale fails the build
	assert.throws(() => sc.buildLive([], sc.PENDING_COUNTRIES, [], sc.DELIVERY_ROUTES, ['AX']), /AX has no Ingram ship method/);
	assert.ok(sc.buildLive([], sc.PENDING_COUNTRIES, [], sc.DELIVERY_ROUTES, ['FI']).some((c) => c.code === 'FI'));
	for (const c of sc.LIVE_COUNTRIES) {
		const p = sc.PENDING_COUNTRIES.find((r) => r.code === c.code);
		assert.ok(!p?.no_method || p.forwarder, `${c.code}: no_method only with a forwarder route`);
	}
	// the hand-written llms files carry the live count, in the claimed form (Kevin 2026-12-20 L5355 "over 220")
	const { shipsCountText } = await import('../src/lib/shipsCount.ts');
	const claim = shipsCountText('en', sc.LIVE_COUNTRIES.length);
	for (const f of ['llms.txt', 'llms-full.txt']) {
		const t = fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
		assert.match(t, new RegExp(`free to ${claim} countries`), `${f}: ${claim} countries`);
	}
	const page = new URL('../dist/books/forever-changed/index.html', import.meta.url);
	if (fs.existsSync(page)) assert.doesNotMatch(fs.readFileSync(page, 'utf8'), /<option value="AX"/, 'AX not in the FC dropdown');
});

// FC eBook devices line (Kevin 2026-11-28 "2 yes"): Forever Changed's eBook row ONLY, exact words.
test('FC eBook row carries the Send to Kindle line, exactly, and no other book page does', async () => {
	const dist = new URL('../dist/books/', import.meta.url);
	if (!fs.existsSync(new URL('forever-changed/index.html', dist))) return; // runs after astro build
	const LINE = 'Reads on any device: open the EPUB in Apple Books (iPhone, iPad, Mac), upload it to Google Play Books (Android), copy it to a Kobo, Nook or other e-reader, or send it to your Kindle with Amazon’s free Send to Kindle (amazon.com/sendtokindle) — including in countries with no Kindle store.';
	const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&#39;|&#x27;/g, "'").replace(/’/g, "'");
	const fc = fs.readFileSync(new URL('forever-changed/index.html', dist), 'utf8');
	// Kevin 2026-12-24 L5621 (252): the eBook row is ONE line; the device text moved into a pop-up opened from it
	const seg = fc.match(/<div id="bo-ebook-devices"[^>]*popover[^>]*data-ebook-devices[^>]*>\s*<p[^>]*>([\s\S]*?)<\/p>/);
	assert.ok(seg, 'the devices text sits in the eBook row pop-up');
	assert.equal(text(seg[1]).trim(), LINE.replace(/’/g, "'"));
	assert.match(fc, /popovertarget="bo-ebook-devices"[^>]*>Which devices\?</, 'the one-line eBook row opens it');
	assert.ok(fc.indexOf('data-ebook-devices') > fc.indexOf('bo-row--ebook'), 'inside the eBook row');
	const others = fs.readdirSync(dist).filter((d) => d !== 'forever-changed' && fs.existsSync(new URL(`${d}/index.html`, dist)));
	for (const d of others) assert.doesNotMatch(fs.readFileSync(new URL(`${d}/index.html`, dist), 'utf8'), /data-ebook-devices|sendtokindle/, `${d}: no devices line`);
});

// ── FORWARDER ROUTES NEVER SAY "FREE STANDARD SHIPPING" (deploy-1 directive 2026-12-03 19:28Z) ──────────────────────
// The SMP box on PH said "Free standard shipping" above "Shipping & handling $30.99" and "-$30.00 Buyandship delivery
// credit". On a forwarder ship-to the server hands the form a `via` line (how it ships) and the box swaps its note and
// shipping choice for it; the Stripe shipping option is named from it too. The US keeps "Free standard shipping".
// Engine-only (stubbed deps, no network): checkoutForm only BUILDS the form.
test('forwarder ship-to (PH BAS_US, UA NP_US) never renders "Free standard shipping"; the US still does', async () => {
	const { shipToCredit, checkoutForm } = await import('../src/store-engine/lib/storeEngine.ts');
	const FREE = /free (standard )?shipping/i;
	const skus = ['the-pyramid-principle-pb', 'the-pyramid-principle-hb', 'moms-hb'];
	const form = async (code, deps) =>
		(await checkoutForm({ counts: { 'the-pyramid-principle-pb': 1 }, country: code, email: 'buyer@example.com' }, 'https://engine.invalid/', deps)).form;
	// PH has NO credit (Kevin 2026-12-03 "Ukhraine is in a war. PH is not"): empty name, no coupon
	for (const [code, name, credit, coupon] of [
		['PH', 'Buyandship', '', null],
		['UA', 'Nova Poshta', 'Nova Poshta delivery credit', 'NOVA_POSHTA_30'],
	]) {
		const c = shipToCredit(code, skus);
		assert.equal(c.via, `Shipped through ${name} to the receiver's US address`, code);
		assert.equal(c.name, credit, code);
		for (const k of ['via', 'label', 'notice']) assert.doesNotMatch(c[k], FREE, `${code} ${k}`);
		// Stripe: the shipping option is named for the route, never "Free standard shipping"
		const f = await form(code, { ...stubDeps(false), forwarderCoupon: async () => coupon });
		assert.ok(f, code);
		assert.equal(f['shipping_options[0][shipping_rate_data][display_name]'], c.via, code);
		for (const [k, v] of Object.entries(f)) assert.doesNotMatch(String(v), FREE, `${code} Stripe ${k}`);
	}
	// the US (and a non-forwarder country) has no forwarder answer, so the box keeps its own "Free standard shipping"
	for (const code of ['US', 'GB']) assert.equal(shipToCredit(code, skus), null, code);
	assert.equal((await form('US', stubDeps(false)))['shipping_options[0][shipping_rate_data][display_name]'], 'Free shipping');
	// an SMP book to GB pays its order's "Shipping & handling" line since 1A (Kevin 2026-12-08), so its Stripe shipping
	// option no longer says "Free"; the US keeps "Free shipping"
	assert.equal((await form('GB', stubDeps(false)))['shipping_options[0][shipping_rate_data][display_name]'], 'Standard shipping');
	// the box: its page note is "Free standard shipping" (US and every other country) and its script swaps the note and
	// the shipping choice for the server's `via` only on a forwarder ship-to, and puts the page's own words back otherwise
	const box = fs.readFileSync(new URL('../src/components/BookOrder.astro', import.meta.url), 'utf8');
	assert.match(box, /note: 'Free standard shipping · tax calculated at checkout'/);
	assert.match(box, /<summary data-choice data-ship-choice>\{shipLine\}<\/summary>/);
	assert.match(box, /const fwdNow = !eb && credit && credit\.country === \(sel\?\.value \?\? 'US'\) && credit\.via \? credit : null;/);
	assert.match(box, /fwdNow\.via,\s*fees > 0 \? `\$\{msgs\.handling/);
	assert.match(box, /: note\.dataset\.printNote;/);
	// follow-up (deploy-1 2026-12-03): the offer line above the box and the sentence inside the opened shipping choice go too
	assert.match(box, /<p class="bo-offer" data-ship-offer=\{slug\}>\{offerLine\}<\/p>/);
	assert.match(box, /<p data-ship-choice data-ship-stop>\{shipLine\}\.<\/p>/);
	assert.match(box, /\.\.\.form\.querySelectorAll<HTMLElement>\('\[data-ship-choice\]'\), \.\.\.offerEls\]/);
	assert.match(box, /\? `\$\{fwdNow\.via\}\$\{s\.hasAttribute\('data-ship-stop'\) \? '\.' : ''\}`\s*: s\.dataset\.orig;/);
	// no expedited option on the route (Stripe), and the SMP box carries no expedited note to hide
	assert.doesNotMatch(box, /expedit/i);
	for (const code of ['PH', 'UA']) {
		const f = await form(code, { ...stubDeps(false), forwarderCoupon: async () => 'C' });
		assert.ok(f && !Object.keys(f).some((k) => k.startsWith('shipping_options[1]')), `${code}: no expedited option`);
	}
});

// The box's script, run for real (no browser): BookOrder's inline <script> on the built page, in jsdom, with the store's
// answer stubbed. PH/UA: nothing near the box says "free standard shipping"; US and GB keep the page's own words.
test('dist + jsdom: SMP book box on PH/UA shows no "free standard shipping" near the box; US/GB unchanged', async (t) => {
	const page = new URL('../dist/books/the-pyramid-principle/index.html', import.meta.url);
	if (!fs.existsSync(page)) return t.skip('dist missing: run the build first');
	let JSDOM, build;
	try { ({ JSDOM } = await import('jsdom')); ({ build } = await import('esbuild')); } catch { return t.skip('jsdom/esbuild not installed'); }
	const html = fs.readFileSync(page, 'utf8');
	// the box's own script, from the component source (Astro bundles it to a hashed module the page loads)
	const src = fs.readFileSync(new URL('../src/components/BookOrder.astro', import.meta.url), 'utf8');
	const script = src.slice(src.lastIndexOf('<script>') + 8, src.lastIndexOf('</script>'));
	const js = (await build({ stdin: { contents: script, loader: 'ts' }, write: false, format: 'iife', platform: 'browser' })).outputFiles[0].text;
	const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ''), { runScripts: 'outside-only', url: 'https://spiritmediapublishing.com/books/the-pyramid-principle/' });
	const w = dom.window, d = w.document;
	const VIA = { PH: "Shipped through Buyandship to the receiver's US address", UA: "Shipped through Nova Poshta to the receiver's US address" };
	// the server's answers: UA with its $30 credit; PH with NONE (cents 0, empty label + name: Kevin 2026-12-03)
	const NAME = { PH: '', UA: 'Nova Poshta delivery credit' };
	const CENTS = { PH: 0, UA: 3000 };
	w.fetch = async (u, init) => {
		const b = JSON.parse(init.body);
		return { ok: true, json: async () => (b.shipToCredit ? { credit: VIA[b.country] ? { country: b.country, cents: CENTS[b.country], label: CENTS[b.country] ? `${NAME[b.country]}: -$30.00 (x)` : '', notice: 'n', via: VIA[b.country], name: NAME[b.country], eligible: b.skus } : null } : {}) };
	};
	w.eval(js);
	const form = d.querySelector('form[data-box]');
	const sel = form.querySelector('select[name=country]');
	const pick = async (c) => { sel.value = c; sel.dispatchEvent(new w.Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 20)); };
	const shown = (el) => { for (let e = el; e; e = e.parentElement) if (e.hidden) return false; return true; };
	const near = () => [form, ...d.querySelectorAll('[data-ship-offer]')].map((e) => [...e.querySelectorAll('*'), e].filter((x) => !x.children.length && shown(x)).map((x) => x.textContent).join(' | ')).join(' | ');
	for (const code of ['PH', 'UA']) {
		await pick(code);
		assert.doesNotMatch(near(), /free (standard )?shipping/i, `${code}: no free shipping near the box`);
		const note = form.querySelector('[data-note]').textContent;
		if (code === 'UA') assert.match(note, new RegExp(`^${VIA[code]} · Shipping & handling \\$\\d+\\.\\d\\d · ${NAME[code]} -\\$30\\.00 · tax calculated at checkout$`), code);
		else {
			// PH: how it ships, its (small) handling if any, tax: no credit line, nothing taken off, the word never shown
			assert.match(note, new RegExp(`^${VIA[code]}( · Shipping & handling \\$\\d+\\.\\d\\d)? · tax calculated at checkout$`), note);
			assert.doesNotMatch(near(), /credit/i, 'PH: no credit near the box');
			assert.equal(form.querySelector('[data-credit-line]')?.hidden ?? true, true, 'PH: credit line hidden');
		}
		assert.equal(d.querySelector('[data-ship-offer]').textContent, VIA[code], `${code}: offer line`);
	}
	for (const code of ['US', 'GB']) {
		await pick(code);
		assert.equal(form.querySelector('[data-note]').textContent, 'Free standard shipping · tax calculated at checkout', code);
		assert.match(d.querySelector('[data-ship-offer]').textContent, /ships to (?:over )?\d+ countries · free standard shipping in the US/i, `${code}: offer line unchanged`);
		assert.doesNotMatch(near(), /Buyandship|Nova Poshta/, `${code}: no route words`);
	}
});
