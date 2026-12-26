// ONE shipping-country list (src/data/ship-countries.json) drives checkout, JSON-LD, the Merchant
// feed and the visible "ships to" copy (unit 2js, Kevin 2026-11-08). Imported, never retyped.
// Only `live` rows are exported for output; `pending` is exposed solely for the guard test.
import raw from '../data/ship-countries.json';
import { EXPEDITED_DISCLAIMER } from './order-pricing.ts';

export interface ShipCountry {
	code: string;
	name: string;
	printSite: string;
	shippingRate: { value: string; currency: string };
	handlingDays: [number, number];
	transitDays: [number, number];
	/** Landed Ingram cost per copy (USD, tracked + duty-paid). Absent on US (free shipping baked in). */
	landed_cost_usd?: LandedCost;
	/** True in the farthest shipping band: net floor $10 per copy instead of $20 (Kevin 2026-11-08, 1A). */
	farBand?: boolean;
	/** 10+ physical copies go to a bulk quote (far band, and every country opened 2026-11-15 until bulk is studied) */
	bulkQuote?: boolean;
	/** Optional buyer-paid "Expedited delivery"; absent/null = not offered for this country. */
	fast?: FastOption | null;
	/** A forwarder route via a US address (Ukraine: Nova Poshta, Kevin 2026-11-25; Philippines: Buyandship, Kevin 2026-12-03). */
	forwarder?: Forwarder;
}
/**
 * FORWARDER ROUTE (Kevin 2026-11-25, Ukraine / Nova Poshta; the row's `forwarder._readme` has the full rule). Ingram ships
 * the order inside the US to the buyer's forwarder address; the forwarder carries it on and the buyer pays its fee, which a
 * per-ORDER Stripe credit covers where the route has one (UA only: Kevin 2026-12-03 "Ukhraine is in a war. PH is not").
 * No first-order 15% (`first_order: false`). Only `scope` SKUs ride it.
 * SCOPE is the ONE product setting (pmbuilder 2026-11-26, Kevin L3025 "a country provision for all products"):
 * 'all' = every physical product shipped to the country (books + Bibles, whoever the buyer is); 'bibles' = FHB Bible SKUs only.
 */
export type ForwarderScope = 'all' | 'bibles';
export const FORWARDER_SCOPES: readonly ForwarderScope[] = ['all', 'bibles'];
const CREDIT_KEYS = ['credit_cents', 'coupon', 'credit_name', 'credit_note'] as const;
/** The route's per-ORDER credit in cents; 0 = the route gives none (PH / Buyandship, Kevin 2026-12-03). */
export const forwarderCreditCents = (fw: Pick<Forwarder, 'credit_cents'>): number =>
	fw.credit_cents && fw.credit_cents > 0 ? fw.credit_cents : 0;
export interface Forwarder {
	id: string;
	name: string;
	printSite: string;
	method: string;
	ship_usd: number;
	ship_set_usd: number;
	sales_tax_rate: number;
	/** the per-ORDER credit, cents (Stripe amount_off coupon `coupon`). OPTIONAL as a block (Kevin 2026-12-03 "Why are we
	 *  giving $30 credit? Ukhraine is in a war. PH is not"; 2026-11-26 L3025 "ONLY Ukhraine checkout forms should show this
	 *  credit"): a route carries all four credit fields (UA / Nova Poshta) or none of them (PH / Buyandship: no coupon, no
	 *  credit line anywhere, nets with no credit deduction). Partial or a zero amount = malformed (buildLive). Read the
	 *  amount through forwarderCreditCents, never the field. */
	credit_cents?: number;
	coupon?: string;
	credit_name?: string;
	credit_note?: string;
	register_url: string;
	/** THE ADDRESS AT CHECKOUT (Kevin 2026-12-03 "Can't the order form for PH show You will need buyandship address to
	 *  continue?"): the buyer enters the RECEIVER's forwarder US address as the Stripe shipping address (Stripe allows US
	 *  only on this route), the forwarder code on address line 2. `warehouse` = the forwarder's US warehouse the address
	 *  must be (the shipper desk validates it at intake); `code_label` = what the route calls the line-2 code. */
	warehouse: { line1: string; city: string; state: string; postal_code: string };
	code_label: string;
	/** the destination as a sentence names it ("the Philippines"); absent = the country's name */
	country_text?: string;
	/** Optional who-pays sentence on the Stripe submit line, after the credit when the route has one (PH / Buyandship: the
	 *  RECEIVER is billed, no credit). Absent = the Nova Poshta wording (UA text unchanged). */
	fee_message?: string;
	/** net floor per copy AFTER the credit and Stripe's fee; a SKU below it is refused, never given a fee */
	floor_usd: number;
	first_order: boolean;
	scope: ForwarderScope;
	source: string;
	/** MEASURED landed USD per SKU (print + ship) x (1 + sales tax). A single-volume Bible absent here takes the route's dearest
	 *  measured Bible of its binding (marginGuard.forwarderBibleUsd, Kevin 2026-11-15 one engine rule); an unmeasured set is refused;
	 *  a book absent here is MODELLED (marginGuard.forwarderLandedUsd: US print model + ship_usd, x (1 + sales_tax_rate)). */
	landed_usd: Record<string, number>;
}
export interface FastOption {
	label: string;
	/** Full buyer-facing name at checkout; defaults to the label (the disclaimer lives in custom_text, Stripe caps names at 100 chars). */
	displayName?: string;
	/** OUR extra cost per copy, USD (rush print delta + faster tracked duty-paid method delta). */
	extra_usd: number;
	handlingDays: [number, number];
	transitDays: [number, number];
}
export interface LandedCost {
	hc: number;
	pb: number;
	/** Beloved Identity (96pp 5 x 8 B&W paperback) landed cost. Absent = not measured for this country,
	 *  and checkout then refuses that SKU there (fail closed). */
	bi?: number;
	/** FHB-BOOKS: any other book's own measured landed cost, keyed by its books.json landed_key (e.g. wai_pb). */
	[book: string]: number | string | undefined;
	basis: 'MEASURED' | 'ZONE_MAX';
}
export interface PendingCountry {
	status: 'PENDING';
	code: string;
	name: string;
	printSite: string | null;
	shippingRate: null;
	handlingDays?: null;
	transitDays?: null;
	/** Zone for pricing: Europe+UK | Middle East | Americas (non-US) | Asia-Pacific | Africa. */
	zone?: string;
	/** Ingram offers NO ship method here (shipper desk rate-table no_method): never live without a forwarder route. */
	no_method?: boolean;
	printSiteBasis?: 'MEASURED' | 'INFERRED';
	/** Measured IngramSpark qty-1 cost at the chosen site (hardcover EN / paperback ES), null = UNMEASURED. */
	ingram_cost_hc?: Record<string, unknown> | null;
	ingram_cost_pb?: Record<string, unknown> | null;
	ingram_cost_status?: 'MEASURED' | 'UNMEASURED';
	landed_cost_usd?: LandedCost;
	far_band?: boolean;
	forwarder?: Forwarder;
	/** Key into deliveryRoutes: dispatch + transit estimate + optional faster option. */
	route?: string;
	note?: string;
}
export interface DeliveryRoute {
	handlingDays: [number, number];
	transitDays: [number, number];
	fast: FastOption | null;
}

export const PENDING_COUNTRIES = raw.pending as unknown as readonly PendingCountry[];
export const PRINT_SITE_NAMES = raw.printSites as Record<string, string>;
export const DELIVERY_ROUTES = raw.deliveryRoutes as unknown as Record<string, DeliveryRoute>;

/**
 * THE LIVE SWITCH. `liveWave` in ship-countries.json lists the PENDING country codes that are live;
 * adding a code is the whole launch (one-line data change). Everything else (checkout, JSON-LD,
 * Merchant feed, copy) reads LIVE_COUNTRIES, so it follows. Pure and exported so a test can
 * exercise both states. An unknown, duplicate or US code throws: the build fails closed.
 */
export function buildLive(
	live: readonly ShipCountry[],
	pending: readonly PendingCountry[],
	wave: readonly string[],
	routes: Record<string, DeliveryRoute> = DELIVERY_ROUTES,
	wave2: readonly string[] = [],
): ShipCountry[] {
	// A first-wave country may carry its own measured Expedited option (US: Kevin 2026-11-14 '1A'); else none.
	const out: ShipCountry[] = live.map((c) => ({ ...c, farBand: false, fast: c.fast ?? null }));
	for (const code of [...wave, ...wave2]) {
		const p = pending.find((r) => r.code === code);
		if (!p) throw new Error(`liveWave: ${code} is not a pending country`);
		if (out.some((c) => c.code === code))
			throw new Error(`liveWave: ${code} is listed twice or already live`);
		const r = p.route ? routes[p.route] : undefined;
		if (!r || !p.printSite) throw new Error(`liveWave: ${code} has no route/printSite`);
		const fw = p.forwarder;
		// AX (2026-11-28): sold in the dropdown, every order parked NO_METHOD at the shipper desk. A country Ingram cannot
		// ship to is never on sale unless a forwarder route carries it (UA, Nova Poshta).
		if (p.no_method && !fw)
			throw new Error(
				`liveWave: ${code} has no Ingram ship method (no_method) and no forwarder route`,
			);
		if (
			fw &&
			!(
				// the credit block: all four fields with a positive amount (UA), or none of them at all (PH)
				(
					(CREDIT_KEYS.every((k) => fw[k] === undefined) ||
						(Number.isInteger(fw.credit_cents) &&
							(fw.credit_cents ?? 0) > 0 &&
							fw.coupon &&
							fw.credit_name &&
							fw.credit_note)) &&
					fw.code_label &&
					fw.warehouse?.line1 &&
					fw.warehouse.city &&
					/^[A-Z]{2}$/.test(fw.warehouse.state) &&
					/^\d{5}(-\d{4})?$/.test(fw.warehouse.postal_code) &&
					FORWARDER_SCOPES.includes(fw.scope) &&
					typeof fw.floor_usd === 'number' &&
					fw.landed_usd &&
					Object.values(fw.landed_usd).every((v) => typeof v === 'number' && v > 0)
				)
			)
		)
			throw new Error(`liveWave: ${code} has a malformed forwarder route`);
		out.push({
			code: p.code,
			name: p.name,
			printSite: p.printSite,
			shippingRate: { value: '0', currency: 'USD' },
			handlingDays: r.handlingDays,
			transitDays: r.transitDays,
			landed_cost_usd: p.landed_cost_usd,
			farBand: p.far_band === true,
			// Kevin 2026-11-15: opened for 1-9 copies; 10+ = contact us for bulk rates (phase 2).
			bulkQuote: p.far_band === true || wave2.includes(code),
			fast: r.fast,
			...(p.forwarder ? { forwarder: p.forwarder } : {}),
		});
	}
	return out;
}

export const LIVE_COUNTRIES = buildLive(
	raw.live as unknown as readonly ShipCountry[],
	PENDING_COUNTRIES,
	(raw as { liveWave?: string[] }).liveWave ?? [],
	DELIVERY_ROUTES,
	(raw as { liveWave2?: string[] }).liveWave2 ?? [],
);
export const SHIP_CODES: readonly string[] = LIVE_COUNTRIES.map((c) => c.code);

/** A live row is complete only when every field a checkout/schema/feed needs is present. */
export function validateRow(c: Partial<ShipCountry>): string[] {
	const e: string[] = [];
	if (!/^[A-Z]{2}$/.test(c.code ?? '')) e.push('code must be ISO 3166-1 alpha-2');
	if (!c.name) e.push('name');
	if (!c.printSite || !(c.printSite in PRINT_SITE_NAMES)) e.push('printSite must be US|UK|AU|UAE');
	if (
		!c.shippingRate ||
		!/^\d+(\.\d{1,2})?$/.test(c.shippingRate.value) ||
		!/^[A-Z]{3}$/.test(c.shippingRate.currency)
	)
		e.push('shippingRate {value,currency}');
	for (const k of ['handlingDays', 'transitDays'] as const) {
		const r = c[k];
		if (!Array.isArray(r) || r.length !== 2 || !(r[0] >= 0 && r[1] >= r[0]))
			e.push(`${k} [min,max]`);
	}
	return e;
}

export const countryFor = (code: unknown): ShipCountry | undefined =>
	typeof code === 'string' ? LIVE_COUNTRIES.find((c) => c.code === code.toUpperCase()) : undefined;

/**
 * FORWARDER ADDRESS AT CHECKOUT (Kevin 2026-12-03: "Can't the order form for PH show You will need buyandship address to
 * continue?" + "Did you redo Ukraine?"). The order form shows `forwarderNotice` the moment the ship-to is a forwarder
 * country (from the server: storeEngine.shipToCredit); the Stripe address box repeats it with the warehouse address
 * (`forwarderAddressMessage`), where the buyer enters the receiver's forwarder US address. No post-payment address email.
 */
export function forwarderNotice(fw: Forwarder, countryName: string): string {
	return `Orders to ${fw.country_text ?? countryName} ship through ${fw.name}. You will need the receiver's ${fw.name} US address and ${fw.code_label} to continue. The receiver registers free at ${fw.register_url}.`;
}
export function forwarderAddressMessage(fw: Forwarder, countryName: string): string {
	const w = fw.warehouse;
	return `${forwarderNotice(fw, countryName)} Enter that address here: the receiver's name, ${w.line1}, ${w.city}, ${w.state} ${w.postal_code}, United States, with their ${fw.code_label} on address line 2. ${fw.name} delivers it on to ${fw.country_text ?? countryName}.`;
}
/**
 * HOW A FORWARDER ORDER SHIPS, in place of "Free standard shipping" (deploy-1 directive 2026-12-03 19:28Z: the box said
 * "Free standard shipping" above "Shipping & handling $30.99" and "-$30.00 Buyandship delivery credit", a contradiction
 * to a buyer). The order forms show this line (from the server, via storeEngine.shipToCredit `via`) beside the handling
 * and credit amounts; the Stripe shipping option is named from it too. Never says "free".
 */
export function forwarderShipVia(fw: Forwarder): string {
	return `Shipped through ${fw.name} to the receiver's US address`;
}

const cents = (v: string) => Math.round(Number(v) * 100);

// EXPEDITED DELIVERY PRICE (Kevin 2026-11-08: "pay extra for expedited delivery (1 line item - cost)
// which covers faster print and shipping where available. This should cover our added cost + 10%").
// price = our extra cost x copies x 1.10, grossed up for the Stripe fee on it
// (4.4% + $0.30, the same constants as the margin floor), rounded UP to a .99 price point.
// A flat per-order rate cannot follow the cart, so checkout passes the copy count and the extra
// scales with it: a 20-copy order never has us paying for the rush.
export const FAST_MARKUP = 1.1;
const STRIPE_PCT = 0.044;
const STRIPE_FIXED = 0.3;
export function fastPriceCents(extraUsdPerCopy: number, copies = 1): number {
	const gross =
		(FAST_MARKUP * extraUsdPerCopy * Math.max(1, copies) + STRIPE_FIXED) / (1 - STRIPE_PCT);
	// Smallest n + 0.99 that is >= gross; the epsilon stops float noise bumping an exact .99 a dollar.
	const n = Math.ceil(gross - 0.99 - 1e-9);
	return n * 100 + 99;
}

/**
 * HARDCOVER PRINT TIME (plan s8d #1, MEASURED pmshipping mp-shipdata-RESULT 2026-12-19, desk.db live Ingram drop-ships
 * 10-14..12-15): placed-to-ship paperback n=61 p50 4 / p80 5 business days (the US row's [3,5] holds); hardcover n=31
 * p50 9 / p80 9 business days (max 14.5 calendar days), so a hardcover never takes the country's paperback handling.
 */
export const HARDCOVER_HANDLING_DAYS: readonly [number, number] = [9, 10];

/** Business days from order to delivery for standard shipping to `code`: handling (a hardcover at least
 *  HARDCOVER_HANDLING_DAYS) + the country's transit. null = not a live country. The book page and the Stripe estimate
 *  both read this, so they never disagree. */
export function deliveryEstimate(
	code: unknown,
	hardcover = false,
	countries: readonly ShipCountry[] = LIVE_COUNTRIES,
): [number, number] | null {
	const c =
		typeof code === 'string' ? countries.find((x) => x.code === code.toUpperCase()) : undefined;
	if (!c) return null;
	const h = hardcover
		? ([
				Math.max(c.handlingDays[0], HARDCOVER_HANDLING_DAYS[0]),
				Math.max(c.handlingDays[1], HARDCOVER_HANDLING_DAYS[1]),
			] as const)
		: c.handlingDays;
	return [h[0] + c.transitDays[0], h[1] + c.transitDays[1]];
}

// ── BASE SHIPPING RULE (TBL; Kevin 2026-12-19 02:01Z "1 B we pay base shipping over $35"; 2026-12-23 L5560 222-10) ─────
// The buyer pays shipping; SMP pays BASE (standard) shipping when the order's book subtotal is $35.00 OR MORE. The
// faster / upgraded option stays the buyer's (checkoutShippingForm option 1, unchanged). Applied by the engine's
// checkoutForm ONLY for a caller that passes the rule in its deps (TBL's store glue): SMP and FHB windows are untouched.
// Kevin 2026-12-23 L5560 "10 Follow industry best practice." -> ship-222 item 7 "$35+ stays free basic": the threshold is
// INCLUSIVE (exactly $35.00 ships free, the usual "free shipping on orders $35+"), and the US buyer pays a flat $3.99
// per order under it (deploy 17:55Z: standard flat book rate; covers Ingram Basic $3.49 + $0.50/book, MEASURED mp23).
// A country absent from buyerBaseCents is NOT RULED: its standard option is left exactly as checkoutShippingForm made it.
export interface BaseShippingRule {
	/** SMP pays base shipping when the order's book subtotal is AT LEAST this many cents (inclusive >=) */
	smpPaysFromCents: number;
	/** what the BUYER pays for base shipping under the threshold, cents, per country code; a country absent =
	 *  not ruled = its standard option is left exactly as checkoutShippingForm made it */
	buyerBaseCents: Readonly<Record<string, number>>;
}
export const TBL_BASE_SHIPPING: BaseShippingRule = {
	smpPaysFromCents: 3500,
	buyerBaseCents: { US: 399 },
};
/** The standard option's amount, cents, under `rule` for an order to `country` whose books total `subtotalCents`:
 *  0 = SMP pays (subtotal at or over the threshold), the ruled buyer rate otherwise; null = the rule has no rate for
 *  this country (leave the option as it is). */
export function baseShippingCents(
	rule: BaseShippingRule,
	country: unknown,
	subtotalCents: number,
): number | null {
	const cc = String(country ?? '').toUpperCase();
	const rate = Object.hasOwn(rule.buyerBaseCents, cc) ? rule.buyerBaseCents[cc] : undefined;
	if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0) return null;
	return subtotalCents >= rule.smpPaysFromCents ? 0 : rate;
}

/**
 * Stripe Checkout form fields for one destination country. Hosted Checkout cannot vary shipping
 * rates by address (dynamic shipping options are embedded-form/Elements only), so the buyer picks
 * the country BEFORE checkout and each Session allows exactly that country with that country's
 * rates: option 0 is FREE standard shipping (the default), option 1, where the country has one,
 * is the buyer-paid "Expedited delivery". Adaptive Pricing is on (3A): one price in local currency.
 * `copies` = physical volumes in the cart, for the faster option's price. Returns null for a
 * country that is not live (pending, unknown, missing).
 */
export function checkoutShippingForm(
	code: unknown,
	copies = 1,
	countries: readonly ShipCountry[] = LIVE_COUNTRIES,
	/** a hardcover in the cart: the standard option's estimate uses HARDCOVER_HANDLING_DAYS (deliveryEstimate) */
	hardcover = false,
): Record<string, string | number> | null {
	const c =
		typeof code === 'string' ? countries.find((x) => x.code === code.toUpperCase()) : undefined;
	if (!c) return null;
	const opt = (
		i: number,
		name: string,
		amount: number,
		hd: readonly [number, number],
		td: readonly [number, number],
	) => {
		const p = `shipping_options[${i}][shipping_rate_data]`;
		return {
			[`${p}[type]`]: 'fixed_amount',
			[`${p}[fixed_amount][amount]`]: amount,
			[`${p}[fixed_amount][currency]`]: c.shippingRate.currency.toLowerCase(),
			[`${p}[display_name]`]: name,
			[`${p}[tax_behavior]`]: 'exclusive',
			[`${p}[tax_code]`]: 'txcd_92010001',
			[`${p}[delivery_estimate][minimum][unit]`]: 'business_day',
			[`${p}[delivery_estimate][minimum][value]`]: hd[0] + td[0],
			[`${p}[delivery_estimate][maximum][unit]`]: 'business_day',
			[`${p}[delivery_estimate][maximum][value]`]: hd[1] + td[1],
		};
	};
	const free = cents(c.shippingRate.value) === 0;
	return {
		'shipping_address_collection[allowed_countries][0]': c.code,
		// Phone is REQUIRED by Checkout when enabled; E.164 guaranteed except wallet payments.
		'phone_number_collection[enabled]': 'true',
		// 3A: one price in the buyer's local currency (tested compatible: aeo-state/fhb-adaptive-pricing-2ka-20261108.json).
		'adaptive_pricing[enabled]': 'true',
		...opt(
			0,
			free ? (c.code === 'US' ? 'Free shipping' : 'Free standard shipping') : 'Shipping',
			cents(c.shippingRate.value),
			hardcover
				? ([
						Math.max(c.handlingDays[0], HARDCOVER_HANDLING_DAYS[0]),
						Math.max(c.handlingDays[1], HARDCOVER_HANDLING_DAYS[1]),
					] as const)
				: c.handlingDays,
			c.transitDays,
		),
		...(c.fast
			? opt(
					1,
					c.fast.displayName ?? c.fast.label,
					fastPriceCents(c.fast.extra_usd, copies),
					c.fast.handlingDays,
					c.fast.transitDays,
				)
			: {}),
		// Shown above the address form: local format guidance + why we need a phone.
		'custom_text[shipping_address][message]':
			'Enter the address exactly as the local post or courier writes it, and a phone number with country code: international carriers often call to confirm delivery.',
		// The expedited disclaimer, beside the buyer's final click (only where the option exists).
		// The expedited disclaimer, beside the buyer's final click (only where the option exists). No email address is
		// ever printed (Kevin 2026-11-15: "We do not post our emails").
		// + Kevin 2026-11-24 seller line (the engine form sets it alone when there is no disclaimer).
		...(c.fast
			? {
					'custom_text[submit][message]': `${EXPEDITED_DISCLAIMER} Sold and shipped by Spirit Media Publishing.`,
				}
			: {}),
	};
}

const q = (r: readonly [number, number]) => ({
	'@type': 'QuantitativeValue',
	minValue: r[0],
	maxValue: r[1],
	unitCode: 'DAY',
});

/** schema.org OfferShippingDetails for one rate: free standard (default, listed first) or the faster option. */
const detail = (
	c: ShipCountry,
	name: string,
	value: string,
	hd: readonly [number, number],
	td: readonly [number, number],
) => ({
	'@type': 'OfferShippingDetails',
	name,
	shippingRate: { '@type': 'MonetaryAmount', value, currency: c.shippingRate.currency },
	shippingDestination: { '@type': 'DefinedRegion', addressCountry: c.code },
	deliveryTime: {
		'@type': 'ShippingDeliveryTime',
		handlingTime: q(hd),
		transitTime: q(td),
	},
});
/** The default (free standard) detail for one country. */
export const offerShippingDetails = (c: ShipCountry, handlingCents = 0) =>
	detail(
		c,
		'Standard',
		// The per-copy International handling fee at LIST price is part of what Google sees as the
		// shipping rate (Kevin 2026-11-08, PM ruling); unchanged where list price already clears the floor.
		handlingCents > 0
			? ((cents(c.shippingRate.value) + handlingCents) / 100).toFixed(2)
			: c.shippingRate.value,
		c.handlingDays,
		c.transitDays,
	);
/**
 * Every OfferShippingDetails for one country: the free standard rate only. The paid expedited option
 * is a checkout-time choice priced per order; its price (and anything behind it) never goes into the
 * page's structured data (Kevin 2026-11-08).
 */
export const offerShippingDetailsAll = (c: ShipCountry) => [offerShippingDetails(c)];
/** Single object when one detail overall (back-compatible), array otherwise. */
export const shippingDetailsForOffers = (countries: readonly ShipCountry[] = LIVE_COUNTRIES) => {
	const l = countries.flatMap(offerShippingDetailsAll);
	return l.length === 1 ? l[0] : l;
};

/** Visible copy, derived from the live list so it can never claim a country we do not serve. */
export function shipsLine(): string {
	if (LIVE_COUNTRIES.length === 1)
		return `Free shipping across ${LIVE_COUNTRIES[0].name === 'United States' ? 'the United States' : LIVE_COUNTRIES[0].name}.`;
	const sites = [...new Set(LIVE_COUNTRIES.map((c) => PRINT_SITE_NAMES[c.printSite]))];
	const list = sites.length > 1 ? `${sites.slice(0, -1).join(', ')} and ${sites.at(-1)}` : sites[0];
	const fast = LIVE_COUNTRIES.some((c) => c.fast)
		? ' Optional expedited delivery is offered at checkout.'
		: '';
	// Outside the US a per-copy handling fee applies where our cost needs it; say so wherever the
	// shipping promise is made (no drip pricing: the exact fee shows on the order form before checkout).
	const fee = LIVE_COUNTRIES.some((c) => c.code !== 'US')
		? ' Outside the United States any international handling fee for your country is shown on the order form before checkout.'
		: '';
	return `Free standard shipping worldwide from print sites in ${list}.${fee}${fast}`;
}
/** The raw facts behind shipsLine()/shipsToSentence(), so a page in another language can rebuild them
 *  from its own string table (src/lib/orderStrings.ts shipsText). Emitted as data-ships. */
export const shipsParts = () => ({
	sites: [...new Set(LIVE_COUNTRIES.map((c) => c.printSite))].map((s) =>
		s === 'UK' ? 'GB' : s === 'UAE' ? 'AE' : s,
	),
	countries: LIVE_COUNTRIES.map((c) => c.code),
	fee: LIVE_COUNTRIES.some((c) => c.code !== 'US'),
	fast: LIVE_COUNTRIES.some((c) => c.fast),
});
export const shipsToList = (): string => LIVE_COUNTRIES.map((c) => c.name).join(', ');
/** True when every live country ships free (today: US). Drives "Free shipping" wording. */
export const allFreeShipping = (): boolean =>
	LIVE_COUNTRIES.every((c) => Number(c.shippingRate.value) === 0);
/** Second visible line: the countries, only when there is more than one to list. */
export const shipsToSentence = (): string =>
	LIVE_COUNTRIES.length > 1 ? `Ships to: ${shipsToList()}.` : '';
