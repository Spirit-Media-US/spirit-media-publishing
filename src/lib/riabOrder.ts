// BUILD-CHECK: searched tool-inventory.py bulk tier autographed signed donation checkout riab (2026-11-20)
// NEAREST: src/store-engine/lib/storeEngine.ts checkoutForm + order-pricing.ts (the ONE store engine; this module CALLS it)
// NOT-REUSED-BECAUSE: the engine is byte-synced to FHB (MANIFEST.json + store-engine-sync test) and puts books on NO
//   volume ladder; RIAB's own ladder/signed split is SMP-only, so it wraps the engine's form instead of forking it.
// APPROVED-BY: Kevin 2026-11-20 00:20Z "1-3 go" (RIAB checkout hand-off to the SMP store seat, kevin-decisions.md)
//
// RAISED IN A BARN — the branded SMP checkout for Van Eure's book (pmseoaeo 2026-11-20; Kevin 2026-11-19 23:45Z "do it
// 100% same as FHB ... branding is customized for RIAB by Van Eure", 2026-11-20 00:05Z "same price with donation to
// charity box ... 1 check out", 00:20Z domain = raisedinabarn.org). Every Buy button on raisedinabarn.org LINKS to
// /checkout/raised-in-a-barn/ on SMP (no cross-origin POST), which posts /store-checkout with brand 'riab'.
//
// SMP-ONLY on purpose: src/store-engine/ is byte-synced to FHB, so nothing RIAB lives there. functions/store-checkout.ts
// takes the engine's own Stripe form (shipping, tax, Option C tags, author-sale metadata, far-band refusals unchanged)
// and this module changes only what is RIAB's: the bulk ladder, the autographed split, the branded text, the cancel URL.
//
//  (d) BULK, Kevin 2026-11-12 table (HB $29.99 / PB $19.99): 15/20/25/30/40% at 25/50/100/250/500 copies, HB + PB
//      counted TOGETHER (mix and match, like the FHB ladder), US only (bookmark: "US bulk order discounts"). Below 25
//      = LIST PRICE. NO FIRST-ORDER 15% ON RIAB, ever (Kevin 2026-11-20 ~05:00Z "needs our SMP order form without the
//      discount"; other SMP books keep the store-wide 15%): /store-checkout never hands the engine a RIAB buyer's email
//      (so no first-order lookup runs) and brandRiabForm strips any coupon and re-prices every line from riabQuote.
//  (b) AUTOGRAPHED, Kevin 11-20 00:05Z "same price": a signed copy is the SAME SKU at the SAME price, carried as its
//      own line + metadata[signed]. ROUTE (Kevin 2026-11-20 ~15:20Z "5. Van signs! SMP ships! Stop asking. You take
//      the orders. I will get these fulfilled."): RIAB_SIGNED_ROUTE = SMP manual fulfilment, NEVER Ingram. The order
//      notice to kevin@ is the store's existing one (FHB functions/print-webhook.ts, Mailgun, SMP Orders): it lists
//      metadata[breakdown] under "Editions" and prints an "Ingram order lines" ISBN row ONLY for a SKU in BOOK_SKUS.
//      So brandRiabForm writes signed copies into the breakdown under their own readable key (RIAB_SIGNED_KEY,
//      deliberately NOT a BOOK_SKUS key): the notice lists them, the Ingram lines carry only unsigned copies.
//  (c) GIFT TO CHARITY (Kevin 2026-11-20 ~16:10Z "we want to offer all order option to make OPTIONAL donation to
//      charity asking them to designate to: CF, FOH, or 50/50 to both. This can be toggle option if they want to give";
//      ~16:20Z "receipted from spirit media charities with 100% going to the charities"; ~16:30Z "100% of the amount
//      received --- Example: $100 if fees paid or $97 if not"). ONE checkout: the books stay on SMP; the gift rides the
//      same Stripe session as its own line and is TRANSFERRED to Spirit Media Charities' Stripe account as a Connect
//      connected account (destination charge, payment_intent_data[transfer_data][amount] = the gift only). The card fee
//      on the gift is NEVER absorbed by SMP: the buyer may tick "cover the card fee" (+riabFeeCover), else the fee comes
//      out of the gift (riabGiftPlan.transfer_cents). Gift money NEVER stays in SMP's account.
//      SWITCH: closed until SMC is a connected account of the SMP store platform. The server opens only when
//      SMC_CONNECTED_ACCOUNT (acct_...) is bound; the form shows the gift box only when RIAB_GIFT_UI_OPEN is true (or on
//      a preview host / ?gift=preview, which still posts to the closed server). 2026-11-20 16:45Z MEASURED: the SMP store
//      account has 0 connected accounts, so both stay closed. Turn-on = bind SMC_CONNECTED_ACCOUNT + flip the constant.

import riabXmasAirGrid from '../data/riab-xmas-air.json' with { type: 'json' };
import bookSkus from '../store-engine/data/book-skus.json' with { type: 'json' };
import { packBreakdown, unitAfter } from '../store-engine/lib/order-pricing.ts';
import { BOOK_TAX_CODE, EBOOK_SKUS } from '../store-engine/lib/storeEngine.ts';

export const RIAB_SLUG = 'raised-in-a-barn';
export const RIAB_BRAND = 'riab';
/** The store site the session is tagged with (STORE_SITES: vaneure -> window smp); vaneure.com forwards to RIAB. */
export const RIAB_SITE = 'vaneure';
export const RIAB_RETURN_PATH = '/checkout/raised-in-a-barn/';
export const RIAB_AUTHOR = 'Van Eure';
export const RIAB_HB = 'raised-in-a-barn-hb';
export const RIAB_PB = 'raised-in-a-barn-pb';
/** The SKUs the branded form may post: each print SKU, and its autographed twin (same SKU, same price). */
export const RIAB_INPUTS = [RIAB_HB, `${RIAB_HB}-signed`, RIAB_PB, `${RIAB_PB}-signed`] as const;
/** Over this many copies the buyer calls us. */
export const RIAB_MAX_COPIES = 5000;
/** Where signed copies go (Kevin 2026-11-20 "Van signs! SMP ships!"): SMP fulfils by hand; never an Ingram line. */
export const RIAB_SIGNED_ROUTE = 'smp_manual_van_signs';
/** The breakdown key of a signed copy: what the order notice (kevin@) and the buyer's confirmation print for it, as the
 *  existing webhook prints an unknown key verbatim. Never a BOOK_SKUS key, so it can never become an Ingram line. */
export const RIAB_SIGNED_KEY: Record<string, string> = {
	'raised-in-a-barn-hb': 'Raised-in-a-Barn-Hardback-AUTOGRAPHED-by-Van-Eure',
	'raised-in-a-barn-pb': 'Raised-in-a-Barn-Paperback-AUTOGRAPHED-by-Van-Eure',
};

/** Kevin 2026-11-12 table, highest first. */
export const RIAB_TIERS: readonly { min: number; pct: number }[] = [
	{ min: 500, pct: 40 },
	{ min: 250, pct: 30 },
	{ min: 100, pct: 25 },
	{ min: 50, pct: 20 },
	{ min: 25, pct: 15 },
];
/** The bulk percent for `copies` (HB + PB together) shipping to `country`; 0 below 25 and outside the US. */
export const riabTierPct = (copies: number, country = 'US'): number =>
	String(country).toUpperCase() !== 'US' ? 0 : (RIAB_TIERS.find((t) => copies >= t.min)?.pct ?? 0);

const SKUS = (
	bookSkus as { skus: Record<string, { list_cents: number; format: string; checkout_img: string }> }
).skus;
export const riabList = (sku: string): number => SKUS[sku].list_cents;
/** The eBook row on the public form (Kevin 2026-12-12 "This still does not show the book"): list price, no bulk tiers.
 *  It checks out ALONE through the plain SMP eBook path (engine ebookCheckoutForm refuses eBook + print together). */
export const RIAB_EBOOK = 'raised-in-a-barn-ebook';
/** the eBook's list price, from the engine's eBook registry (the price ebookCheckoutForm charges) */
export const riabEbookList = (): number => EBOOK_SKUS[RIAB_EBOOK].listCents;
/** The eBook's only accepted return path at the engine (its book page); the cancel lands there. */
export const RIAB_EBOOK_RETURN_PATH = '/books/raised-in-a-barn/';
/** The format words BUYERS see on the RIAB form (Kevin 2026-12-12: the hardback is "Hardback with dustjacket").
 *  Also the Stripe line name + description (Kevin via deploy 17:52Z: "everywhere buyers see it"); metadata keeps format=Hardback. */
export const RIAB_FORMAT_LABEL: Record<string, string> = {
	[RIAB_HB]: 'Hardback with dustjacket',
	[RIAB_PB]: 'Paperback',
	[RIAB_EBOOK]: 'eBook',
};

export type RiabLine = { sku: string; signed: boolean; qty: number; unit_cents: number };
export type RiabQuote = { copies: number; pct: number; lines: RiabLine[]; subtotal: number };

/** Parse the branded form's counts: whole, non-negative, RIAB inputs only. null = invalid. */
export function riabCounts(
	raw: Record<string, unknown> | undefined,
): Record<string, number> | null {
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(raw ?? {})) {
		const n = Number(v);
		if (!(RIAB_INPUTS as readonly string[]).includes(k)) {
			if (n > 0) return null; // anything else in a RIAB cart is refused, never silently dropped
			continue;
		}
		if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) return null;
		out[k] = n;
	}
	return out;
}

/** The real print SKUs the engine prices and ships: a signed copy is its format's SKU. */
export const engineCounts = (counts: Record<string, number>): Record<string, number> => ({
	[RIAB_HB]: (counts[RIAB_HB] ?? 0) + (counts[`${RIAB_HB}-signed`] ?? 0),
	[RIAB_PB]: (counts[RIAB_PB] ?? 0) + (counts[`${RIAB_PB}-signed`] ?? 0),
});

/** The price the buyer sees and the server charges: list x qty, less the bulk tier (or, in RESELLER mode only, the flat
 *  reseller 40%). Same arithmetic both sides. The public ladder never sees the reseller percent. */
export function riabQuote(
	counts: Record<string, number>,
	country = 'US',
	reseller = false,
): RiabQuote {
	const copies = RIAB_INPUTS.reduce((s, k) => s + (counts[k] ?? 0), 0);
	const pct =
		reseller && String(country).toUpperCase() === 'US' && copies >= RIAB_RESELLER_MIN
			? RIAB_RESELLER_PCT
			: riabTierPct(copies, country);
	const lines: RiabLine[] = [];
	for (const sku of [RIAB_HB, RIAB_PB]) {
		for (const signed of [false, true]) {
			const qty = counts[signed ? `${sku}-signed` : sku] ?? 0;
			if (qty > 0) lines.push({ sku, signed, qty, unit_cents: unitAfter(riabList(sku), pct) });
		}
	}
	return { copies, pct, lines, subtotal: lines.reduce((s, l) => s + l.unit_cents * l.qty, 0) };
}

// (e) RESELLER / WHOLESALE (Kevin 2026-12-04, kevin-decisions L3918-L3921, pmseoaeo): a shop or gift shop with a
//     state-issued resale number buys at 40% off list (HB $29.99 -> $17.99, PB $19.99 -> $11.99), MINIMUM 10 copies, HB + PB
//     mixed, no dozens pricing, card at checkout only (no invoicing / net terms / credit), NO sales tax (the Stripe customer
//     is created tax_exempt=exempt, so Stripe Tax records the sale as exempt instead of silently skipping tax). The buyer
//     gives business name, issuing state and resale number; the certificate UPLOAD is OPTIONAL ("or email it to us").
//     Customer text: certificate required before shipment. INTERNALLY the order ships on payment (Kevin L3921 "privately
//     ship ASAP. If it is issue we have 90 days"): the order notice flags a missing certificate so staff chase it.
//     GATED: the 40% applies ONLY when the payload says reseller AND the reseller fields validate. Never the public form.
export const RIAB_RESELLER_PCT = 40;
export const RIAB_RESELLER_MIN = 10;
/** Customer-facing certificate sentence (Kevin 2026-12-04 ruling, verbatim). */
export const RIAB_RESELLER_CERT_COPY =
	'A completed resale certificate (NC Form E-595E or the multistate/Streamlined certificate) is required before shipment.';
/** Where a certificate is stored: the store's PRIVATE R2 bucket (binding STORE_EBOOK), under this prefix. Never public. */
export const RIAB_CERT_PREFIX = 'resale-certificates/riab/';
export const RIAB_CERT_MAX_BYTES = 5 * 1024 * 1024;
export const RIAB_CERT_TYPES: Record<string, string> = {
	'application/pdf': 'pdf',
	'image/jpeg': 'jpg',
	'image/png': 'png',
};
/** US states + DC (the issuing state of the resale number). */
export const US_STATES: Record<string, string> = {
	AL: 'Alabama',
	AK: 'Alaska',
	AZ: 'Arizona',
	AR: 'Arkansas',
	CA: 'California',
	CO: 'Colorado',
	CT: 'Connecticut',
	DE: 'Delaware',
	DC: 'District of Columbia',
	FL: 'Florida',
	GA: 'Georgia',
	HI: 'Hawaii',
	ID: 'Idaho',
	IL: 'Illinois',
	IN: 'Indiana',
	IA: 'Iowa',
	KS: 'Kansas',
	KY: 'Kentucky',
	LA: 'Louisiana',
	ME: 'Maine',
	MD: 'Maryland',
	MA: 'Massachusetts',
	MI: 'Michigan',
	MN: 'Minnesota',
	MS: 'Mississippi',
	MO: 'Missouri',
	MT: 'Montana',
	NE: 'Nebraska',
	NV: 'Nevada',
	NH: 'New Hampshire',
	NJ: 'New Jersey',
	NM: 'New Mexico',
	NY: 'New York',
	NC: 'North Carolina',
	ND: 'North Dakota',
	OH: 'Ohio',
	OK: 'Oklahoma',
	OR: 'Oregon',
	PA: 'Pennsylvania',
	RI: 'Rhode Island',
	SC: 'South Carolina',
	SD: 'South Dakota',
	TN: 'Tennessee',
	TX: 'Texas',
	UT: 'Utah',
	VT: 'Vermont',
	VA: 'Virginia',
	WA: 'Washington',
	WV: 'West Virginia',
	WI: 'Wisconsin',
	WY: 'Wyoming',
};
export type RiabReseller = {
	business: string;
	state: string;
	resale_number: string;
	cert: { bytes: Uint8Array; type: string; ext: string } | null;
};
/** The reseller block of a RIAB payload: the plan or the refusal. Runs before any Stripe call or upload. */
export function riabResellerPlan(
	p: { reseller?: unknown },
	copies: number,
): RiabReseller | { error: string; message: string } {
	const r = (p.reseller ?? {}) as Record<string, unknown>;
	if (copies < RIAB_RESELLER_MIN)
		return {
			error: 'reseller_minimum',
			message: `Reseller orders start at ${RIAB_RESELLER_MIN} copies (hardback and paperback combined).`,
		};
	const business = String(r.business ?? '')
		.trim()
		.replace(/\s+/g, ' ');
	if (business.length < 2 || business.length > 100)
		return { error: 'reseller_business', message: 'Please enter your business name.' };
	const state = String(r.state ?? '')
		.trim()
		.toUpperCase();
	if (!Object.hasOwn(US_STATES, state))
		return {
			error: 'reseller_state',
			message: 'Please choose the state that issued your resale number.',
		};
	const resale_number = String(r.resale_number ?? '').trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9 ./-]{2,39}$/.test(resale_number))
		return {
			error: 'reseller_number',
			message: 'Please enter your state-issued resale (sales tax exemption) number.',
		};
	let cert: RiabReseller['cert'] = null;
	const c = r.certificate as { type?: unknown; data?: unknown } | undefined;
	if (c && c.data) {
		const type = String(c.type ?? '');
		const ext = RIAB_CERT_TYPES[type];
		if (!ext)
			return {
				error: 'reseller_cert_type',
				message: 'The certificate must be a PDF, JPG or PNG file.',
			};
		let bytes: Uint8Array;
		try {
			const bin = atob(String(c.data));
			bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
		} catch {
			return {
				error: 'reseller_cert_bad',
				message: 'The certificate file could not be read. Please try again or email it to us.',
			};
		}
		if (bytes.length < 1 || bytes.length > RIAB_CERT_MAX_BYTES)
			return { error: 'reseller_cert_size', message: 'The certificate file must be under 5 MB.' };
		cert = { bytes, type, ext };
	}
	return { business, state, resale_number, cert };
}

const DONATION_MIN_CENTS = 100;
const DONATION_MAX_CENTS = 1_000_000;
/** The visitor-facing gift box. false = hidden on production (Connect does not exist yet, 2026-11-20). */
export const RIAB_GIFT_UI_OPEN = false;

/** Autographed copies are NOT sold online (Kevin 2026-11-22 ~05:00Z "The site will also NOT offer autograph copies.
 *  Right now the only way to get an autograph copy is at the Angus Barn." — supersedes the 11-20 signed route). The form
 *  no longer shows the signed rows; this refuses a stale page or a hand-made request that still posts one. */
export const RIAB_SIGNED_OPEN = false;
export function riabSignedRefusal(counts: Record<string, number>): Record<string, string> | null {
	if (RIAB_SIGNED_OPEN) return null;
	const signed = (counts[`${RIAB_HB}-signed`] ?? 0) + (counts[`${RIAB_PB}-signed`] ?? 0);
	return signed > 0
		? {
				error: 'autographed_not_online',
				message: 'Autographed copies are available only at the Angus Barn.',
			}
		: null;
}
export const SMC_NAME = 'Spirit Media Charities';
/** Spirit Media Charities (DBA SM Gives), 501(c)(3) effective 2022-12-05. */
export const SMC_EIN = '88-4352701';
export const RIAB_DESIGNATIONS = {
	cf: 'Cheyenne Foundation',
	foh: 'Foundation of Hope',
	split: 'Split 50/50: Cheyenne Foundation and Foundation of Hope',
} as const;
export type RiabDesignation = keyof typeof RIAB_DESIGNATIONS;
/** Kevin's wording (addendums 1 + 3, 2026-11-20): on the form, the Stripe line and both emails. */
export const RIAB_GIFT_COPY =
	'Receipted by Spirit Media Charities, a 501(c)(3). 100% of the amount Spirit Media Charities receives goes to the charity you choose (Cheyenne Foundation, Foundation of Hope, or split 50/50).';
/** Stripe's standard US card rate, percent part, in basis points. The fixed 30c is paid once per order by the books. */
export const STRIPE_CARD_BP = 290;
/** What the buyer adds so that, after Stripe's percentage fee on the gift + cover, the charity still receives the gift. */
export const riabFeeCover = (giftCents: number): number =>
	Math.ceil((giftCents * STRIPE_CARD_BP) / (10_000 - STRIPE_CARD_BP));
/** Stripe's percentage fee on an amount (what comes out of an uncovered gift). */
export const riabCardFee = (cents: number): number => Math.round((cents * STRIPE_CARD_BP) / 10_000);
/** Each charity's share of `cents` for a designation (split: Cheyenne Foundation takes the odd cent). */
export function riabShares(
	designation: RiabDesignation,
	cents: number,
): { cf: number; foh: number } {
	if (designation === 'cf') return { cf: cents, foh: 0 };
	if (designation === 'foh') return { cf: 0, foh: cents };
	const foh = Math.floor(cents / 2);
	return { cf: cents - foh, foh };
}
export type RiabEnv = {
	/** Spirit Media Charities' Stripe account as a CONNECTED account of the SMP store platform (acct_...). Unset today. */
	SMC_CONNECTED_ACCOUNT?: string;
};
export type RiabGiftPlan = {
	gift_cents: number;
	designation: RiabDesignation;
	fee_covered: boolean;
	fee_cover_cents: number;
	/** what the donor gives (gift + cover): the receipt amount */
	total_cents: number;
	/** what Spirit Media Charities receives */
	transfer_cents: number;
	account: string;
};
type Refusal = { error: string; message: string };
const smcAccount = (env: RiabEnv) =>
	/^acct_[A-Za-z0-9]+$/.test(String(env.SMC_CONNECTED_ACCOUNT ?? ''))
		? String(env.SMC_CONNECTED_ACCOUNT)
		: '';

/** The gift on this order: null = no gift, a Refusal, or the plan. Every refusal runs before any Stripe call. */
export function riabGiftPlan(
	p: { donation_cents?: unknown; designation?: unknown; fee_cover?: unknown },
	env: RiabEnv,
): RiabGiftPlan | Refusal | null {
	const cents = p.donation_cents;
	if (cents === undefined || cents === null || cents === '' || Number(cents) === 0) return null;
	const n = Number(cents);
	if (!Number.isInteger(n) || n < DONATION_MIN_CENTS || n > DONATION_MAX_CENTS || n % 100 !== 0)
		return {
			error: 'invalid_donation',
			message: 'Please enter a whole-dollar gift between $1 and $10,000.',
		};
	const d = String(p.designation ?? '');
	if (!Object.hasOwn(RIAB_DESIGNATIONS, d))
		return {
			error: 'designation_required',
			message:
				'Please choose where your gift goes: Cheyenne Foundation, Foundation of Hope, or split 50/50.',
		};
	const account = smcAccount(env);
	if (!account)
		return {
			error: 'donation_unavailable',
			message: 'Gifts to charity open soon. Nothing was charged.',
		};
	const fee_covered = p.fee_cover === true || p.fee_cover === 'true' || p.fee_cover === 1;
	const fee_cover_cents = fee_covered ? riabFeeCover(n) : 0;
	return {
		gift_cents: n,
		designation: d as RiabDesignation,
		fee_covered,
		fee_cover_cents,
		total_cents: n + fee_cover_cents,
		transfer_cents: fee_covered ? n : n - riabCardFee(n),
		account,
	};
}
/** Back-compat: why a donation cannot be taken (null = none asked, or it can be taken). */
export function donationRefusal(
	cents: unknown,
	env: RiabEnv,
	extra: { designation?: unknown; fee_cover?: unknown } = {},
) {
	const r = riabGiftPlan({ donation_cents: cents, ...extra }, env);
	return r && 'error' in r ? r : null;
}

/** Add the gift to a branded RIAB form: its own line(s), the transfer to SMC, the metadata. Book lines untouched. */
export function addRiabGift(form: Form, g: RiabGiftPlan): Form {
	let li = 0;
	while (form[`line_items[${li}][quantity]`] !== undefined) li++;
	const line = (name: string, cents: number, description: string) => {
		Object.assign(form, {
			[`line_items[${li}][quantity]`]: 1,
			[`line_items[${li}][price_data][currency]`]: 'usd',
			[`line_items[${li}][price_data][unit_amount]`]: cents,
			[`line_items[${li}][price_data][tax_behavior]`]: 'exclusive',
			[`line_items[${li}][price_data][product_data][name]`]: name,
			[`line_items[${li}][price_data][product_data][description]`]: description,
			[`line_items[${li}][price_data][product_data][tax_code]`]: 'txcd_00000000',
		});
		li++;
	};
	line(`Gift to charity: ${RIAB_DESIGNATIONS[g.designation]}`, g.gift_cents, RIAB_GIFT_COPY);
	if (g.fee_covered)
		line(
			'Card processing fee on your gift (you chose to cover it)',
			g.fee_cover_cents,
			'So the charity receives your full gift. Part of your gift to Spirit Media Charities.',
		);
	form['payment_intent_data[transfer_data][destination]'] = g.account;
	form['payment_intent_data[transfer_data][amount]'] = g.transfer_cents;
	form['metadata[donation_cents]'] = g.gift_cents;
	form['metadata[designation]'] = g.designation;
	form['metadata[fee_covered]'] = String(g.fee_covered);
	form['metadata[donation_fee_cover_cents]'] = g.fee_cover_cents;
	form['metadata[donation_total_cents]'] = g.total_cents;
	form['metadata[donation_transfer_cents]'] = g.transfer_cents;
	form['custom_text[submit][message]'] =
		`${form['custom_text[submit][message]'] ?? ''} Your gift is receipted separately by Spirit Media Charities, a 501(c)(3).`.trim();
	return form;
}

const isTestKey = (key: string | undefined) => /^(sk|rk)_test_/.test(String(key ?? ''));
export type RiabGateEnv = RiabEnv & {
	STRIPE_STORE_SECRET_KEY?: string;
	/** a TEST-mode key for the SMP store account; the RIAB checkout prefers it (bind on the preview env only) */
	STRIPE_STORE_TEST_SECRET_KEY?: string;
	/** 'kevin-approved' lets the RIAB checkout take LIVE payments. Unset = test mode only. */
	RIAB_LIVE?: string;
};
/** The key the RIAB checkout may use, or the refusal. NOTHING LIVE without Kevin: a live key needs RIAB_LIVE. */
export function riabKey(
	env: RiabGateEnv,
): { key: string; test: boolean } | { status: number; body: Record<string, unknown> } {
	const key = env.STRIPE_STORE_TEST_SECRET_KEY || env.STRIPE_STORE_SECRET_KEY;
	if (!key)
		return { status: 200, body: { disabled: true, message: 'Checkout is not enabled yet.' } };
	const test = isTestKey(key);
	if (!test && env.RIAB_LIVE !== 'kevin-approved')
		return {
			status: 200,
			body: {
				disabled: true,
				error: 'riab_test_only',
				message: 'This checkout is a preview. Orders open soon.',
			},
		};
	// signed copies need no gate of their own: their route is settled (RIAB_SIGNED_ROUTE, Kevin 2026-11-20)
	return { key, test };
}

type Form = Record<string, string | number>;
const LINE_RE = /^line_items\[(\d+)\](.+)$/;

/** Rewrite the engine's form for a RIAB cart: tier price, signed lines, branded text, RIAB cancel URL, metadata. */
export function brandRiabForm(
	form: Form,
	counts: Record<string, number>,
	country = 'US',
	reseller = false,
): Form {
	const q = riabQuote(counts, country, reseller);
	// the engine's line items: its RIAB book lines, then any per-copy handling lines (kept as they are)
	const items: Record<string, string | number>[] = [];
	for (const [k, v] of Object.entries(form)) {
		const m = LINE_RE.exec(k);
		if (!m) continue;
		const i = Number(m[1]);
		items[i] ??= {};
		items[i][m[2]] = v;
		delete form[k];
	}
	const isBook = (it: Record<string, string | number>) =>
		/^(Hardback|Paperback)( with dustjacket)? · by /.test(
			String(it['[price_data][product_data][description]'] ?? ''),
		);
	const handling = items.filter((it) => it && !isBook(it));
	let li = 0;
	const put = (it: Record<string, string | number>) => {
		for (const [k, v] of Object.entries(it)) form[`line_items[${li}]${k}`] = v;
		li++;
	};
	for (const l of q.lines) {
		const fmt = RIAB_FORMAT_LABEL[l.sku] ?? SKUS[l.sku].format; // Hardback with dustjacket | Paperback
		put({
			'[quantity]': l.qty,
			'[price_data][currency]': 'usd',
			// riabQuote's unit, always: list below 25, the tier at 25+; never the engine's first-order price
			'[price_data][unit_amount]': l.unit_cents,
			'[price_data][tax_behavior]': 'exclusive',
			'[price_data][product_data][name]': `Raised in a Barn — ${fmt}${l.signed ? ' (autographed by Van Eure)' : ''}`,
			'[price_data][product_data][description]': [
				`${fmt} · by ${RIAB_AUTHOR}`,
				l.signed ? 'signed copy' : '',
				q.pct > 0 ? `${q.pct}% ${reseller ? 'reseller' : 'bulk'} discount` : '',
				'sold by Spirit Media Publishing',
				reseller ? '' : 'free shipping',
			]
				.filter(Boolean)
				.join(' · '),
			'[price_data][product_data][images][0]': SKUS[l.sku].checkout_img,
			'[price_data][product_data][tax_code]': BOOK_TAX_CODE, // Stripe "Books" (Kevin 2026-12-02 tax fix #2)
		});
	}
	for (const h of handling) put(h);

	// NO first-order coupon on RIAB (Kevin 11-20): stripped whatever the engine did; the tier (25+) or list price stands
	delete form['discounts[0][promotion_code]'];
	form['metadata[pct_off]'] = q.pct;
	form['metadata[offer]'] = reseller ? 'riab_reseller' : q.pct > 0 ? 'riab_bulk' : 'none';
	for (const [k, v] of Object.entries(form)) {
		if (!/^metadata\[book_\d+\]$/.test(k)) continue;
		const sku = /format=Hardback/.test(String(v)) ? RIAB_HB : RIAB_PB;
		form[k] = String(v).replace(/unit_cents=\d+/, `unit_cents=${unitAfter(riabList(sku), q.pct)}`);
	}
	const signedHb = counts[`${RIAB_HB}-signed`] ?? 0;
	const signedPb = counts[`${RIAB_PB}-signed`] ?? 0;
	form['metadata[brand]'] = RIAB_BRAND;
	if (signedHb + signedPb > 0) {
		form['metadata[signed]'] = `${RIAB_HB}:${signedHb},${RIAB_PB}:${signedPb}`;
		form['metadata[signed_route]'] = RIAB_SIGNED_ROUTE;
	}
	// The breakdown the order notice reads: unsigned under the real SKU (-> Ingram line), signed under its own key
	// (-> listed in the notice, NO Ingram line). Replaces the engine's merged tally; same copy total.
	for (const k of Object.keys(form)) if (/^metadata\[breakdown(_\d+)?\]$/.test(k)) delete form[k];
	Object.assign(
		form,
		packBreakdown({
			[RIAB_HB]: counts[RIAB_HB] ?? 0,
			[RIAB_SIGNED_KEY[RIAB_HB]]: signedHb,
			[RIAB_PB]: counts[RIAB_PB] ?? 0,
			[RIAB_SIGNED_KEY[RIAB_PB]]: signedPb,
		}),
	);
	const origin = String(form.success_url ?? '').replace(/\/order\?.*$/, '');
	form.cancel_url = `${origin}${RIAB_RETURN_PATH}?order=canceled`;
	form['custom_text[submit][message]'] =
		'Raised in a Barn by Van Eure. Sold and shipped by Spirit Media Publishing.';
	return form;
}

/** Add the reseller details to a branded RIAB form: the tax-exempt Stripe customer, the metadata the order notice reads
 *  (business, state, number, certificate on file or MISSING), and the certificate sentence on the Stripe page. */
export function addRiabReseller(
	form: Form,
	r: RiabReseller,
	customerId: string,
	certKey: string | null,
): Form {
	delete form.customer_email;
	delete form.customer_creation;
	form.customer = customerId;
	// automatic tax with an existing customer needs Stripe to save the address it collects; the customer is
	// tax_exempt=exempt, so the tax line is $0.00 and recorded as exempt
	form['customer_update[shipping]'] = 'auto';
	form['customer_update[address]'] = 'auto';
	form['customer_update[name]'] = 'auto';
	form['metadata[reseller]'] = 'true';
	form['metadata[reseller_business]'] = r.business.slice(0, 100);
	form['metadata[reseller_state]'] = r.state;
	form['metadata[reseller_number]'] = r.resale_number;
	form['metadata[reseller_cert]'] = certKey ? 'on_file' : 'missing';
	if (certKey) form['metadata[reseller_cert_key]'] = certKey.slice(0, 500);
	form['custom_text[submit][message]'] =
		`Raised in a Barn by Van Eure, reseller order (40% off, no sales tax). ${RIAB_RESELLER_CERT_COPY} Sold and shipped by Spirit Media Publishing.`;
	return form;
}

// (f) RESELLER SHIPPING (Kevin 2026-12-04, pmseoaeo): the shop pays Ingram Commercial Ground + 10%, LINEARLY
//     INTERPOLATED between the measured quote points, rounded up to the next dollar. PUBLIC MODE IS UNCHANGED (free US).
//     The ONE function + its source table (IngramSpark calculator quotes, 2026-12-04) live in riabEmbed.ts so the
//     browser form charges the identical number without bundling this module; re-exported here for the server.
import { riabResellerShipping } from './riabEmbed.ts';

export { RIAB_RESELLER_SHIP_POINTS, riabResellerShipping } from './riabEmbed.ts';
export const RIAB_RESELLER_SHIP_LABEL = 'Ground';
/** Replace the engine's free-shipping options with ONE paid Ground rate (Stripe shipping line, tax code "Shipping"
 *  txcd_92010001 as the engine's own rates use; the customer is tax-exempt, so it is recorded exempt like the books). */
export function addRiabResellerShipping(form: Form, copies: number): Form {
	// keep the engine's option 0 (US delivery estimate, currency, Shipping tax code); drop any faster option
	for (const k of Object.keys(form)) if (/^shipping_options\[[1-9]\d*\]/.test(k)) delete form[k];
	const p = 'shipping_options[0][shipping_rate_data]';
	const amount = riabResellerShipping(copies);
	Object.assign(form, {
		[`${p}[type]`]: 'fixed_amount',
		[`${p}[fixed_amount][amount]`]: amount,
		[`${p}[fixed_amount][currency]`]: 'usd',
		[`${p}[display_name]`]: `${RIAB_RESELLER_SHIP_LABEL} shipping`,
		[`${p}[tax_behavior]`]: 'exclusive',
		[`${p}[tax_code]`]: 'txcd_92010001',
	});
	form['metadata[reseller_shipping_cents]'] = amount;
	return form;
}

// (g) CHRISTMAS 2026 (Kevin 2026-12-11 L4755-4760 + 2026-12-12 "Impliment what we decided yesterday!"): a customer-paid
//     CHRISTMAS option = one-time $7 per order + rush $2 per paperback / $4 per hardback (Kevin 21:58Z "one-time Christmas
//     shipping fee plus a small rush fee per copy"; 22:05Z "1 more is fine"). The order is RUSH print + STANDARD GROUND
//     (22:07Z: Standard Ground ONLY when the customer paid for it); without it the RIAB default (rush + basic) stands.
//     It REPLACES the engine's US option 1 ("Expedited delivery") on RIAB carts, and its rate name carries "Expedited"
//     so the placer (pmshipping desk) maps it to Rush + Standard Ground. DATE-DRIVEN (US Eastern), the same phases as
//     src/components/RiabChristmasLine.astro: to Dec 16 = offered; Dec 17-25 = option 1 removed (ground can no longer
//     make Christmas; paid air for Dec 17-21 is a separate step); after Dec 25 = the engine's form, untouched.
export const RIAB_XMAS_YEAR = 2026;
export const RIAB_XMAS_ORDER_CENTS = 700;
export const RIAB_XMAS_RUSH_CENTS: Record<string, number> = { [RIAB_PB]: 200, [RIAB_HB]: 400 };
export const RIAB_XMAS_LABEL = 'Christmas Expedited delivery (rush print + ground)';
export const RIAB_XMAS_FINE =
	'For delivery before Christmas, choose Christmas Expedited delivery at checkout by Wednesday, December 16. Free shipping may arrive after Christmas.'; // Kevin 2026-12-15 L4922 "1Y" (replaces 12-12 L4792's 2 lines; still on every page of checkout)
export function riabXmasPhase(now: Date = new Date()): 'orderby' | 'air' | 'late' | 'off' {
	const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
	if (et.getFullYear() !== RIAB_XMAS_YEAR) return 'off';
	const md = (et.getMonth() + 1) * 100 + et.getDate();
	if (md <= 1216) return 'orderby';
	if (md <= 1221) return 'air';
	if (md <= 1225) return 'late';
	return 'off';
}
/** The Christmas price in cents for a RIAB cart, 0 when it holds no RIAB print copies. */
export function riabXmasCents(counts: Record<string, number>): number {
	let rush = 0;
	for (const [sku, c] of Object.entries(RIAB_XMAS_RUSH_CENTS))
		rush += c * Math.max(0, Math.floor(Number(counts[sku]) || 0));
	return rush > 0 ? RIAB_XMAS_ORDER_CENTS + rush : 0;
}
// (g3) PAID AIR Dec 17-21 (Kevin 12-11 22:05Z "Then until Dec 21 we offer air"; 12-12 17:05Z "#2 was ALREADY RULED").
//     2nd Day Air through Dec 18, Next Day Air Dec 19-21 (US Eastern). Price = Ingram Print and Ship Calculator cost for
//     that RESIDENTIAL service, MEASURED for this ISBN x quantity (src/data/riab-xmas-air.json, from pmpublish
//     shipgrid.mjs 2026-12-12, projects/pmpublish/checks/riab-xmas-air-20261212/), passed through, + the same rush fee
//     per copy. NO EXTRAPOLATION: a cart whose format/quantity was not measured (mixed PB+HB, a quantity not in the
//     grid) gets no air option. Rate names carry "2nd Day Air" / "Next Day Air" (pmshipping desk maps them to
//     Residential 2nd Day / Residential Next Day).
export const RIAB_XMAS_AIR_FINE =
	'Christmas air: rush printed and shipped by air for delivery before Christmas. Probable but not guaranteed.';
export function riabXmasAir(
	counts: Record<string, number>,
	now: Date = new Date(),
): { cents: number; label: string; days: [number, number] } | null {
	const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
	const md = (et.getMonth() + 1) * 100 + et.getDate();
	if (et.getFullYear() !== RIAB_XMAS_YEAR || md < 1217 || md > 1221) return null;
	const n = (sku: string) => Math.max(0, Math.floor(Number(counts[sku]) || 0));
	const pb = n(RIAB_PB);
	const hb = n(RIAB_HB);
	if (pb > 0 === hb > 0) return null; // empty, or mixed PB+HB: not measured together
	const sku = pb ? RIAB_PB : RIAB_HB;
	const qty = pb || hb;
	const next = md >= 1219;
	const row = (
		riabXmasAirGrid as Record<string, Record<string, { second?: number; next?: number }>>
	)[sku]?.[String(qty)];
	const cost = next ? row?.next : row?.second;
	if (!cost) return null;
	return {
		cents: cost + RIAB_XMAS_RUSH_CENTS[sku] * qty,
		label: next ? 'Christmas Next Day Air (rush print)' : 'Christmas 2nd Day Air (rush print)',
		days: next ? [2, 4] : [3, 5],
	};
}
/** Swap (to Dec 16), air (Dec 17-21, measured carts), or drop (otherwise to Dec 25) the engine's option 1 on a US RIAB
 *  cart. Other carts/dates: unchanged. */
export function addRiabChristmasShipping(
	form: Form,
	counts: Record<string, number>,
	now: Date = new Date(),
): Form {
	const amount = riabXmasCents(counts);
	const phase = riabXmasPhase(now);
	if (
		!amount ||
		phase === 'off' ||
		form['shipping_address_collection[allowed_countries][0]'] !== 'US'
	)
		return form;
	const p = 'shipping_options[1][shipping_rate_data]';
	const had = Object.keys(form).some((k) => k.startsWith('shipping_options[1]'));
	for (const k of Object.keys(form)) if (/^shipping_options\[[1-9]\d*\]/.test(k)) delete form[k];
	// keep the form's own message (RIAB branding, seller line); drop only the engine's generic expedited disclaimer
	const prev = String(form['custom_text[submit][message]'] ?? '')
		.replace(/Expedited delivery:[^.]*\.[^.]*\.\s*/, '')
		.trim();
	const rest = prev || 'Sold and shipped by Spirit Media Publishing.';
	if (phase === 'air') {
		const air = riabXmasAir(counts, now);
		if (air) {
			Object.assign(form, {
				[`${p}[type]`]: 'fixed_amount',
				[`${p}[fixed_amount][amount]`]: air.cents,
				[`${p}[fixed_amount][currency]`]: 'usd',
				[`${p}[display_name]`]: air.label,
				[`${p}[tax_behavior]`]: 'exclusive',
				[`${p}[tax_code]`]: 'txcd_92010001',
				[`${p}[delivery_estimate][minimum][unit]`]: 'business_day',
				[`${p}[delivery_estimate][minimum][value]`]: air.days[0],
				[`${p}[delivery_estimate][maximum][unit]`]: 'business_day',
				[`${p}[delivery_estimate][maximum][value]`]: air.days[1],
			});
			form['custom_text[submit][message]'] = `${RIAB_XMAS_AIR_FINE} ${rest}`;
			form['metadata[riab_xmas_air_cents]'] = air.cents;
			return form;
		}
	}
	if (phase !== 'orderby') {
		if (had) form['custom_text[submit][message]'] = rest;
		return form;
	}
	Object.assign(form, {
		[`${p}[type]`]: 'fixed_amount',
		[`${p}[fixed_amount][amount]`]: amount,
		[`${p}[fixed_amount][currency]`]: 'usd',
		[`${p}[display_name]`]: RIAB_XMAS_LABEL,
		[`${p}[tax_behavior]`]: 'exclusive',
		[`${p}[tax_code]`]: 'txcd_92010001',
		[`${p}[delivery_estimate][minimum][unit]`]: 'business_day',
		[`${p}[delivery_estimate][minimum][value]`]: 3,
		[`${p}[delivery_estimate][maximum][unit]`]: 'business_day',
		[`${p}[delivery_estimate][maximum][value]`]: 7,
	});
	form['custom_text[submit][message]'] = `${RIAB_XMAS_FINE} ${rest}`;
	form['metadata[riab_xmas_cents]'] = amount;
	return form;
}
