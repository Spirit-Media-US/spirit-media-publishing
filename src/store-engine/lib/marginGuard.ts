// MARGIN FLOOR AT CHECKOUT (unit 2jz) + INTERNATIONAL HANDLING (unit 2kj).
//
// Kevin 2026-11-08: "I also do not want us to pay to send people bibles. We need to make a profit
// off each sale not go upside down." and, same day, ruling 1A: ONE worldwide price, the 15%
// first-order discount for EVERYONE, free standard shipping, and a per-COPY "International
// handling" fee per country so that every copy nets at least $20 ($10 in the far band) after the
// discount and Stripe's fee. The fee is SIZED, not guessed:
//
//   net per copy = (paid + fee) - (4.4% x (paid + fee) + $0.30 Stripe) - landed cost - EU duty
//   fee          = smallest x.99 that makes net >= floor; 0 where the floor is already met
//
// `paid` is the unit price actually charged (after the discount that applies), so a repeat buyer
// without the 15% gets the fee computed on the undiscounted price and the floor holds either way.
// The landed cost comes from the ONE country list (src/data/ship-countries.json, `landed_cost_usd`);
// EU countries add the EUR 3 per-item customs duty on books (Council Regulation 2026/382).
// US is outside the guard: it ships free inside the unit price and shows no fee.
//
// The margin check below stays as the BACKSTOP: a discount is dropped for an order whenever the
// order, fee included, would net under the floor, and a destination with no landed cost fails
// closed. The sale is never made below floor.
//
// Pure functions, no I/O: functions/dvc-checkout.ts calls them, scripts/margin-guard.test.mjs
// exercises them (with injected rows, because pending countries are never read by checkout).
import raw from '../data/ship-countries.json';
import {
	BOOK_SKUS,
	bindingFor,
	FIRST_ORDER_PCT,
	feeKey,
	type IntlRow,
	isHardbackRow,
	paidUnit,
	unitAfter,
	volumesFor,
} from './order-pricing.ts';
import {
	baseShippingCents,
	type Forwarder,
	forwarderCreditCents,
	LIVE_COUNTRIES,
	offerShippingDetails,
	type ShipCountry,
	TBL_BASE_SHIPPING,
} from './shipCountries.ts';

export { bindingFor, volumesFor };

/** Floor for expected net per copy, USD (Kevin 2026-11-08 "1A": $20 minimum profit per book; was $13). Kevin may change it; it is the only place it lives. */
export const MIN_NET_USD = 20.0;
/** Floor in the far band (Africa, Middle East, Asia-Pacific but AU) where freight is dearest (Kevin 2026-11-08, 1A: $10). */
export const MIN_NET_FAR_USD = 10.0;
export const STRIPE_INTL_PCT = 0.044;
export const STRIPE_FIXED_USD = 0.3;

/** FULFILMENT-COST TAX LOAD (Kevin 2026-12-07 L4139/L4168, Gregson AU): the tax Ingram adds to OUR order, per ship country,
 *  from the SAME table the shipper uses (projects/shipper-desk/rate-table.json tax_factor: AU 10% GST, US sales tax). The
 *  measured landed costs here exclude tax, so without this the break-even book floor sold every AU book ~10% under cost. */
export const COST_TAX_FACTOR: Readonly<Record<string, number>> = { US: 1.0825, AU: 1.1 };
export const costTaxFactor = (code?: string): number =>
	COST_TAX_FACTOR[String(code ?? '').toUpperCase()] ?? 1;

/** EU member states (the EUR 3 per-item customs duty applies to books shipped to them). NO, CH, GB are not. */
export const EU_CODES: readonly string[] = [
	'AT',
	'BE',
	'BG',
	'HR',
	'CY',
	'CZ',
	'DK',
	'EE',
	'FI',
	'FR',
	'DE',
	'GR',
	'HU',
	'IE',
	'IT',
	'LV',
	'LT',
	'LU',
	'MT',
	'NL',
	'PL',
	'PT',
	'RO',
	'SK',
	'SI',
	'ES',
	'SE',
];
/** EU customs duty per item, EUR (Council Regulation 2026/382), converted at the fx the cost table uses. */
export const EU_DUTY_EUR = 3;
const USD_EUR = (raw.landedCost as { fx: { USD_EUR: number } }).fx.USD_EUR;
export const EU_DUTY_USD = EU_DUTY_EUR / USD_EUR;
export const isEu = (code: string): boolean => EU_CODES.includes(code.toUpperCase());

/** Buyer-facing name of the per-copy fee (Kevin 2026-11-08, 2A). */
export const handlingLabel = (code: string): string =>
	isEu(code) ? 'Import & handling' : 'International handling';

/** The net floor for a destination: far band $10, everywhere else $20. */
export const floorFor = (c: Pick<ShipCountry, 'farBand'>): number =>
	c.farBand === true ? MIN_NET_FAR_USD : MIN_NET_USD;

/**
 * FORWARDER ROUTE (Ukraine / Nova Poshta, Kevin 2026-11-25; a SHIP-TO COUNTRY rule, Kevin 2026-11-26 L3025): the route
 * when `slug` rides it to `c`, else null. The route's `scope` is the one product setting: 'all' = every physical SKU
 * (books + Bibles), 'bibles' = every SKU that is not a book (BOOK_SKUS); outside the scope a SKU keeps the country's costs.
 */
export const forwarderFor = (
	slug: string,
	c: { forwarder?: Forwarder } | undefined,
): Forwarder | null => {
	const fw = c?.forwarder;
	if (!fw) return null;
	if (fw.scope === 'all') return fw;
	return fw.scope === 'bibles' && !BOOK_SKUS[slug] ? fw : null;
};

/**
 * ONE ENGINE RULE FOR BIBLES ON A FORWARDER ROUTE (Kevin 2026-11-15 "NEVER bottleneck us ever again": one engine rule for
 * ALL products, never a per-book/per-country measurement gate; Kevin 2026-10-15 every FHB language published as widely as
 * possible). A Bible with no MEASURED route cost (a language added after the route's CSV) is costed at the route's DEAREST
 * measured single-volume Bible of the same binding and family (language edition vs other) (conservative: every 6x9 Bible ships the same Standard Ground leg, and
 * none is cheaper to land than the costliest measured one), exactly as a direct route prices every Bible on its country's
 * binding row. A multi-volume set never borrows a single volume's cost (null = refused, as before).
 */
export function forwarderBibleUsd(slug: string, fw: Forwarder): number | null {
	if (volumesFor(slug) !== 1) return null;
	const binding = bindingFor(slug);
	const lang = slug.startsWith('lang-'); // a language edition is costed on language editions (the Journaling Bible is a heavier product)
	let dearest: number | null = null;
	for (const [k, v] of Object.entries(fw.landed_usd))
		if (
			typeof v === 'number' &&
			!BOOK_SKUS[k] &&
			volumesFor(k) === 1 &&
			bindingFor(k) === binding &&
			k.startsWith('lang-') === lang
		)
			dearest = dearest == null ? v : Math.max(dearest, v);
	return dearest;
}

/**
 * Landed USD for one copy of `slug` sent to the forwarder: its MEASURED row in `landed_usd`; else, for a book, the
 * per-book model (Ingram print at the route's print site + the route's ship_usd) x (1 + sales tax); else null (refused).
 */
export function forwarderLandedUsd(slug: string, fw: Forwarder): number | null {
	const own = fw.landed_usd[slug];
	if (typeof own === 'number') return own;
	if (!BOOK_SKUS[slug]) return forwarderBibleUsd(slug, fw);
	const print = modelPrintUsd(slug, fw.printSite);
	return print == null ? null : round2((print + fw.ship_usd) * (1 + fw.sales_tax_rate));
}

/** The net floor for one SKU in a destination: the country's floor, except a book with its own (Beloved Identity: break-even)
 *  and a forwarder-route SKU (a book's own floor, else the route's floor, AFTER the per-order credit). */
export const floorForSku = (
	slug: string,
	c: Pick<ShipCountry, 'farBand'> & { forwarder?: Forwarder },
): number => {
	const fw = forwarderFor(slug, c);
	if (fw) return BOOK_SKUS[slug]?.floorUsd ?? fw.floor_usd;
	return BOOK_SKUS[slug]?.floorUsd ?? floorFor(c);
};

// PER-BOOK COST MODEL (Kevin 2026-11-24: "This needs to get fixed NOW! Our site is saying ships to 223 countries but then
// is it charging $50 a book to do so?"). Until today a book with no measured cost for a country was sized at that
// country's 6x9 BIBLE cost (~890 pp): Forever Changed (214 pp) was charged as a Bible, UK $37.01 a copy against a real
// ~$10. Now a book without its own measured landed_cost_usd.<cost_key> is priced from its OWN specs by the model in
// ship-countries.json landedCost.model (its _readme has the method + sources): Ingram print by site x binding x
// interior x page count, plus the country's MEASURED shipping at the book's estimated weight; a country outside the
// measured grid takes the max over its zone's grid countries. The Bible cost of the same binding stays the CEILING
// (a book never costs more than a Bible), and a book the model cannot read (no page count, no trim) keeps the Bible
// cost, the old conservative bound. Calibration against every measured cost: scripts/book-cost-model.test.mjs.
interface PrintSite {
	cur: string;
	handling: number;
	pb_bw: [number, number];
	hb_bw: [number, number];
	pb_color: [number, number];
	hb_color: [number, number];
	jacket: number;
}
export interface CostModel {
	printSafety: number;
	print: Record<string, PrintSite>;
	gsm: { bw: number; color: number };
	cover: { pb: number; hb: number; hbj: number };
	defaultTrimIn2: number;
	heavySlope: number;
	grid: Record<string, { site: string; knots: [number, number][] }>;
	zones: Record<string, string[]>;
	/** Server-only spec facts for a row whose book-skus.json fields are blank (source per entry in its `basis`). */
	specs?: Record<
		string,
		{ pages?: number; trim?: string; interior?: 'bw' | 'color'; basis?: string }
	>;
}
const LC = raw.landedCost as unknown as {
	fx: Record<string, number>;
	model?: CostModel;
};
export const COST_MODEL: CostModel | undefined = LC.model;
const FX: Record<string, number> = {
	USD: 1,
	GBP: LC.fx.USD_GBP,
	EUR: LC.fx.USD_EUR,
	AUD: LC.fx.USD_AUD,
};
/** code -> { zone, landed_cost_usd } for every country row (pending holds every country, live or not). */
const ROWS = new Map(
	(
		raw.pending as unknown as {
			code: string;
			zone?: string;
			landed_cost_usd?: Record<string, unknown>;
		}[]
	).map((r) => [r.code, r]),
);
/** 'pb' | 'hb' | 'hbj' (jacketed case laminate) from the row's own format/binding text. */
export function bookKind(slug: string): 'pb' | 'hb' | 'hbj' | null {
	const b = BOOK_SKUS[slug];
	if (!b) return null;
	if (/jacket/i.test(b.binding) && !/no jacket/i.test(b.binding)) return 'hbj';
	return isHardbackRow(b) ? 'hb' : 'pb';
}
const dims = (t: string | null): [number, number] | null => {
	const m = String(t ?? '').match(/[\d.]+/g);
	return m && m.length >= 2 ? [Number(m[0]), Number(m[1])] : null;
};
/** Interior class: the row's explicit `interior`, else colour when its spec/format says so, else colour for a
 *  picture-book shape (both sides >= 8 in, <= 120 pp: the costlier class, so an unknown never under-prices), else B&W. */
export function interiorOf(slug: string): 'bw' | 'color' {
	const b = BOOK_SKUS[slug];
	const o = COST_MODEL?.specs?.[slug]?.interior;
	if (o === 'bw' || o === 'color') return o;
	if (b?.interior === 'bw' || b?.interior === 'color') return b.interior;
	if (/colou?r/i.test(`${b?.spec ?? ''} ${b?.format ?? ''}`)) return 'color';
	const d = dims(trimOf(slug));
	const p = pagesOf(slug);
	return d && Math.min(d[0], d[1]) >= 8 && p != null && p <= 120 ? 'color' : 'bw';
}
/** The row's page count, else the same book's other format's (a hardback row often omits it). */
export function pagesOf(slug: string): number | null {
	const b = BOOK_SKUS[slug];
	if (!b) return null;
	const o = COST_MODEL?.specs?.[slug]?.pages;
	if (o) return o;
	if (b.pages) return b.pages;
	const sib = Object.values(BOOK_SKUS).find((r) => r.bookSlug === b.bookSlug && r.pages);
	return sib?.pages ?? null;
}
/** The row's trim, else the model's spec fact, else the same book's other format's trim (formats share a trim). */
export function trimOf(slug: string): string | null {
	const b = BOOK_SKUS[slug];
	if (!b) return null;
	const o = COST_MODEL?.specs?.[slug]?.trim;
	if (o) return o;
	if (dims(b.trim)) return b.trim;
	const sib = Object.values(BOOK_SKUS).find((r) => r.bookSlug === b.bookSlug && dims(r.trim));
	return sib?.trim ?? null;
}
/** Estimated shipped weight in kg: interior leaves + cover/case, from trim, pages and interior class. */
export function bookWeightKg(slug: string, m: CostModel | undefined = COST_MODEL): number | null {
	const kind = bookKind(slug);
	const p = pagesOf(slug);
	const d = dims(trimOf(slug));
	if (!m || !kind || !p || !d) return null;
	const a = d[0] * d[1] * 0.00064516;
	return (p / 2) * a * m.gsm[interiorOf(slug)] + 2 * a * m.cover[kind];
}
/** Ingram print + handling for one copy at a print site, USD (model x printSafety). */
export function modelPrintUsd(
	slug: string,
	site: string,
	m: CostModel | undefined = COST_MODEL,
): number | null {
	const kind = bookKind(slug);
	const p = pagesOf(slug);
	const s = m?.print[site];
	if (!m || !s || !kind || !p || !dims(trimOf(slug))) return null;
	const [fixed, per] = s[`${kind === 'pb' ? 'pb' : 'hb'}_${interiorOf(slug)}`];
	const local = (fixed + per * p + (kind === 'hbj' ? s.jacket : 0)) * m.printSafety + s.handling;
	return local / FX[s.cur];
}
/** Measured shipping for weight `w` in a grid country: interpolate the knots, flat below the first, +heavySlope past the last. */
export function shipAtKg(knots: [number, number][], w: number, heavySlope: number): number {
	if (w <= knots[0][0]) return knots[0][1];
	for (let i = 1; i < knots.length; i++) {
		const [w0, s0] = knots[i - 1];
		const [w1, s1] = knots[i];
		if (w <= w1) return s0 + ((s1 - s0) * (w - w0)) / (w1 - w0);
	}
	const [wl, sl] = knots[knots.length - 1];
	return sl + heavySlope * (w - wl);
}
/** Modelled landed cost in a GRID country (one with measured book shipping), USD; null = not modelled. */
export function gridLandedUsd(
	slug: string,
	code: string,
	m: CostModel | undefined = COST_MODEL,
): number | null {
	const g = m?.grid[code];
	const w = bookWeightKg(slug, m);
	if (!m || !g || w == null) return null;
	const print = modelPrintUsd(slug, g.site, m);
	return print == null ? null : print + shipAtKg(g.knots, w, m.heavySlope);
}
const round2 = (n: number) => Math.round(n * 100) / 100;
/**
 * Landed cost for a book with NO own measured cost in `code`, USD: the grid model there, else the MAX over the
 * country's zone grid countries (each member: the book's own measured cost there, else its model). null = cannot model.
 */
export function modelledLandedUsd(
	slug: string,
	code: string,
	m: CostModel | undefined = COST_MODEL,
): number | null {
	const book = BOOK_SKUS[slug];
	if (!m || !book) return null;
	const cc = code.toUpperCase();
	const members = m.grid[cc] ? [cc] : (m.zones[ROWS.get(cc)?.zone ?? ''] ?? []);
	const costs = members.map((mc) => memberCost(slug, book.costKey, mc, cc, m));
	// no partial max: a member the book cannot be priced in leaves the country unmodelled
	if (!costs.length || costs.some((v) => v == null)) return null;
	return round2(Math.max(...(costs as number[])));
}
/** One zone member's cost for the book: its own measured cost there (outside the asked country), else the grid model. */
function memberCost(
	slug: string,
	costKey: string | null | undefined,
	member: string,
	asked: string,
	m: CostModel,
): number | null {
	const own =
		costKey && member !== asked ? ROWS.get(member)?.landed_cost_usd?.[costKey] : undefined;
	return typeof own === 'number' ? own : gridLandedUsd(slug, member, m);
}

/**
 * Landed cost for one unit of `slug`: its own measured cost; else (a book, with the destination `code`) the per-book
 * model, never above the country's Bible cost of the same binding; else that Bible cost (the old conservative bound).
 */
export function landedUnitCost(
	slug: string,
	lc: Record<string, unknown> | undefined,
	code?: string,
): number | null {
	if (!lc) return null;
	const book = BOOK_SKUS[slug];
	// own = a Bible's binding row, or a book's OWN cost key; a book without one never reads the Bible row as "own"
	const own = book ? (book.costKey ? lc[book.costKey] : undefined) : lc[bindingFor(slug)];
	if (typeof own === 'number') return own;
	if (!book) return null;
	const fallback = lc[isHardbackRow(book) ? 'hc' : 'pb'];
	const bible = typeof fallback === 'number' ? fallback : null;
	const modelled = code ? modelledLandedUsd(slug, code) : null;
	if (modelled == null) return bible;
	return bible == null ? modelled : Math.min(modelled, bible);
}

/** Net USD for ONE SKU unit charged at `priceCents` plus `feeCents` handling; null = landed cost unknown. */
export function netPerItemUsd(
	slug: string,
	priceCents: number,
	country: Pick<ShipCountry, 'landed_cost_usd'> & { code?: string; forwarder?: Forwarder },
	feeCents = 0,
): number | null {
	// FORWARDER ROUTE: the SKU's own MEASURED landed cost to the forwarder (tax included), Stripe's fee on the list price
	// and the WHOLE per-order credit, exactly the method of the route's source CSV (conservative for a multi-copy order:
	// each copy carries the full credit). A route with no credit (PH, Kevin 2026-12-03) deducts nothing for it.
	// A Bible with no measured route cost takes the route's dearest measured Bible of its binding (forwarderBibleUsd).
	const fw = forwarderFor(slug, country);
	if (fw) {
		const landed = forwarderLandedUsd(slug, fw);
		if (landed == null) return null;
		const list = (priceCents + feeCents) / 100;
		return (
			list - (list * STRIPE_INTL_PCT + STRIPE_FIXED_USD) - landed - forwarderCreditCents(fw) / 100
		);
	}
	const lc = country.landed_cost_usd;
	if (!lc) return null;
	const v = volumesFor(slug);
	const charged = (priceCents + feeCents) / 100;
	const duty = country.code && isEu(country.code) ? EU_DUTY_USD * v : 0;
	// ONE ENGINE (Kevin 2026-11-15: "we do what our engine does per the engine not per book"): a book uses its
	// own measured landed cost where one exists, else the per-book cost model (its own specs, Kevin 2026-11-24),
	// capped at the country's Bible cost for the same binding.
	const unitCost = landedUnitCost(slug, lc, country.code);
	if (unitCost == null) return null;
	return (
		charged -
		(charged * STRIPE_INTL_PCT + STRIPE_FIXED_USD) -
		unitCost * v * costTaxFactor(country.code) -
		duty
	);
}

/**
 * The handling fee in cents for ONE SKU unit of price `paidCents` shipped to `country`: the smallest
 * x.99 that lifts net per copy to the floor; 0 when the price already clears it. US and a country
 * with no landed cost return 0 (the caller fails closed on the latter).
 */
export function handlingFeeCents(
	slug: string,
	paidCents: number,
	country: Pick<ShipCountry, 'landed_cost_usd' | 'farBand'> & {
		code?: string;
		forwarder?: Forwarder;
	},
): number {
	if (country.code?.toUpperCase() === 'US' || !country.landed_cost_usd) return 0;
	// a forwarder-route Bible never carries a handling fee: below its floor it is refused (marginCheck), not priced up.
	// A forwarder-route BOOK (scope 'all') keeps the books' handling fee, sized on its net AFTER the credit, if any (PENDING RULING
	// pmshipping 2026-11-26: without it 59 of 60 book SKUs net < $0 to Ukraine and would be refused).
	if (forwarderFor(slug, country) && !BOOK_SKUS[slug]) return 0;
	// an SMP book abroad has NO per-copy fee: its order pays one shipping line (1A 2026-12-08, orderShippingCents)
	if (paysOrderShipping(slug, country)) return 0;
	const noFee = netPerItemUsd(slug, paidCents, country, 0);
	if (noFee == null) return 0; // no cost for this SKU here: the caller refuses the sale (fail closed)
	const short = floorForSku(slug, country) - noFee; // USD of net still missing
	if (short <= 1e-9) return 0;
	const needCents = (short / (1 - STRIPE_INTL_PCT)) * 100; // the fee itself is charged Stripe's cut too
	return Math.max(0, Math.ceil((needCents - 99) / 100 - 1e-9)) * 100 + 99;
}

/**
 * NEVER ABOVE LIST (pmprint 2026-11-28, Kevin L803 accuracy): the unit price ONE copy of `slug` is charged at after `pct`
 * off, shipped to `country`. The handling fee is sized on the PAID price, so a discount can raise the fee by more than it
 * saves (Forever Changed PB to ES/ZA: $18.99 x 0.85 = $16.14 + $2.99 Import & handling = $19.13 > $18.99 list, no fee).
 * The engine charges the LOWER of the two per line: the discounted unit + its fee, or list + list's fee. A tie goes to
 * list (no "15% off" that saves nothing). US / no country: the discounted unit (no fee there).
 */
export function chargedUnit(
	slug: string,
	listCents: number,
	pct: number,
	firstOrder: boolean,
	country?: Parameters<typeof handlingFeeCents>[2] | null,
): number {
	const paid = paidUnit(slug, listCents, pct, firstOrder);
	if (paid >= listCents || !country || country.code?.toUpperCase() === 'US') return paid;
	const atList = listCents + handlingFeeCents(slug, listCents, country);
	return paid + handlingFeeCents(slug, paid, country) >= atList ? listCents : paid;
}

/**
 * The fee table the order forms embed so the fee shows BEFORE checkout. For each live non-US
 * country: feeKey (binding, volumes, paid unit price) -> fee cents, for every SKU price at every
 * discount level a buyer can reach (none, the first-order 15%, each volume tier). Costs stay on
 * the server; only the resulting fee reaches the page.
 */
export function handlingTable(
	skuCents: Record<string, number>,
	pcts: readonly number[],
	rows: readonly ShipCountry[] = LIVE_COUNTRIES,
): Record<string, IntlRow> {
	const out: Record<string, IntlRow> = {};
	for (const c of rows) {
		if (c.code === 'US') continue;
		const fees: Record<string, number> = {};
		for (const [slug, list] of Object.entries(skuCents))
			for (const pct of new Set([0, ...pcts])) {
				const paid = paidUnit(slug, list, pct, pct === FIRST_ORDER_PCT);
				fees[feeKey(slug, paid)] = handlingFeeCents(slug, paid, c);
			}
		out[c.code] = { name: c.name, label: handlingLabel(c.code), fees };
	}
	return out;
}

export interface MarginResult {
	ok: boolean;
	/** why the discount was refused, for the log; empty when ok */
	reason: string;
	worst: { slug: string; net: number } | null;
}

/**
 * BACKSTOP. Would charging every line at the price after `pct` off, PLUS its handling fee, keep
 * every copy at or above the destination's floor? lines: SKU key, list price in cents.
 * A destination with no landed cost fails closed (no sale below an unknown floor).
 */
export function marginCheck(
	lines: { slug: string; retail: number }[],
	pct: number,
	code: string,
	rows: readonly ShipCountry[] = LIVE_COUNTRIES,
	floor?: number,
	/** true when `pct` is the first-order 15% (books take only that, Kevin 2026-11-14) */
	firstOrder = false,
): MarginResult {
	if (code.toUpperCase() === 'US') return { ok: true, reason: '', worst: null };
	const c = rows.find((r) => r.code === code.toUpperCase());
	if (!c?.landed_cost_usd) return { ok: false, reason: `no landed cost for ${code}`, worst: null };
	let worst: MarginResult['worst'] = null;
	let need = floor ?? floorFor(c);
	for (const l of lines) {
		// an SMP book abroad is guarded by its ORDER shipping line (30% minimum, orderShippingCents), not per copy
		if (paysOrderShipping(l.slug, c)) continue;
		const lineNeed = floor ?? floorForSku(l.slug, c);
		const paid = chargedUnit(l.slug, l.retail, pct, firstOrder, c);
		const net = netPerItemUsd(l.slug, paid, c, handlingFeeCents(l.slug, paid, c));
		if (net == null)
			return { ok: false, reason: `no landed cost for ${l.slug} to ${code}`, worst: null };
		// worst = the line furthest BELOW its own floor (a break-even book and a $20-floor Bible differ)
		if (!worst || net - lineNeed < worst.net - need) {
			worst = { slug: l.slug, net };
			need = lineNeed;
		}
	}
	if (worst && worst.net < need - 1e-9)
		return {
			ok: false,
			reason: `${pct}% off ${worst.slug} to ${code} nets $${worst.net.toFixed(2)} < $${need.toFixed(2)} even with handling`,
			worst,
		};
	return { ok: true, reason: '', worst };
}

/**
 * OfferShippingDetails for ONE offer (a SKU at its list price): per live country, the free standard
 * rate PLUS that country's handling fee at LIST price, so what Google sees equals what checkout
 * charges a buyer without the first-order discount. Zero where list price already clears the floor
 * (all of today's price points). Expedited stays out of structured data. `item` absent = no
 * per-copy fee (an aggregate offer that spans SKUs).
 */
export function shippingDetailsFor(
	item?: { slug: string; listUsd: number },
	countries: readonly ShipCountry[] = LIVE_COUNTRIES,
) {
	const l = countries.map((c) => {
		if (!item) return offerShippingDetails(c, 0);
		const list = Math.round(item.listUsd * 100);
		// an SMP book abroad (1A 2026-12-08): what Google sees = the ONE copy's order shipping line at list
		const ship = paysOrderShipping(item.slug, c)
			? (orderShippingCents([{ slug: item.slug, qty: 1, unitCents: list }], c) ?? 0)
			: handlingFeeCents(item.slug, list, c);
		return offerShippingDetails(c, ship);
	});
	return l.length === 1 ? l[0] : l;
}

// ── 1A FOR SMP BOOKS ABROAD (Kevin 2026-12-08: "1A 30% min and buyer pays for shipping. - except on FHB.") ───────────────
// An SMP book (book-skus.json owner_site 'smp') shipped outside the US no longer carries a per-copy handling fee. The order
// pays ONE "Shipping & handling" line sized on the order's REAL Ingram cost: print per copy, ONE print-site handling per
// order, shipping for the WHOLE parcel by weight (x SHIP_SAFETY), the tax Ingram adds (costTaxFactor) and the EU duty per
// item, all from the print site's local currency at the cost table's fx. The line is the LARGER of (a) that shipping +
// handling cost passed through and (b) whatever lifts the order's net, after Stripe's intl fee, to MIN_PROFIT_PCT of what
// the buyer pays; rounded UP to the next x.99. FHB products (every Bible, beloved-identity-pb, who-am-i-*) are untouched,
// the US is untouched, and an SMP book on a forwarder route (UA / PH) keeps the route's per-copy handling as before.

/** Minimum profit on an SMP book order abroad, as a share of what the buyer pays (Kevin 2026-12-08 "1A 30% min"). */
export const MIN_PROFIT_PCT = 0.3;
/**
 * SHIPPING SAFETY: the grid's measured shipping knots under-predict what Ingram bills for a multi-copy parcel. MEASURED on
 * Ian, Ingram SPK-15163145 (God's Dream PB x3 to AU): the model ships 0.61 kg for AUD 8.09; Ingram charged AUD 15.12
 * shipping (+ AUD 2.20 handling once, AUD 8.10 print per copy, AUD 1.73 tax; total AUD 43.35). 15.12 / 8.09 = 1.87.
 * Modelled shipping is multiplied by this before anything is charged or checked.
 */
export const SHIP_SAFETY = 1.87;

/** true when `slug` is an SMP book going to `country` outside the US off any forwarder route: it pays ORDER shipping. */
export function paysOrderShipping(
	slug: string,
	country: { code?: string; forwarder?: Forwarder } | null | undefined,
): boolean {
	const code = String(country?.code ?? '').toUpperCase();
	if (!code || code === 'US' || BOOK_SKUS[slug]?.ownerSite !== 'smp') return false;
	return !forwarderFor(slug, country ?? undefined);
}

/** Ingram print for ONE copy at a print site, LOCAL currency, x printSafety, WITHOUT the per-order handling. */
function printLocalNoHandling(slug: string, s: PrintSite, m: CostModel): number | null {
	const kind = bookKind(slug);
	const p = pagesOf(slug);
	if (!kind || !p || !dims(trimOf(slug))) return null;
	const [fixed, per] = s[`${kind === 'pb' ? 'pb' : 'hb'}_${interiorOf(slug)}`];
	return (fixed + per * p + (kind === 'hbj' ? s.jacket : 0)) * m.printSafety;
}

export interface OrderCost {
	/** modelled print, all copies, USD, before tax */
	printUsd: number;
	/** modelled shipping (whole parcel, x SHIP_SAFETY) + the print site's handling once, USD, before tax */
	shipHandlingUsd: number;
	/** SKUs the model cannot read: qty x their per-copy landed cost (measured, else the Bible bound), USD, before tax */
	fallbackUsd: number;
}

/**
 * The real Ingram cost of the SMP-book part of an order to `code`, USD before tax; null = a SKU nothing prices (refuse).
 * A grid country is modelled at its own print site; any other country takes the MAX over its zone's grid countries.
 */
export function orderCostUsd(
	items: readonly { slug: string; qty: number }[],
	code: string,
	lc: Record<string, unknown> | undefined,
	m: CostModel | undefined = COST_MODEL,
): OrderCost | null {
	const cc = code.toUpperCase();
	const members = m ? (m.grid[cc] ? [cc] : (m.zones[ROWS.get(cc)?.zone ?? ''] ?? [])) : [];
	const modelled: { slug: string; qty: number; kg: number }[] = [];
	let fallbackUsd = 0;
	for (const it of items) {
		if (it.qty <= 0) continue;
		const kg = members.length ? bookWeightKg(it.slug, m) : null;
		if (kg != null) {
			modelled.push({ ...it, kg });
			continue;
		}
		const unit = landedUnitCost(it.slug, lc, cc);
		if (unit == null) return null;
		fallbackUsd += unit * it.qty * volumesFor(it.slug);
	}
	let best: { printUsd: number; shipHandlingUsd: number } | null = null;
	if (modelled.length && m) {
		for (const mc of members) {
			const g = m.grid[mc];
			const s = g ? m.print[g.site] : undefined;
			if (!g || !s) return null;
			let printLocal = 0;
			for (const it of modelled) {
				const p = printLocalNoHandling(it.slug, s, m);
				if (p == null) return null;
				printLocal += p * it.qty;
			}
			const kg = modelled.reduce((t, it) => t + it.kg * it.qty, 0);
			const printUsd = printLocal / FX[s.cur];
			const shipHandlingUsd =
				shipAtKg(g.knots, kg, m.heavySlope) * SHIP_SAFETY + s.handling / FX[s.cur];
			if (!best || printUsd + shipHandlingUsd > best.printUsd + best.shipHandlingUsd)
				best = { printUsd, shipHandlingUsd };
		}
	}
	return {
		printUsd: best?.printUsd ?? 0,
		shipHandlingUsd: best?.shipHandlingUsd ?? 0,
		fallbackUsd,
	};
}

/** The smallest x.99 at or above `cents` (0 stays 0): the same rounding the per-copy fees use. */
const upToX99 = (cents: number): number =>
	cents <= 1e-9 ? 0 : Math.max(0, Math.ceil((cents - 99) / 100 - 1e-9)) * 100 + 99;

type OrderItem = { slug: string; qty: number; unitCents: number };
type OrderDest = Pick<ShipCountry, 'landed_cost_usd'> & { code?: string };

/** Everything the order's SMP books cost us to `dest` after tax and EU duty, USD; null = cannot be priced. */
function orderCostAllUsd(items: readonly OrderItem[], dest: OrderDest) {
	const code = String(dest.code ?? '').toUpperCase();
	const c = orderCostUsd(items, code, dest.landed_cost_usd as Record<string, unknown> | undefined);
	if (!c) return null;
	const tax = costTaxFactor(code);
	const copies = items.reduce((t, it) => t + Math.max(0, it.qty) * volumesFor(it.slug), 0);
	const duty = isEu(code) ? EU_DUTY_USD * copies : 0;
	return {
		all: (c.printUsd + c.shipHandlingUsd + c.fallbackUsd) * tax + duty,
		passThrough: c.shipHandlingUsd * tax,
	};
}

/** One order's shipping line before rounding and before the never-less-for-more rule, cents; null = cannot be priced. */
function rawShippingCents(live: readonly OrderItem[], dest: OrderDest): number | null {
	const cost = orderCostAllUsd(live, dest);
	if (!cost) return null;
	const goods = live.reduce((t, it) => t + (it.qty * it.unitCents) / 100, 0);
	const l = shippingLinesCents(cost.all, cost.passThrough, goods);
	return Math.max(l.atCost, l.at30, 0);
}

/**
 * THE shipping-line arithmetic for an order abroad, cents, unrounded: `atCost` = the shipping + handling passed through
 * (`passThroughUsd`); `at30` = the line that lifts the order's net, after the card fee, to MIN_PROFIT_PCT of what the
 * buyer pays: net = T - (T x cardPct + STRIPE_FIXED_USD) - cost >= MIN_PROFIT_PCT x T, with T = goods + shipping.
 * `costAllUsd` = everything the order costs us (books + shipping + handling + tax/duty). SMP's own books charge the
 * larger of the two (1A, rawShippingCents); the Ingram-supplied titles charge atCost and REPORT at30 (pmsmp correction
 * 2026-12-24 21:36Z: Kevin sees both). One formula, both callers.
 */
export function shippingLinesCents(
	costAllUsd: number,
	passThroughUsd: number,
	goodsUsd: number,
	cardPct: number = STRIPE_INTL_PCT,
): { atCost: number; at30: number } {
	const total30 = (costAllUsd + STRIPE_FIXED_USD) / (1 - cardPct - MIN_PROFIT_PCT);
	return { atCost: passThroughUsd * 100, at30: (total30 - goodsUsd) * 100 };
}

/** Sub-carts enumerated for the never-less-for-more rule; a single SKU (<= 999 copies) is always exact. */
const MONOTONE_STATES_CAP = 20000;

/**
 * The ONE "Shipping & handling" line, cents, for the SMP books of an order (unit = the price each copy is charged at):
 * max(real shipping + handling x tax, what lifts net to MIN_PROFIT_PCT of the total), up to the next x.99. null = refuse.
 * NEVER LESS FOR MORE (deploy 2026-12-08: 1 copy 16.99 but 3 copies 13.99 looked wrong): the line is the MAX of that
 * figure over every sub-cart (each SKU at 0..its qty, same unit prices), so adding a copy can never lower it. It only
 * ever rises, so net stays >= MIN_PROFIT_PCT. Exact while the sub-cart count is <= MONOTONE_STATES_CAP (every single-SKU
 * cart); past it (multi-SKU bulk) each SKU's axis is sampled evenly, always including its own qty.
 */
export function orderShippingCents(items: readonly OrderItem[], dest: OrderDest): number | null {
	const live = items.filter((it) => it.qty > 0);
	if (!live.length) return 0;
	const full = rawShippingCents(live, dest);
	if (full == null) return null;
	let states = 1;
	for (const it of live) states *= it.qty + 1;
	const stride =
		states > MONOTONE_STATES_CAP
			? Math.ceil((states / MONOTONE_STATES_CAP) ** (1 / live.length))
			: 1;
	const axes = live.map((it) => {
		const qs: number[] = [];
		for (let q = 0; q < it.qty; q += stride) qs.push(q);
		qs.push(it.qty);
		return qs;
	});
	let best = full;
	const idx = axes.map(() => 0);
	for (;;) {
		const sub = live.map((it, i) => ({ ...it, qty: axes[i][idx[i]] })).filter((it) => it.qty > 0);
		if (sub.length) {
			const r = rawShippingCents(sub, dest);
			if (r != null && r > best) best = r;
		}
		let k = 0;
		while (k < idx.length && ++idx[k] >= axes[k].length) idx[k++] = 0;
		if (k === idx.length) break;
	}
	return upToX99(best);
}

/** Net USD and total USD of the SMP-book part of an order charged `shippingCents` (tests + author reporting). */
export function orderNetUsd(
	items: readonly OrderItem[],
	dest: OrderDest,
	shippingCents: number,
): { net: number; total: number } | null {
	const live = items.filter((it) => it.qty > 0);
	const cost = orderCostAllUsd(live, dest);
	if (!cost) return null;
	const total = live.reduce((t, it) => t + it.qty * it.unitCents, shippingCents) / 100;
	return { net: total - (total * STRIPE_INTL_PCT + STRIPE_FIXED_USD) - cost.all, total };
}

/**
 * How the SMP books of an order are charged to `dest` at `pct` off (first order: the 15%): each SKU's unit and the ONE
 * shipping line. The shipping line is ALWAYS the list-price order's (orderShippingCents at list units), so it is the same
 * for a first and a repeat order and never falls as copies are added (deploy 2026-12-08). The discounted units are used
 * only when, with that same shipping line, the order still nets >= MIN_PROFIT_PCT (and so it is below list by
 * construction); else list. null = an SMP book nothing prices (refuse).
 */
export function smpOrderPlan(
	counts: Readonly<Record<string, number>>,
	retail: (slug: string) => number,
	pct: number,
	firstOrder: boolean,
	dest: OrderDest & { forwarder?: Forwarder },
): { units: Record<string, number>; shippingCents: number; discounted: boolean } | null {
	const slugs = Object.keys(counts).filter((s) => counts[s] > 0 && paysOrderShipping(s, dest));
	if (!slugs.length) return { units: {}, shippingCents: 0, discounted: false };
	const listUnits = Object.fromEntries(slugs.map((s) => [s, retail(s)]));
	const ship = orderShippingCents(
		slugs.map((s) => ({ slug: s, qty: counts[s], unitCents: listUnits[s] })),
		dest,
	);
	if (ship == null) return null;
	if (pct > 0) {
		const disc = Object.fromEntries(slugs.map((s) => [s, paidUnit(s, retail(s), pct, firstOrder)]));
		if (slugs.some((s) => disc[s] < listUnits[s])) {
			const n = orderNetUsd(
				slugs.map((s) => ({ slug: s, qty: counts[s], unitCents: disc[s] })),
				dest,
				ship,
			);
			if (n && n.net >= MIN_PROFIT_PCT * n.total - 1e-9)
				return { units: disc, shippingCents: ship, discounted: true };
		}
	}
	return { units: listUnits, shippingCents: ship, discounted: false };
}

// ── INGRAM-SUPPLIED PRINT TITLES (plan s7, Kevin L5162; MONEY RULES Kevin 2026-12-19 01:48Z + 02:01Z) ─────────────────────
// A third-party book TBL would sell at the publisher's LIST PRICE, drop-shipped by Ingram. It is not one of our POD
// books, so none of the model above applies, and NOT the 30% rule either: Kevin 2026-12-19 01:48Z "our 30% is on royalty
// NOT distribution" (MIN_PROFIT_PCT above stays for SMP's OWN books only). Kevin 02:01Z "no Buy on any title that would
// lose money" + 02:12Z (L5183) "Let's set 20% as the lowest, but we will monitor this." Buy only when BOTH:
//   (1) the retailer discount 1 - wholesale/list >= SUPPLIER_MIN_DISCOUNT (20%), and
//   (2) net = what the buyer pays - card fee - (wholesale x qty + Ingram's fees + the shipping SMP pays Ingram) > 0.
// Below 20% or a loss: no Buy (the title shows "Notify me" instead: community supplier-offers.ts notify_me).
// WHOLESALE = the title's own cost from the Ingram feed (community supplier_offers.wholesale_cost: USD per copy, the
// feed's net price or list x (1 - the feed's discount %)). No flat discount is assumed: a title the feed gives no
// wholesale cost for is NOT buyable (unknown cost cannot be shown not to lose money; asked of Kevin, RESULT Q).
// NO TAX on the wholesale cost: SMP buys for resale and Ingram charges no tax (relayed by pmsmp 2026-12-19; brief
// jobs/briefs/tbl-kevin-1219-money-rules-spec.md s1).
//
// REAL INGRAM COST (TBL Buy Now test, Kevin GO 2026-12-24; brief jobs/briefs/tbl-buynow-top100-20261224.md, ADDED 21:05Z
// item 1). The route is iPage DIRECT TO HOME (DTH), placed by hand after the buyer pays. Its MEASURED terms (study
// jobs/briefs/dropship-option1-vs-cdf-study-RESULT-20261224.md tables 1.3, 1.4, 1.10):
//   fee      $0.65 per ITEM; the same title in one order capped at $4.00 (7+ copies); $20.00 cap per shipment.
//            No per-order fee (the old placeholder $2.00 per order is gone).
//   shipping charged per shipment, TRACKED WHERE TRACKING EXISTS, to the SAME countries as every other print book
//            (Kevin 2026-12-24 21:12Z L5648: "No need to change our protocol just because we add more buy now buttons."
//            = the one Ship-to list, LIVE_COUNTRIES; no country block):
//            US Ground Residential (tracked) $8.40 first + $1.50 each further copy; never Economy Mail (Media Mail):
//            no tracking, no claims;
//            abroad International Mail $15.00 + $10.50: trackable to CA, AU, NZ, MX, GB (UK), JP; elsewhere Ingram
//            offers no tracking on it (Courier Express, $29.00 + $9.50, is the tracked option there: Kevin's call).
//   One US copy therefore costs SMP $0.65 + $8.40 = $9.05 on top of the book (was $6.00 in the placeholder).
// BUYER SHIPPING (pmsmp CORRECTION 2026-12-24 21:36Z, which wins over every earlier line on it; "our existing protocol" for
// a book that is not the Father's Heart Bible is ledger L4312, Kevin 2026-12-08: "1A 30% min and buyer pays for shipping.
// - except on FHB."):
//   US      unchanged: the TBL base rule (baseShippingCents(TBL_BASE_SHIPPING): $3.99 under $35.00 of books, free at
//           $35.00+, L5179 / L5560 item 10), shipped tracked (Ground Residential, L5644).
//   abroad  the book at US list + ONE shipping line the buyer pays at Ingram's REAL Direct to Home cost: standard =
//           International Mail ($15.00 first + $10.50 each further copy) + the $0.65 item fee; upgrade = Courier Express
//           ($29.00 + $9.50) + the item fee, tracked. The line is the SAME arithmetic as SMP's own 1A line
//           (shippingLinesCents: atCost) and the same x.99 rounding UP (upToX99); the line the 30% minimum would need
//           (shippingLinesCents: at30) is computed and REPORTED next to it (supplierShipLine.at30Cents), never charged:
//           Kevin sees both and chooses. No free shipping abroad, no hidden country price, no country refused for it.
// The money floor stays Kevin's L5183: never a loss and at least 20% retailer discount (supplierOrderNet). FHB is not
// touched (its own free-abroad rule, L1588). The check FLAGS (supplierMarginFlag / supplierFlags) every title x country
// that nets under $3 or loses money; flags go to Kevin and never change a price or a charge.
//
// LIVE SWITCH: `live: false` keeps supplierBuyable() false everywhere, whatever the arithmetic says. SWITCHED ON
// 2026-12-27 (Kevin L5742; deploy switch-on word 18:14Z); TBL keeps its runtime stop (env TBL_BUYNOW_STOP). dailyOrderCap is a PROPOSAL for
// Kevin to set (ADDED item 3); the community checkout enforces it and a runtime stop switch.

/** The lowest retailer discount off list (1 - wholesale/list) a supplier title may have and still show Buy.
 *  Kevin 2026-12-19 02:12Z (kevin-decisions L5183): "Let's set 20% as the lowest, but we will monitor this." */
export const SUPPLIER_MIN_DISCOUNT = 0.2;
/** The Buy Now test's margin FLAG (brief tbl-buynow-top100-20261224 Stage C): a title whose one-copy US net is under
 *  this is flagged for Kevin (internally, never on a page). A flag is a warning, not a refusal; net <= 0 refuses. */
export const SUPPLIER_FLAG_NET_USD = 3.0;

export interface SupplierRate {
	/** shipping SMP pays Ingram for the first copy of a shipment, USD */
	first: number;
	/** each further copy in the same shipment, USD */
	each: number;
	/** the tracked service placed in iPage (shown to the buyer as how it ships) */
	service?: string;
}
export interface SupplierConfig {
	/** false = no Buy for any supplier title (the switch Kevin's ruling turns on) */
	live: boolean;
	/** a per-ORDER fee, USD (DTH has none: 0) */
	dropShipFeeUsd: number;
	/** per-copy processing fee, USD (DTH $0.65) */
	itemFeeUsd?: number;
	/** cap on the per-copy fee for the same title in one order, USD (DTH $4.00, reached at 7 copies) */
	titleFeeCapUsd?: number;
	/** cap on all per-copy fees in one shipment, USD (DTH $20.00) */
	shipmentFeeCapUsd?: number;
	/** shipping per country: first copy + each further copy (a named country wins over intlDefault) */
	ratesUsd: Readonly<Record<string, SupplierRate>>;
	/** the rate for every OTHER live ship-to country (LIVE_COUNTRIES); absent = only ratesUsd countries are served */
	intlDefault?: SupplierRate;
	/** the tracked UPGRADE offered abroad (DTH Courier Express): first copy + each further copy; absent = no upgrade */
	upgradeUsd?: SupplierRate;
	/** the lowest retailer discount off list (default SUPPLIER_MIN_DISCOUNT) */
	minDiscount?: number;
	/** most supplier orders taken per UTC day (PROPOSED for Kevin to set); 0 / absent = no orders */
	dailyOrderCap?: number;
}
const DTH_GROUND = 'Ground Residential (tracked)';
const DTH_INTL = 'International Mail (tracked)';
export const SUPPLIER_CONFIG: SupplierConfig = {
	live: true, // SWITCHED ON 2026-12-27 (Kevin L5742 "every possible product we can now sell through iPage to have an active buy now button on TBL"; deploy switch-on word 18:14Z)
	dropShipFeeUsd: 0,
	itemFeeUsd: 0.65,
	titleFeeCapUsd: 4.0,
	shipmentFeeCapUsd: 20.0,
	ratesUsd: {
		US: { first: 8.4, each: 1.5, service: DTH_GROUND },
		CA: { first: 15.0, each: 10.5, service: DTH_INTL },
		AU: { first: 15.0, each: 10.5, service: DTH_INTL },
		NZ: { first: 15.0, each: 10.5, service: DTH_INTL },
		MX: { first: 15.0, each: 10.5, service: DTH_INTL },
		GB: { first: 15.0, each: 10.5, service: DTH_INTL },
		JP: { first: 15.0, each: 10.5, service: DTH_INTL },
	},
	intlDefault: { first: 15.0, each: 10.5, service: 'International Mail' },
	upgradeUsd: { first: 29.0, each: 9.5, service: 'Courier Express (tracked)' },
	minDiscount: SUPPLIER_MIN_DISCOUNT,
	// PROPOSED (not Kevin's number yet): 10 hand-placed DTH orders a day = about 2 seat-hours and, at about $25-45 of
	// Ingram cost each, at most about $450 a day reaching AutoPay. Kevin sets the real cap.
	dailyOrderCap: 10,
};
/** Card fee by where the card is: US domestic 2.9% + $0.30; elsewhere STRIPE_INTL_PCT + $0.30 (as the order guard). */
const SUPPLIER_US_CARD_PCT = 0.029;
const supplierCardPct = (cc: string): number =>
	cc === 'US' ? SUPPLIER_US_CARD_PCT : STRIPE_INTL_PCT;

export interface SupplierOffer {
	isbn: string;
	/** list price, cents (the price the buyer pays for the book: list, never discounted) */
	listCents: number;
	/** Ingram's wholesale cost for ONE copy, USD, from the feed (supplier_offers.wholesale_cost); absent/null = not buyable */
	wholesaleUsd?: number | null;
}
export interface SupplierNet {
	ok: boolean;
	/** what the buyer pays, USD: the books plus the store's current shipping charge */
	total: number;
	/** the shipping the buyer is charged, cents (0 = free shipping) */
	shippingCents: number;
	/** what Ingram charges us (wholesale + fees + shipping), USD, no tax */
	cost: number;
	/** total - card fee - cost, USD */
	net: number;
	/** net / total */
	pct: number;
	/** the retailer discount off list, 1 - wholesale/list */
	discount: number;
	/** why not ok: no_rate (not a ship-to country) | bad_offer | no_cost (feed has no wholesale) |
	 *  under_discount (discount < SUPPLIER_MIN_DISCOUNT) | loses_money (net <= 0) */
	reason?: 'no_rate' | 'bad_offer' | 'no_cost' | 'under_discount' | 'loses_money';
}

const supplierMinDiscount = (cfg: SupplierConfig): number =>
	typeof cfg.minDiscount === 'number' && cfg.minDiscount >= 0
		? cfg.minDiscount
		: SUPPLIER_MIN_DISCOUNT;
const supplierWholesale = (offer: SupplierOffer): number | null =>
	typeof offer.wholesaleUsd === 'number' &&
	Number.isFinite(offer.wholesaleUsd) &&
	offer.wholesaleUsd > 0
		? offer.wholesaleUsd
		: null;

/** Ingram's fees for `n` copies of ONE title in one shipment, USD: per-copy fee under both caps, plus any per-order fee. */
export function supplierFeeUsd(n: number, cfg: SupplierConfig = SUPPLIER_CONFIG): number {
	const per = (cfg.itemFeeUsd ?? 0) * n;
	const capped = Math.min(
		per,
		cfg.titleFeeCapUsd ?? Number.POSITIVE_INFINITY,
		cfg.shipmentFeeCapUsd ?? Number.POSITIVE_INFINITY,
	);
	return round2(capped + cfg.dropShipFeeUsd);
}

const LIVE_CODES = new Set(LIVE_COUNTRIES.map((c) => c.code));
/** The rate to `country`: its own row, else intlDefault for any live ship-to country; null = not a ship-to country. */
export function supplierRate(
	country: string,
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): SupplierRate | null {
	const cc = String(country ?? '').toUpperCase();
	return cfg.ratesUsd[cc] ?? (cfg.intlDefault && LIVE_CODES.has(cc) ? cfg.intlDefault : null);
}

/** Most copies of one supplier title in one order (the order box's 1-9; 10+ = bulk, contact us). */
export const SUPPLIER_MAX_QTY = 9;

export type SupplierService = 'standard' | 'upgrade';
export interface SupplierShipLine {
	service: SupplierService;
	/** the Ingram service placed in iPage (and shown to the buyer) */
	label: string;
	/** what the BUYER pays for shipping, cents (US: the base rule; abroad: Ingram's real cost, up to x.99) */
	cents: number;
	/** what Ingram charges us for this shipment: shipping + the item fees, USD */
	costUsd: number;
	/** abroad: the line the 30% minimum (L4312) would need, cents up to x.99; REPORTED, never charged. null = US or no
	 *  wholesale cost known */
	at30Cents: number | null;
	/** Ingram tracks this service to this country */
	tracked: boolean;
}

/** The ONE shipping line a buyer pays on `qty` copies of a supplier title to `country` with `service`; null = not a
 *  ship-to country, or no such service there (the upgrade exists abroad only). See BUYER SHIPPING above. */
export function supplierShipLine(
	offer: SupplierOffer,
	qty: number,
	country: string,
	service: SupplierService = 'standard',
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): SupplierShipLine | null {
	const cc = String(country ?? '').toUpperCase();
	const n = Math.floor(qty);
	if (
		!LIVE_CODES.has(cc) ||
		!(n >= 1) ||
		!Number.isInteger(offer.listCents) ||
		offer.listCents <= 0
	)
		return null;
	const goodsCents = offer.listCents * n;
	const base = baseShippingCents(TBL_BASE_SHIPPING, cc, goodsCents);
	const rate =
		base != null
			? supplierRate(cc, cfg)
			: service === 'upgrade'
				? cfg.upgradeUsd
				: supplierRate(cc, cfg);
	if (!rate || (base != null && service !== 'standard')) return null;
	const costUsd = round2(rate.first + rate.each * (n - 1) + supplierFeeUsd(n, cfg));
	const label = rate.service ?? (service === 'upgrade' ? 'Courier Express' : 'Standard');
	const tracked = /tracked/i.test(label);
	if (base != null) return { service, label, cents: base, costUsd, at30Cents: null, tracked };
	const wholesale = supplierWholesale(offer);
	const lines = shippingLinesCents((wholesale ?? 0) * n + costUsd, costUsd, goodsCents / 100);
	return {
		service,
		label,
		cents: upToX99(lines.atCost),
		costUsd,
		at30Cents: wholesale === null ? null : upToX99(Math.max(lines.at30, 0)),
		tracked,
	};
}

/** The buyer's shipping charge, cents (supplierShipLine.cents); null = refused. */
export function supplierShippingCents(
	offer: SupplierOffer,
	qty: number,
	country: string,
	service: SupplierService = 'standard',
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): number | null {
	return supplierShipLine(offer, qty, country, service, cfg)?.cents ?? null;
}

/** The services offered to `country`: standard, plus the tracked upgrade abroad where configured. */
export function supplierServices(
	country: string,
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): SupplierService[] {
	const cc = String(country ?? '').toUpperCase();
	if (!LIVE_CODES.has(cc)) return [];
	const domestic = baseShippingCents(TBL_BASE_SHIPPING, cc, 0) != null;
	return domestic || !cfg.upgradeUsd ? ['standard'] : ['standard', 'upgrade'];
}

/**
 * Net of selling `qty` copies of an Ingram-supplied title to `country` at list:
 * net = T - (T x card% + $0.30) - (qty x wholesale + fees + shipping SMP pays Ingram), T = qty x list + the buyer's
 * shipping line for `service` (supplierShipLine).
 * ok = discount (1 - wholesale/list) >= the minimum discount AND net > 0 (Kevin L5183: never a loss, 20% minimum).
 */
export function supplierOrderNet(
	offer: SupplierOffer,
	qty: number,
	country: string,
	cfg: SupplierConfig = SUPPLIER_CONFIG,
	service: SupplierService = 'standard',
): SupplierNet {
	const cc = String(country ?? '').toUpperCase();
	const n = Math.floor(qty);
	const list = offer.listCents / 100;
	const bad = {
		ok: false,
		total: 0,
		shippingCents: 0,
		cost: 0,
		net: 0,
		pct: 0,
		discount: 0,
	} as const;
	if (!Number.isInteger(offer.listCents) || offer.listCents <= 0 || !(n >= 1))
		return { ...bad, reason: 'bad_offer' };
	const line = supplierShipLine(offer, n, cc, service, cfg);
	if (!line) return { ...bad, reason: 'no_rate' };
	const wholesale = supplierWholesale(offer);
	if (wholesale === null) return { ...bad, shippingCents: line.cents, reason: 'no_cost' };
	const shippingCents = line.cents;
	const total = list * n + shippingCents / 100;
	const card = total * supplierCardPct(cc) + STRIPE_FIXED_USD;
	const cost = wholesale * n + line.costUsd;
	const net = total - card - cost;
	const pct = net / total;
	const discount = 1 - wholesale / list;
	const discountOk = discount >= supplierMinDiscount(cfg) - 1e-9;
	const makesMoney = net > 1e-9;
	const ok = discountOk && makesMoney;
	return {
		ok,
		total: round2(total),
		shippingCents,
		cost: round2(cost),
		net: round2(net),
		pct,
		discount,
		...(ok ? {} : { reason: discountOk ? 'loses_money' : 'under_discount' }),
	};
}

/** Buy shown for this supplier title to `country`: the switch is on, the discount is at least the minimum, AND every
 *  quantity the order box offers (1..SUPPLIER_MAX_QTY) makes money there, counted directly (the free-shipping line at
 *  $35.00 can turn a later copy into a loss, so no two-end shortcut). */
export function supplierBuyable(
	offer: SupplierOffer,
	country: string,
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): boolean {
	if (!cfg.live) return false;
	const services = supplierServices(country, cfg);
	if (!services.length) return false;
	for (let n = 1; n <= SUPPLIER_MAX_QTY; n++)
		for (const sv of services) if (!supplierOrderNet(offer, n, country, cfg, sv).ok) return false;
	return true;
}

export type SupplierFlagKind = 'loss' | 'under_3';
export interface SupplierFlag {
	country: string;
	/** the copies the worst case was found at: 1, or the first count whose books reach free shipping */
	qty: number;
	/** the shipping service of that worst case */
	service: SupplierService;
	/** the order's net, USD (null = no cost known) */
	net: number | null;
	/** what the buyer paid for shipping in that case, cents */
	shippingCents: number;
	flag: SupplierFlagKind | null;
	reason?: SupplierNet['reason'];
}

/** The Buy Now margin check for one title to one country, under BUYER SHIPPING above: the order net for ONE copy and, in
 *  the US, for the first copy count that reaches free shipping (that is where the free line bites), for every service
 *  offered there (abroad: standard and the upgrade); the worst is returned. flag 'loss' = net <= 0 or the discount is under the minimum or the cost is unknown;
 *  'under_3' = net < SUPPLIER_FLAG_NET_USD ($3). Internal only (generator report + RESULT), never shown on a page; it
 *  never changes a price or a charge. */
export function supplierMarginFlag(
	offer: SupplierOffer,
	country = 'US',
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): SupplierFlag {
	const cc = String(country ?? '').toUpperCase();
	const qtys = [1];
	if (offer.listCents > 0 && baseShippingCents(TBL_BASE_SHIPPING, cc, 0) != null) {
		const free = Math.ceil(TBL_BASE_SHIPPING.smpPaysFromCents / offer.listCents);
		if (free > 1 && free <= SUPPLIER_MAX_QTY) qtys.push(free);
	}
	const services = supplierServices(cc, cfg);
	const cases = qtys.flatMap((n) =>
		(services.length ? services : (['standard'] as SupplierService[])).map(
			(sv) => [n, sv] as const,
		),
	);
	let worst: SupplierFlag | null = null;
	for (const [n, sv] of cases) {
		const r = supplierOrderNet(offer, n, cc, cfg, sv);
		const unknown = r.reason === 'no_cost' || r.reason === 'bad_offer' || r.reason === 'no_rate';
		const net = unknown ? null : r.net;
		const flag: SupplierFlagKind | null =
			net === null || !r.ok ? 'loss' : net < SUPPLIER_FLAG_NET_USD - 1e-9 ? 'under_3' : null;
		const f: SupplierFlag = {
			country: cc,
			qty: n,
			service: sv,
			net,
			shippingCents: r.shippingCents,
			flag,
			...(r.reason ? { reason: r.reason } : {}),
		};
		if (!worst || net === null || (worst.net !== null && net < worst.net)) worst = f;
		if (net === null) break;
	}
	return worst as SupplierFlag;
}

/** Every live ship-to country (LIVE_COUNTRIES, the one Ship-to list) checked for this title: the flagged ones only. */
export function supplierFlags(
	offer: SupplierOffer,
	cfg: SupplierConfig = SUPPLIER_CONFIG,
): SupplierFlag[] {
	return LIVE_COUNTRIES.map((c) => supplierMarginFlag(offer, c.code, cfg)).filter((f) => f.flag);
}
