// SMP STORE ENGINE (plan 3fb Phase 2, pmseoaeo 2026-11-13; Kevin 11-13 "SMP is the engine").
// ONE module for what a checkout SELLS and at what price: the catalogue (Bibles + books from books.json /
// book-skus.json), the volume ladder, far-band quote, first-order 15%, margin floor + international handling,
// and the Stripe sale metadata (title|isbn|format|qty|unit|fee|country|date|net_usd). checkoutForm() turns one
// order into the exact Stripe Checkout Session form. It does NO I/O: the caller (FHB /dvc-checkout today, the
// SMP checkout service in Phase 3) supplies the Stripe-backed first-order lookups and POSTs the form.
// Moved VERBATIM out of functions/dvc-checkout.ts; scripts/store-engine-parity.test.mjs proves the Stripe
// request for 11 fixed carts is byte-identical to the pre-extraction golden.
// MASTER = SMP src/store-engine/ (Kevin 2026-11-16 "1 store SMP. 2 shop windows FHB and SMP"). FHB's src/lib + src/data
// copy is byte-identical, written ONLY by FHB's node scripts/sync-store-engine.mjs; its prebuild fails on drift.
import bookSkus from '../data/book-skus.json';
// SERVER-ONLY measured US costs (kept out of book-skus.json, which order-pricing.ts carries into the browser).
import bookUsCosts from '../data/book-us-costs.json';
import booksCatalog from '../data/books.json';
import isbnList from '../data/isbn-list.json';

import { BULK_QUOTE_COPY, bulkQuoteRequired, tierPctFor } from './farBand.ts';
import {
	chargedUnit,
	costTaxFactor,
	forwarderFor,
	forwarderLandedUsd,
	handlingFeeCents,
	handlingLabel,
	landedUnitCost,
	marginCheck,
	netPerItemUsd,
	orderNetUsd,
	paysOrderShipping,
	smpOrderPlan,
	volumesFor,
} from './marginGuard.ts';
import {
	BOOK_BULK_TIERS,
	BOOK_SKUS,
	bookTierPct,
	FIRST_ORDER_CODE,
	FIRST_ORDER_PCT,
	isDiscountExempt,
	isHardbackRow,
	isSmpBook,
	MAX_LINE_ITEMS,
	META_VALUE_MAX,
	packBreakdown,
	paidUnit,
	preorderShipAfter,
	releaseDateText,
	SOLD_ROWS,
	type Tier,
	unitAfter,
} from './order-pricing.ts';
import {
	type BaseShippingRule,
	baseShippingCents,
	checkoutShippingForm,
	countryFor,
	type Forwarder,
	forwarderAddressMessage,
	forwarderCreditCents,
	forwarderNotice,
	forwarderShipVia,
} from './shipCountries.ts';

const ASSETS = 'https://assets.spiritmediapublishing.com/FHB/print';
// Re-rendered 3-D cards live under NEW keys rather than over the live ones, so the edge
// has nothing stale to serve and nothing live was mutated. Mirrors src/data/card-art.ts:
// a SKU whose card has not been re-rendered (journaling's 8x10, D166) still points at
// ASSETS. Both sides are verified against the edge in the build.
const CARDS = `${ASSETS}/cards/v2`;

// Retail in cents. The fifteen 6x9 targeted editions share one price; the 8x10 journaling
// edition is its own.
//
// `books` WEIGHTS A SKU ON THE VOLUME LADDER, and every SKU now weighs ONE.
//
// CORRECTED BY KEVIN 2026-09-17: "A 3 book set is 1 product not 12 products when selling 4
// sets, but 4 sets = 4 products. So the bulk discounts apply just like all other products."
// The set is ONE PRODUCT on the shelf, not three, so it moves the buyer ONE step up the
// ladder exactly like every other SKU — no multiplying, no dividing, no special case for
// the one SKU that happens to arrive as three volumes. The previous weight of 3 made four
// sets count as twelve books and reach the 10% tier that four of anything else would not.
// Kept as a field rather than deleted: it is the place any future multi-item SKU would say
// so, and the comment is the record of why the answer is one.
const EDITIONS: Record<
	string,
	{
		title: string;
		retail: number;
		img: string;
		books?: number;
		/** Stripe line name and description when the SKU is not a Father's Heart Bible edition. */
		name?: string;
		desc?: string;
	}
> = {
	// EVERY EDITION IS SOLD IN BOTH BINDINGS (Kevin 2026-09-17), so each one is TWO SKUs,
	// keyed <slug>-hb / <slug>-pb exactly like the Large Print volumes. A bare slug is no
	// longer sellable: a single key could not say which binding the buyer chose, and the
	// price differs by $20. Prices are ISBNS.json's and pricing-verify compares them.
	// Titles carry the binding because this string is what shows on the Stripe receipt.
	'athletes-hb': {
		title: 'Athlete’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-athletes-600.webp`,
	},
	'athletes-pb': {
		title: 'Athlete’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-athletes-600.webp`,
	},
	'chosen-hb': {
		title: 'Chosen Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-chosen-600.webp`,
	},
	'chosen-pb': {
		title: 'Chosen Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-chosen-600.webp`,
	},
	'couples-hb': {
		title: 'Couple’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-couples-600.webp`,
	},
	'couples-pb': {
		title: 'Couple’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-couples-600.webp`,
	},
	'dads-hb': {
		title: 'Dad’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-dads-600.webp`,
	},
	'dads-pb': {
		title: 'Dad’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-dads-600.webp`,
	},
	'first-responders-hb': {
		title: 'First Responder’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-first-responders-600.webp`,
	},
	'first-responders-pb': {
		title: 'First Responder’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-first-responders-600.webp`,
	},
	'graduates-hb': {
		title: 'Graduate’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-graduates-600.webp`,
	},
	'graduates-pb': {
		title: 'Graduate’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-graduates-600.webp`,
	},
	'grandparents-hb': {
		title: 'Grandparent’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-grandparents-600.webp`,
	},
	'grandparents-pb': {
		title: 'Grandparent’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-grandparents-600.webp`,
	},
	'intercessors-hb': {
		title: 'Intercessor’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-intercessors-600.webp`,
	},
	'intercessors-pb': {
		title: 'Intercessor’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-intercessors-600.webp`,
	},
	'mens-hb': {
		title: 'Men’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-mens-600.webp`,
	},
	'mens-pb': {
		title: 'Men’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-mens-600.webp`,
	},
	'moms-hb': {
		title: 'Mom’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-moms-600.webp`,
	},
	'moms-pb': {
		title: 'Mom’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-moms-600.webp`,
	},
	'nurses-hb': {
		title: 'Nurse’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-nurses-600.webp`,
	},
	'nurses-pb': {
		title: 'Nurse’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-nurses-600.webp`,
	},
	'pastors-hb': {
		title: 'Pastor’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-pastors-600.webp`,
	},
	'pastors-pb': {
		title: 'Pastor’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-pastors-600.webp`,
	},
	'peace-hb': {
		title: 'Peace Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-peace-600.webp`,
	},
	'peace-pb': {
		title: 'Peace Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-peace-600.webp`,
	},
	'presidents-hb': {
		title: 'President’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-presidents-600.webp`,
	},
	'presidents-pb': {
		title: 'President’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-presidents-600.webp`,
	},
	'recovery-hb': {
		title: 'Recovery Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-recovery-600.webp`,
	},
	'recovery-pb': {
		title: 'Recovery Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-recovery-600.webp`,
	},
	'seekers-hb': {
		title: 'Seeker’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-seekers-600.webp`,
	},
	'seekers-pb': {
		title: 'Seeker’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-seekers-600.webp`,
	},
	'seventeen-hb': {
		title: 'Seventeen Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-seventeen-600.webp`,
	},
	'seventeen-pb': {
		title: 'Seventeen Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-seventeen-600.webp`,
	},
	'soldiers-hb': {
		title: 'Soldier’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-soldiers-600.webp`,
	},
	'soldiers-pb': {
		title: 'Soldier’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-soldiers-600.webp`,
	},
	'teachers-hb': {
		title: 'Teacher’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-teachers-600.webp`,
	},
	'teachers-pb': {
		title: 'Teacher’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-teachers-600.webp`,
	},
	'teen-hb': {
		title: 'Teen Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-teen-600.webp`,
	},
	'teen-pb': {
		title: 'Teen Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-teen-600.webp`,
	},
	'womens-hb': {
		title: 'Women’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-womens-600.webp`,
	},
	'womens-pb': {
		title: 'Women’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-womens-600.webp`,
	},
	'worship-leaders-hb': {
		title: 'Worship Leader’s Bible — Hardback',
		retail: 9999,
		img: `${CARDS}/dvc-worship-leaders-600.webp`,
	},
	'worship-leaders-pb': {
		title: 'Worship Leader’s Bible — Paperback',
		retail: 7999,
		img: `${CARDS}/dvc-worship-leaders-600.webp`,
	},
	'journaling-hb': {
		title: 'She Hears Her Father’s Voice — Journaling Bible — Hardback',
		retail: 12499,
		img: `${ASSETS}/dvc-journaling-600.webp`,
	},
	'journaling-pb': {
		title: 'She Hears Her Father’s Voice — Journaling Bible — Paperback',
		retail: 11499,
		img: `${ASSETS}/dvc-journaling-600.webp`,
	},

	// ── General Audience, added 2026-08-29 ──
	// The same Bible without an audience on the cover: three colours, two bindings, in
	// Regular Print (888pp). Large Print is now the three-volume set below. They join the
	// SAME mix-and-match ladder as the targeted editions — the combined total sets the tier.
	// MUST match src/pages/print.astro `generalSkus` and the PRICE map in its inline script.
	'general-regular-charcoal-pb': {
		title: 'Charcoal, Paperback',
		retail: 7999,
		img: `${CARDS}/general-regular-charcoal-600.webp`,
	},
	'general-regular-charcoal-hb': {
		title: 'Charcoal, Hardback',
		retail: 9999,
		img: `${CARDS}/general-regular-charcoal-600.webp`,
	},
	'general-regular-plum-pb': {
		title: 'Plum, Paperback',
		retail: 7999,
		img: `${CARDS}/general-regular-plum-600.webp`,
	},
	'general-regular-plum-hb': {
		title: 'Plum, Hardback',
		retail: 9999,
		img: `${CARDS}/general-regular-plum-600.webp`,
	},
	'general-regular-white-pb': {
		title: 'White, Paperback',
		retail: 7999,
		img: `${CARDS}/general-regular-white-600.webp`,
	},
	'general-regular-white-hb': {
		title: 'White, Hardback',
		retail: 9999,
		img: `${CARDS}/general-regular-white-600.webp`,
	},
	// ── Large Print, rebuilt as THREE VOLUMES 2026-09-17 ──
	// The single-volume Large Print (three cover colours, ISBNs 307-2/308-9/309-6/310-2/
	// 311-9/312-6) is RETIRED and its six SKUs are gone from this map. It was an ABRIDGED
	// book — 30 books in full text and the other 36 in selected passages — because the
	// complete text at 14pt does not fit one binding. The set is the complete Bible: one
	// cover colour per volume, and together all 66 books.
	// Prices are Kevin's, 2026-09-14, and live in
	// projects/fhb-print-bible/editions/ISBNS.json as the single source: Vol 3 is about half
	// the size of Vols 1 and 2 and is priced accordingly.
	'lp-vol1-pb': {
		title: 'Large Print Vol. 1, Genesis–Esther (Wheat), Paperback',
		retail: 9999,
		img: `${ASSETS}/lp/v4/lp-vol1-600.webp`,
	},
	'lp-vol1-hb': {
		title: 'Large Print Vol. 1, Genesis–Esther (Wheat), Hardback',
		retail: 11499,
		img: `${ASSETS}/lp/v4/lp-vol1-600.webp`,
	},
	'lp-vol2-pb': {
		title: 'Large Print Vol. 2, Job–Malachi (Sage), Paperback',
		retail: 9999,
		img: `${ASSETS}/lp/v4/lp-vol2-600.webp`,
	},
	'lp-vol2-hb': {
		title: 'Large Print Vol. 2, Job–Malachi (Sage), Hardback',
		retail: 11499,
		img: `${ASSETS}/lp/v4/lp-vol2-600.webp`,
	},
	'lp-vol3-pb': {
		title: 'Large Print Vol. 3, New Testament (Mist Blue), Paperback',
		retail: 7999,
		img: `${ASSETS}/lp/v4/lp-vol3-600.webp`,
	},
	'lp-vol3-hb': {
		title: 'Large Print Vol. 3, New Testament (Mist Blue), Hardback',
		retail: 9999,
		img: `${ASSETS}/lp/v4/lp-vol3-600.webp`,
	},
	// THE SET IS A NORMAL PRODUCT (Kevin 2026-09-16, dissolving D147). It carries its own
	// price and the SAME ladder as everything else — no better-of rule, no stacking rule, no
	// special case. The saving against buying the three volumes separately is simply the set
	// price, and LP_SET_NEVER_COSTS_MORE below asserts that it is a saving.
	'lp-set-pb': {
		title: 'Large Print — Complete Three-Volume Set, Paperback',
		retail: 24999,
		img: `${ASSETS}/lp/v4/lp-set-600.webp`,
		books: 1,
	},
	'lp-set-hb': {
		title: 'Large Print — Complete Three-Volume Set, Hardback',
		retail: 29999,
		img: `${ASSETS}/lp/v4/lp-set-600.webp`,
		books: 1,
	},
	// LANGUAGE EDITIONS (Kevin 2026-10-03: "all editions can be purchased now"). Keyed
	// lang-<code>-hb / -pb. Prices are each language sheet's top table, recorded in ISBNS.json
	// language_editions (on_sale + price_usd) and gated by pricing-verify. Card art mirrors
	// src/data/card-art.ts (FHB/print/lang/v1/, v2 for cards cut from a built case).
	// GENERATED by fhb-chain.py ed_emit() from src/data/edition-registry.json — DO NOT HAND-EDIT:
	// the next tick overwrites it. A language appears here when the registry lists it, so fix the
	// fact (ISBNS.json on_sale/price_usd, the edition deck, the built card), never this block.
	'lang-af-hb': {
		title: 'Afrikaanse Bybel (Afrikaans) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-af-600.webp`,
	},
	'lang-af-pb': {
		title: 'Afrikaanse Bybel (Afrikaans) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-af-600.webp`,
	},
	'lang-am-hb': {
		title: 'የአማርኛ መጽሐፍ ቅዱስ (Amharic) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-am-600.webp`,
	},
	'lang-am-pb': {
		title: 'የአማርኛ መጽሐፍ ቅዱስ (Amharic) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-am-600.webp`,
	},
	'lang-njo-hb': {
		title: 'Ao Laishiba (Ao) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-njo-600.webp`,
	},
	'lang-njo-pb': {
		title: 'Ao Laishiba (Ao) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-njo-600.webp`,
	},
	'lang-ar-hb': {
		title: 'الكتاب المقدس العربي (Arabic) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ar-600.webp`,
	},
	'lang-ar-pb': {
		title: 'الكتاب المقدس العربي (Arabic) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ar-600.webp`,
	},
	'lang-bn-hb': {
		title: 'বাংলা বাইবেল (Bengali) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-bn-600.webp`,
	},
	'lang-bn-pb': {
		title: 'বাংলা বাইবেল (Bengali) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-bn-600.webp`,
	},
	'lang-my-hb': {
		title: 'မြန်မာ သမ္မာကျမ်းစာ (Burmese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-my-600.webp`,
	},
	'lang-my-pb': {
		title: 'မြန်မာ သမ္မာကျမ်းစာ (Burmese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-my-600.webp`,
	},
	'lang-yue-hb': {
		title: '廣東話聖經 (Cantonese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-yue-600.webp`,
	},
	'lang-yue-pb': {
		title: '廣東話聖經 (Cantonese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-yue-600.webp`,
	},
	'lang-ceb-hb': {
		title: 'Cebuano nga Bibliya (Cebuano) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ceb-600.webp`,
	},
	'lang-ceb-pb': {
		title: 'Cebuano nga Bibliya (Cebuano) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ceb-600.webp`,
	},
	'lang-nbc-hb': {
		title: 'Chang Laishiba (Chang) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nbc-600.webp`,
	},
	'lang-nbc-pb': {
		title: 'Chang Laishiba (Chang) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nbc-600.webp`,
	},
	'lang-ny-hb': {
		title: 'Baibulo la Chicheŵa (Chichewa) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ny-600.webp`,
	},
	'lang-ny-pb': {
		title: 'Baibulo la Chicheŵa (Chichewa) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ny-600.webp`,
	},
	'lang-nri-hb': {
		title: 'Chokri Ketholesi (Chokri Naga) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nri-600.webp`,
	},
	'lang-nri-pb': {
		title: 'Chokri Ketholesi (Chokri Naga) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nri-600.webp`,
	},
	'lang-nl-hb': {
		title: 'Nederlandse Bijbel (Dutch) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nl-600.webp`,
	},
	'lang-nl-pb': {
		title: 'Nederlandse Bijbel (Dutch) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nl-600.webp`,
	},
	'lang-fil-hb': {
		title: 'Bibliyang Filipino (Filipino) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-fil-600.webp`,
	},
	'lang-fil-pb': {
		title: 'Bibliyang Filipino (Filipino) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-fil-600.webp`,
	},
	'lang-fr-hb': {
		title: 'Bible Française (French) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-fr-600.webp`,
	},
	'lang-fr-pb': {
		title: 'Bible Française (French) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-fr-600.webp`,
	},
	'lang-de-hb': {
		title: 'Deutsche Bibel (German) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-de-600.webp`,
	},
	'lang-de-pb': {
		title: 'Deutsche Bibel (German) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-de-600.webp`,
	},
	'lang-gu-hb': {
		title: 'ગુજરાતી બાઇબલ (Gujarati) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-gu-600.webp`,
	},
	'lang-gu-pb': {
		title: 'ગુજરાતી બાઇબલ (Gujarati) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-gu-600.webp`,
	},
	'lang-ht-hb': {
		title: 'Bib Kreyòl Ayisyen (Haitian Creole) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ht-600.webp`,
	},
	'lang-ht-pb': {
		title: 'Bib Kreyòl Ayisyen (Haitian Creole) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ht-600.webp`,
	},
	'lang-ha-hb': {
		title: 'Littafi Mai Tsarki na Hausa (Hausa) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ha-600.webp`,
	},
	'lang-ha-pb': {
		title: 'Littafi Mai Tsarki na Hausa (Hausa) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ha-600.webp`,
	},
	'lang-hil-hb': {
		title: 'Hiligaynon nga Biblia (Hiligaynon) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-hil-600.webp`,
	},
	'lang-hil-pb': {
		title: 'Hiligaynon nga Biblia (Hiligaynon) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-hil-600.webp`,
	},
	'lang-hi-hb': {
		title: 'हिन्दी बाइबिल (Hindi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-hi-600.webp`,
	},
	'lang-hi-pb': {
		title: 'हिन्दी बाइबिल (Hindi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-hi-600.webp`,
	},
	'lang-hu-hb': {
		title: 'Magyar Biblia (Hungarian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-hu-600.webp`,
	},
	'lang-hu-pb': {
		title: 'Magyar Biblia (Hungarian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-hu-600.webp`,
	},
	'lang-ig-hb': {
		title: 'Baịbụl Igbo (Igbo) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ig-600.webp`,
	},
	'lang-ig-pb': {
		title: 'Baịbụl Igbo (Igbo) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ig-600.webp`,
	},
	'lang-ilo-hb': {
		title: 'Biblia nga Ilokano (Ilocano) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ilo-600.webp`,
	},
	'lang-ilo-pb': {
		title: 'Biblia nga Ilokano (Ilocano) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ilo-600.webp`,
	},
	'lang-id-hb': {
		title: 'Alkitab Indonesia (Indonesian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-id-600.webp`,
	},
	'lang-id-pb': {
		title: 'Alkitab Indonesia (Indonesian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-id-600.webp`,
	},
	'lang-nkf-hb': {
		title: 'Inpui Bathiangnu Chongdip (Inpui Naga) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nkf-600.webp`,
	},
	'lang-nkf-pb': {
		title: 'Inpui Bathiangnu Chongdip (Inpui Naga) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nkf-600.webp`,
	},
	'lang-it-hb': {
		title: 'Bibbia Italiana (Italian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-it-600.webp`,
	},
	'lang-it-pb': {
		title: 'Bibbia Italiana (Italian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-it-600.webp`,
	},
	'lang-ja-hb': {
		title: '日本語聖書 (Japanese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-ja-600.webp`,
	},
	'lang-ja-pb': {
		title: '日本語聖書 (Japanese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-ja-600.webp`,
	},
	'lang-jv-hb': {
		title: 'Kitab Suci Jawa (Javanese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-jv-600.webp`,
	},
	'lang-jv-pb': {
		title: 'Kitab Suci Jawa (Javanese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-jv-600.webp`,
	},
	'lang-kn-hb': {
		title: 'ಕನ್ನಡ ಬೈಬಲ್ (Kannada) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-kn-600.webp`,
	},
	'lang-kn-pb': {
		title: 'ಕನ್ನಡ ಬೈಬಲ್ (Kannada) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-kn-600.webp`,
	},
	'lang-ki-hb': {
		title: 'Bibilia ya Gĩkũyũ (Kikuyu) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ki-600.webp`,
	},
	'lang-ki-pb': {
		title: 'Bibilia ya Gĩkũyũ (Kikuyu) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ki-600.webp`,
	},
	'lang-rw-hb': {
		title: "Bibiliya y'Ikinyarwanda (Kinyarwanda) — Hardback",
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-rw-600.webp`,
	},
	'lang-rw-pb': {
		title: "Bibiliya y'Ikinyarwanda (Kinyarwanda) — Paperback",
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-rw-600.webp`,
	},
	'lang-sgc-hb': {
		title: 'Bukuit ne Tilil ab Kipsigis (Kipsigis) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sgc-600.webp`,
	},
	'lang-sgc-pb': {
		title: 'Bukuit ne Tilil ab Kipsigis (Kipsigis) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sgc-600.webp`,
	},
	'lang-rn-hb': {
		title: "Bibiliya y'Ikirundi (Kirundi) — Hardback",
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-rn-600.webp`,
	},
	'lang-rn-pb': {
		title: "Bibiliya y'Ikirundi (Kirundi) — Paperback",
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-rn-600.webp`,
	},
	'lang-mkw-hb': {
		title: 'Biblia ya Kituba (Kituba) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-mkw-600.webp`,
	},
	'lang-mkw-pb': {
		title: 'Biblia ya Kituba (Kituba) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-mkw-600.webp`,
	},
	'lang-ko-hb': {
		title: '한국어 성경 (Korean) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-ko-600.webp`,
	},
	'lang-ko-pb': {
		title: '한국어 성경 (Korean) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-ko-600.webp`,
	},
	'lang-kmr-hb': {
		title: 'Kitêba Pîroz a Kurmancî (Kurmanji Kurdish) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-kmr-600.webp`,
	},
	'lang-kmr-pb': {
		title: 'Kitêba Pîroz a Kurmancî (Kurmanji Kurdish) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-kmr-600.webp`,
	},
	'lang-ln-hb': {
		title: 'Biblia ya Lingala (Lingala) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ln-600.webp`,
	},
	'lang-ln-pb': {
		title: 'Biblia ya Lingala (Lingala) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ln-600.webp`,
	},
	'lang-mg-hb': {
		title: 'Baiboly Malagasy (Malagasy) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-mg-600.webp`,
	},
	'lang-mg-pb': {
		title: 'Baiboly Malagasy (Malagasy) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-mg-600.webp`,
	},
	'lang-ms-hb': {
		title: 'Alkitab Melayu (Malay) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ms-600.webp`,
	},
	'lang-ms-pb': {
		title: 'Alkitab Melayu (Malay) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ms-600.webp`,
	},
	'lang-ml-hb': {
		title: 'മലയാളം ബൈബിൾ (Malayalam) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ml-600.webp`,
	},
	'lang-ml-pb': {
		title: 'മലയാളം ബൈബിൾ (Malayalam) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ml-600.webp`,
	},
	'lang-mr-hb': {
		title: 'मराठी बायबल (Marathi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-mr-600.webp`,
	},
	'lang-mr-pb': {
		title: 'मराठी बायबल (Marathi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-mr-600.webp`,
	},
	'lang-el-hb': {
		title: 'Ελληνική Βίβλος (Modern Greek) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-el-600.webp`,
	},
	'lang-el-pb': {
		title: 'Ελληνική Βίβλος (Modern Greek) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-el-600.webp`,
	},
	'lang-nag-hb': {
		title: 'Nagamese Pobitro Kitab (Nagamese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nag-600.webp`,
	},
	'lang-nag-pb': {
		title: 'Nagamese Pobitro Kitab (Nagamese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nag-600.webp`,
	},
	'lang-ne-hb': {
		title: 'नेपाली बाइबल (Nepali) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ne-600.webp`,
	},
	'lang-ne-pb': {
		title: 'नेपाली बाइबल (Nepali) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ne-600.webp`,
	},
	'lang-pcm-hb': {
		title: 'Naija Bible (Nigerian Pidgin) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-pcm-600.webp`,
	},
	'lang-pcm-pb': {
		title: 'Naija Bible (Nigerian Pidgin) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-pcm-600.webp`,
	},
	'lang-or-hb': {
		title: 'ଓଡ଼ିଆ ବାଇବଲ (Odia) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-or-600.webp`,
	},
	'lang-or-pb': {
		title: 'ଓଡ଼ିଆ ବାଇବଲ (Odia) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-or-600.webp`,
	},
	'lang-om-hb': {
		title: 'Macaafa Qulqulluu Oromoo (Oromo) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-om-600.webp`,
	},
	'lang-om-pb': {
		title: 'Macaafa Qulqulluu Oromoo (Oromo) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-om-600.webp`,
	},
	'lang-ps-hb': {
		title: 'د پښتو سپیڅلی کتاب (Pashto) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ps-600.webp`,
	},
	'lang-ps-pb': {
		title: 'د پښتو سپیڅلی کتاب (Pashto) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ps-600.webp`,
	},
	'lang-fa-hb': {
		title: 'کتاب مقدس فارسی (Persian (Farsi)) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-fa-600.webp`,
	},
	'lang-fa-pb': {
		title: 'کتاب مقدس فارسی (Persian (Farsi)) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-fa-600.webp`,
	},
	'lang-pl-hb': {
		title: 'Polska Biblia (Polish) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-pl-600.webp`,
	},
	'lang-pl-pb': {
		title: 'Polska Biblia (Polish) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-pl-600.webp`,
	},
	'lang-pt-hb': {
		title: 'Bíblia Portuguesa (Portuguese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-pt-600.webp`,
	},
	'lang-pt-pb': {
		title: 'Bíblia Portuguesa (Portuguese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-pt-600.webp`,
	},
	'lang-pa-hb': {
		title: 'ਪੰਜਾਬੀ ਬਾਈਬਲ (Punjabi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-pa-600.webp`,
	},
	'lang-pa-pb': {
		title: 'ਪੰਜਾਬੀ ਬਾਈਬਲ (Punjabi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-pa-600.webp`,
	},
	'lang-ro-hb': {
		title: 'Biblia Românească (Romanian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ro-600.webp`,
	},
	'lang-ro-pb': {
		title: 'Biblia Românească (Romanian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ro-600.webp`,
	},
	'lang-ru-hb': {
		title: 'Русская Библия (Russian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-ru-600.webp`,
	},
	'lang-ru-pb': {
		title: 'Русская Библия (Russian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-ru-600.webp`,
	},
	'lang-seh-hb': {
		title: 'Bukhu ya Mulungu ya Chisena (Sena) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-seh-600.webp`,
	},
	'lang-seh-pb': {
		title: 'Bukhu ya Mulungu ya Chisena (Sena) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-seh-600.webp`,
	},
	'lang-sn-hb': {
		title: 'Bhaibheri rechiShona (Shona) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sn-600.webp`,
	},
	'lang-sn-pb': {
		title: 'Bhaibheri rechiShona (Shona) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sn-600.webp`,
	},
	'lang-zh-hans-hb': {
		title: '中文圣经 (Simplified Chinese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-zh-hans-600.webp`,
	},
	'lang-zh-hans-pb': {
		title: '中文圣经 (Simplified Chinese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-zh-hans-600.webp`,
	},
	'lang-sd-hb': {
		title: 'سنڌي بائيبل (Sindhi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sd-600.webp`,
	},
	'lang-sd-pb': {
		title: 'سنڌي بائيبل (Sindhi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sd-600.webp`,
	},
	'lang-so-hb': {
		title: 'Kitaabka Quduuska ah ee Soomaaliga (Somali) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-so-600.webp`,
	},
	'lang-so-pb': {
		title: 'Kitaabka Quduuska ah ee Soomaaliga (Somali) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-so-600.webp`,
	},
	'lang-azb-hb': {
		title: 'تۆرکجه موقدس کتاب (South Azerbaijani) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-azb-600.webp`,
	},
	'lang-azb-pb': {
		title: 'تۆرکجه موقدس کتاب (South Azerbaijani) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-azb-600.webp`,
	},
	'lang-es-hb': {
		title: 'Biblia Española (Spanish) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-es-600.webp`,
	},
	'lang-es-pb': {
		title: 'Biblia Española (Spanish) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-es-600.webp`,
	},
	'lang-su-hb': {
		title: 'Kitab Suci Sunda (Sundanese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-su-600.webp`,
	},
	'lang-su-pb': {
		title: 'Kitab Suci Sunda (Sundanese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-su-600.webp`,
	},
	'lang-sw-hb': {
		title: 'Biblia ya Kiswahili (Swahili) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sw-600.webp`,
	},
	'lang-sw-pb': {
		title: 'Biblia ya Kiswahili (Swahili) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sw-600.webp`,
	},
	'lang-ta-hb': {
		title: 'தமிழ் பைபிள் (Tamil) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-ta-600.webp`,
	},
	'lang-ta-pb': {
		title: 'தமிழ் பைபிள் (Tamil) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-ta-600.webp`,
	},
	'lang-nmf-hb': {
		title: 'Tangkhul Bible (Tangkhul) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nmf-600.webp`,
	},
	'lang-nmf-pb': {
		title: 'Tangkhul Bible (Tangkhul) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nmf-600.webp`,
	},
	'lang-te-hb': {
		title: 'తెలుగు బైబిల్ (Telugu) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-te-600.webp`,
	},
	'lang-te-pb': {
		title: 'తెలుగు బైబిల్ (Telugu) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-te-600.webp`,
	},
	'lang-th-hb': {
		title: 'พระคัมภีร์ไทย (Thai) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-th-600.webp`,
	},
	'lang-th-pb': {
		title: 'พระคัมภีร์ไทย (Thai) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-th-600.webp`,
	},
	'lang-ti-hb': {
		title: 'ናይ ትግርኛ መጽሓፍ ቅዱስ (Tigrinya) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ti-600.webp`,
	},
	'lang-ti-pb': {
		title: 'ናይ ትግርኛ መጽሓፍ ቅዱስ (Tigrinya) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ti-600.webp`,
	},
	'lang-zh-hant-hb': {
		title: '中文聖經 (Traditional Chinese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-zh-hant-600.webp`,
	},
	'lang-zh-hant-pb': {
		title: '中文聖經 (Traditional Chinese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-zh-hant-600.webp`,
	},
	'lang-tr-hb': {
		title: 'Türkçe Kutsal Kitap (Turkish) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-tr-600.webp`,
	},
	'lang-tr-pb': {
		title: 'Türkçe Kutsal Kitap (Turkish) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-tr-600.webp`,
	},
	'lang-tw-hb': {
		title: 'Twi Twerɛ Kronkron (Twi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-tw-600.webp`,
	},
	'lang-tw-pb': {
		title: 'Twi Twerɛ Kronkron (Twi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-tw-600.webp`,
	},
	'lang-uk-hb': {
		title: 'Українська Біблія (Ukrainian) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-uk-600.webp`,
	},
	'lang-uk-pb': {
		title: 'Українська Біблія (Ukrainian) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-uk-600.webp`,
	},
	'lang-ur-hb': {
		title: 'اردو بائبل (Urdu) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ur-600.webp`,
	},
	'lang-ur-pb': {
		title: 'اردو بائبل (Urdu) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ur-600.webp`,
	},
	'lang-uz-hb': {
		title: 'Oʻzbekcha Muqaddas Kitob (Uzbek) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-uz-600.webp`,
	},
	'lang-uz-pb': {
		title: 'Oʻzbekcha Muqaddas Kitob (Uzbek) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-uz-600.webp`,
	},
	'lang-vi-hb': {
		title: 'Kinh Thánh Tiếng Việt (Vietnamese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v1/lang-vi-600.webp`,
	},
	'lang-vi-pb': {
		title: 'Kinh Thánh Tiếng Việt (Vietnamese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v1/lang-vi-600.webp`,
	},
	'lang-xh-hb': {
		title: 'IBhayibhile yesiXhosa (Xhosa) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-xh-600.webp`,
	},
	'lang-xh-pb': {
		title: 'IBhayibhile yesiXhosa (Xhosa) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-xh-600.webp`,
	},
	'lang-yaf-hb': {
		title: 'Masonuku Matoma ma Kiyaka (Yaka) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-yaf-600.webp`,
	},
	'lang-yaf-pb': {
		title: 'Masonuku Matoma ma Kiyaka (Yaka) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-yaf-600.webp`,
	},
	'lang-yo-hb': {
		title: 'Bíbélì Yorùbá (Yoruba) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-yo-600.webp`,
	},
	'lang-yo-pb': {
		title: 'Bíbélì Yorùbá (Yoruba) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-yo-600.webp`,
	},
	'lang-zu-hb': {
		title: 'IBhayibheli lesiZulu (Zulu) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-zu-600.webp`,
	},
	'lang-zu-pb': {
		title: 'IBhayibheli lesiZulu (Zulu) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-zu-600.webp`,
	},
};
// CATALOG LANGUAGE EDITIONS — GENERATED by fhb-chain.py edition-roster from ISBNS.json direct_sale (Kevin
// 2026-10-29: "People can go ahead and buy any of the 80 languages"). Never hand-edit: re-run it.
// An edition the chain lists is sold from its own LANGUAGE EDITIONS region above, which wins
// (the loop below never overwrites it). A language with no card cut yet shows the FHB cover.
const CATALOG_LANG_EDITIONS: Record<string, { title: string; retail: number; img: string }> = {
	'lang-af-hb': {
		title: 'Afrikaanse Bybel (Afrikaans) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-af-600.webp`,
	},
	'lang-af-pb': {
		title: 'Afrikaanse Bybel (Afrikaans) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-af-600.webp`,
	},
	'lang-njo-hb': {
		title: 'Ao Laishiba (Ao) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-njo-600.webp`,
	},
	'lang-njo-pb': {
		title: 'Ao Laishiba (Ao) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-njo-600.webp`,
	},
	'lang-nbc-hb': {
		title: 'Chang Laishiba (Chang) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nbc-600.webp`,
	},
	'lang-nbc-pb': {
		title: 'Chang Laishiba (Chang) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nbc-600.webp`,
	},
	'lang-nri-hb': {
		title: 'Chokri Ketholesi (Chokri Naga) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nri-600.webp`,
	},
	'lang-nri-pb': {
		title: 'Chokri Ketholesi (Chokri Naga) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nri-600.webp`,
	},
	'lang-gu-hb': {
		title: 'ગુજરાતી બાઇબલ (Gujarati) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-gu-600.webp`,
	},
	'lang-gu-pb': {
		title: 'ગુજરાતી બાઇબલ (Gujarati) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-gu-600.webp`,
	},
	'lang-ht-hb': {
		title: 'Bib Kreyòl Ayisyen (Haitian Creole) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ht-600.webp`,
	},
	'lang-ht-pb': {
		title: 'Bib Kreyòl Ayisyen (Haitian Creole) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ht-600.webp`,
	},
	'lang-hil-hb': {
		title: 'Hiligaynon nga Biblia (Hiligaynon) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-hil-600.webp`,
	},
	'lang-hil-pb': {
		title: 'Hiligaynon nga Biblia (Hiligaynon) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-hil-600.webp`,
	},
	'lang-ig-hb': {
		title: 'Baịbụl Igbo (Igbo) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ig-600.webp`,
	},
	'lang-ig-pb': {
		title: 'Baịbụl Igbo (Igbo) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ig-600.webp`,
	},
	'lang-ilo-hb': {
		title: 'Biblia nga Ilokano (Ilocano) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ilo-600.webp`,
	},
	'lang-ilo-pb': {
		title: 'Biblia nga Ilokano (Ilocano) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ilo-600.webp`,
	},
	'lang-nkf-hb': {
		title: 'Inpui Bathiangnu Chongdip (Inpui Naga) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nkf-600.webp`,
	},
	'lang-nkf-pb': {
		title: 'Inpui Bathiangnu Chongdip (Inpui Naga) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nkf-600.webp`,
	},
	'lang-jv-hb': {
		title: 'Kitab Suci Jawa (Javanese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-jv-600.webp`,
	},
	'lang-jv-pb': {
		title: 'Kitab Suci Jawa (Javanese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-jv-600.webp`,
	},
	'lang-kn-hb': {
		title: 'ಕನ್ನಡ ಬೈಬಲ್ (Kannada) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-kn-600.webp`,
	},
	'lang-kn-pb': {
		title: 'ಕನ್ನಡ ಬೈಬಲ್ (Kannada) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-kn-600.webp`,
	},
	'lang-ki-hb': {
		title: 'Bibilia ya Gĩkũyũ (Kikuyu) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ki-600.webp`,
	},
	'lang-ki-pb': {
		title: 'Bibilia ya Gĩkũyũ (Kikuyu) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ki-600.webp`,
	},
	'lang-rw-hb': {
		title: "Bibiliya y'Ikinyarwanda (Kinyarwanda) — Hardback",
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-rw-600.webp`,
	},
	'lang-rw-pb': {
		title: "Bibiliya y'Ikinyarwanda (Kinyarwanda) — Paperback",
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-rw-600.webp`,
	},
	'lang-sgc-hb': {
		title: 'Bukuit ne Tilil ab Kipsigis (Kipsigis) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sgc-600.webp`,
	},
	'lang-sgc-pb': {
		title: 'Bukuit ne Tilil ab Kipsigis (Kipsigis) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sgc-600.webp`,
	},
	'lang-rn-hb': {
		title: "Bibiliya y'Ikirundi (Kirundi) — Hardback",
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-rn-600.webp`,
	},
	'lang-rn-pb': {
		title: "Bibiliya y'Ikirundi (Kirundi) — Paperback",
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-rn-600.webp`,
	},
	'lang-mkw-hb': {
		title: 'Biblia ya Kituba (Kituba) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-mkw-600.webp`,
	},
	'lang-mkw-pb': {
		title: 'Biblia ya Kituba (Kituba) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-mkw-600.webp`,
	},
	'lang-kmr-hb': {
		title: 'Kitêba Pîroz a Kurmancî (Kurmanji Kurdish) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-kmr-600.webp`,
	},
	'lang-kmr-pb': {
		title: 'Kitêba Pîroz a Kurmancî (Kurmanji Kurdish) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-kmr-600.webp`,
	},
	'lang-ln-hb': {
		title: 'Biblia ya Lingala (Lingala) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ln-600.webp`,
	},
	'lang-ln-pb': {
		title: 'Biblia ya Lingala (Lingala) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ln-600.webp`,
	},
	'lang-mg-hb': {
		title: 'Baiboly Malagasy (Malagasy) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-mg-600.webp`,
	},
	'lang-mg-pb': {
		title: 'Baiboly Malagasy (Malagasy) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-mg-600.webp`,
	},
	'lang-ms-hb': {
		title: 'Alkitab Melayu (Malay) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ms-600.webp`,
	},
	'lang-ms-pb': {
		title: 'Alkitab Melayu (Malay) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ms-600.webp`,
	},
	'lang-ml-hb': {
		title: 'മലയാളം ബൈബിൾ (Malayalam) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ml-600.webp`,
	},
	'lang-ml-pb': {
		title: 'മലയാളം ബൈബിൾ (Malayalam) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ml-600.webp`,
	},
	'lang-nag-hb': {
		title: 'Nagamese Pobitro Kitab (Nagamese) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-nag-600.webp`,
	},
	'lang-nag-pb': {
		title: 'Nagamese Pobitro Kitab (Nagamese) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-nag-600.webp`,
	},
	'lang-or-hb': {
		title: 'ଓଡ଼ିଆ ବାଇବଲ (Odia) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-or-600.webp`,
	},
	'lang-or-pb': {
		title: 'ଓଡ଼ିଆ ବାଇବଲ (Odia) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-or-600.webp`,
	},
	'lang-om-hb': {
		title: 'Macaafa Qulqulluu Oromoo (Oromo) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-om-600.webp`,
	},
	'lang-om-pb': {
		title: 'Macaafa Qulqulluu Oromoo (Oromo) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-om-600.webp`,
	},
	'lang-ps-hb': {
		title: 'د پښتو سپیڅلی کتاب (Pashto) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ps-600.webp`,
	},
	'lang-ps-pb': {
		title: 'د پښتو سپیڅلی کتاب (Pashto) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ps-600.webp`,
	},
	'lang-sd-hb': {
		title: 'سنڌي بائيبل (Sindhi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-sd-600.webp`,
	},
	'lang-sd-pb': {
		title: 'سنڌي بائيبل (Sindhi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-sd-600.webp`,
	},
	'lang-so-hb': {
		title: 'Kitaabka Quduuska ah ee Soomaaliga (Somali) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-so-600.webp`,
	},
	'lang-so-pb': {
		title: 'Kitaabka Quduuska ah ee Soomaaliga (Somali) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-so-600.webp`,
	},
	'lang-azb-hb': {
		title: 'تۆرکجه موقدس کتاب (South Azerbaijani) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-azb-600.webp`,
	},
	'lang-azb-pb': {
		title: 'تۆرکجه موقدس کتاب (South Azerbaijani) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-azb-600.webp`,
	},
	'lang-th-hb': {
		title: 'พระคัมภีร์​ไทย (Thai) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-th-600.webp`,
	},
	'lang-th-pb': {
		title: 'พระคัมภีร์​ไทย (Thai) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-th-600.webp`,
	},
	'lang-ti-hb': {
		title: 'ናይ ትግርኛ መጽሓፍ ቅዱስ (Tigrinya) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-ti-600.webp`,
	},
	'lang-ti-pb': {
		title: 'ናይ ትግርኛ መጽሓፍ ቅዱስ (Tigrinya) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-ti-600.webp`,
	},
	'lang-tw-hb': {
		title: 'Twi Twerɛ Kronkron (Twi) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-tw-600.webp`,
	},
	'lang-tw-pb': {
		title: 'Twi Twerɛ Kronkron (Twi) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-tw-600.webp`,
	},
	'lang-xh-hb': {
		title: 'IBhayibhile yesiXhosa (Xhosa) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-xh-600.webp`,
	},
	'lang-xh-pb': {
		title: 'IBhayibhile yesiXhosa (Xhosa) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-xh-600.webp`,
	},
	'lang-yaf-hb': {
		title: 'Masonuku Matoma ma Kiyaka (Yaka) — Hardback',
		retail: 9999,
		img: `${ASSETS}/lang/v2/lang-yaf-600.webp`,
	},
	'lang-yaf-pb': {
		title: 'Masonuku Matoma ma Kiyaka (Yaka) — Paperback',
		retail: 7999,
		img: `${ASSETS}/lang/v2/lang-yaf-600.webp`,
	},
};
for (const [sku, e] of Object.entries(CATALOG_LANG_EDITIONS))
	if (!(sku in EDITIONS)) EDITIONS[sku] = e;
// END CATALOG LANGUAGE EDITIONS
// SHIPS ON PUBLICATION (pmshipping 2026-11-25 ruling, option 2; Kevin 10-29 L1126 / 10-30 L1197 "Buy now on all 80"):
// a DIRECT-SALE language edition Ingram cannot print yet (isbn-list.json onSale:false = not yet Title Available; the
// ISBN master flips on_sale at Title Available) is still sold, but its Stripe line and order record SAY it ships on
// publication, so neither the buyer nor the shipper desk mistakes it for an order that can print today. Applied HERE,
// outside fhb-chain.py edition-roster's two generated regions, from data the engine already ships: a roster re-run
// cannot drop it, and it disappears by itself the day the language goes on sale. Never doubled, never on a pre-order.
export const SHIPS_ON_PUBLICATION = ' (ships on publication)';
for (const l of (isbnList as unknown as { languages: { code?: string; onSale?: boolean }[] })
	.languages)
	for (const b of ['hb', 'pb'] as const) {
		const e = l.code && l.onSale === false ? EDITIONS[`lang-${l.code}-${b}`] : undefined;
		if (e && !/\((pre-order|ships on publication)\)$/.test(e.title))
			EDITIONS[`lang-${l.code}-${b}`] = { ...e, title: e.title + SHIPS_ON_PUBLICATION };
	}
/** True when this SKU is a direct-sale language edition not yet on sale (its line says "ships on publication"). */
export const shipsOnPublication = (sku: string): boolean =>
	Boolean(EDITIONS[canonicalSku(sku)]?.title.endsWith(SHIPS_ON_PUBLICATION));

// OLD LANGUAGE CODES STAY ACCEPTED (pmbuilder 2026-11-26, Twi: ONE code tw; it was first sold as lang-ak-hb/pb).
// isbn-list.json `aliases` (GENERATED from ISBNS.json code_aliases) names an edition's old codes. lang-<alias>-hb|pb
// is the SAME product as lang-<code>-hb|pb — same EDITIONS entry, same ISBN — never a second one: checkout counts it
// as the canonical SKU (existing links, saved carts), bibleSkuIsbn and the shipper desk resolve it (existing orders,
// Stripe metadata). Outside fhb-chain.py edition-roster's generated regions, from data the engine already ships.
export const SKU_ALIASES: Record<string, string> = {};
for (const l of (isbnList as unknown as { languages: { code?: string; aliases?: string[] }[] })
	.languages)
	for (const a of l.code ? (l.aliases ?? []) : [])
		for (const b of ['hb', 'pb'] as const)
			if (EDITIONS[`lang-${l.code}-${b}`] && !EDITIONS[`lang-${a}-${b}`])
				SKU_ALIASES[`lang-${a}-${b}`] = `lang-${l.code}-${b}`;
/** The SKU checkout sells for `sku`: itself, or the canonical SKU an old-code alias names. */
export const canonicalSku = (sku: string): string => SKU_ALIASES[sku] ?? sku;

// BOOKS THAT ARE NOT BIBLES, sold through this same checkout (Kevin 2026-11-10: "point Beloved Identity to
// FHB too. Build a checkout page to be fulfilled through ingram"). Kept in its own block, outside EDITIONS,
// so pricing-verify (which proves every EDITIONS SKU is on the Bible order forms, weighs one product on the
// ladder, and matches ISBNS.json) is not asked to treat a $9.99 book as a Bible.
//   `books: 0`  = it adds NOTHING to the Bible volume ladder (Kevin: no volume discount, and it does not
//                 count toward the Bible tiers). It is still a physical copy: far-band quotes, expedited
//                 shipping and the fulfilment count use volumesFor, which is 1.
//   Discounts   = none. order-pricing.ts DISCOUNT_EXEMPT keeps it at list price under every offer.
// FHB-BOOKS (Kevin 2026-11-13 L1959): every book format comes from src/data/books.json (adding a book = data).
// Beloved Identity's row carries the exact values this block held by hand (Kevin 2026-11-10), so its Stripe
// line is unchanged. A book whose status is not "live" is not sellable here.
const US_CARD_PCT = 0.029;
const US_CARD_FIXED_USD = 0.3;
/** PENDING KEVIN (2026-12-07): refuse a US book with no MEASURED US fulfilment cost (book-us-costs.json)? true = fail closed,
 *  which today stops ~84 book SKUs (incl. RIAB, Beloved Identity) selling in the US until their cost is measured. false = such
 *  a book sells as before, outside the US cost guard. Measured books are guarded either way. */
export const US_REFUSE_UNMEASURED_BOOKS = false;
/** US net per copy of a book at `unitCents` with a measured US landed cost: Stripe's US card fee (2.9% + 30c) off. */
export const usBookNet = (unitCents: number, costUsd: number): number =>
	unitCents / 100 - (unitCents / 100) * US_CARD_PCT - US_CARD_FIXED_USD - costUsd;
/** PER-BOOK BULK TIER, MARGIN-CHECKED (order-pricing.ts BOOK_BULK_TIERS; Kevin 2026-11-20 Outrageously Loved: 10-24
 *  20%, 25-99 30%, 100+ 40%). The percent `qty` copies of `slug` shipped to `destCode` take off list: the book's OWN
 *  ladder (US only, that SKU's quantity only), and only while the book's MEASURED US landed cost (book-us-costs.json)
 *  keeps the discounted copy at its floor (floor_usd) after Stripe's US card fee. A rung that fails steps down to the
 *  next; no measured cost, or a SKU the store does not sell (a `pending` row has no EDITIONS entry) = 0. Fail closed,
 *  never a guess. `costs` is injectable for the tests. */
export function bookTierFor(
	slug: string,
	qty: number,
	destCode = 'US',
	costs: Record<string, number> = bookUsCosts.usd as Record<string, number>,
): { pct: number; reason: string } {
	const want = bookTierPct(slug, qty, destCode);
	if (want <= 0) return { pct: 0, reason: 'no tier' };
	const book = BOOK_SKUS[slug];
	const retail = EDITIONS[slug]?.retail;
	if (!book || retail == null) return { pct: 0, reason: `${slug} is not sold` };
	const cost = costs[slug];
	if (cost == null) return { pct: 0, reason: `${slug} has no measured US cost` };
	for (const t of (BOOK_BULK_TIERS[slug] ?? []) as Tier[]) {
		if (t.pct > want) continue;
		const net = usBookNet(unitAfter(retail, t.pct), cost * costTaxFactor('US'));
		if (net >= book.floorUsd) return { pct: t.pct, reason: `net ${net.toFixed(2)}` };
	}
	return { pct: 0, reason: `${slug} under its floor at every tier` };
}

/** FHB-BOOKS: Stripe metadata for every book line in a cart, for author reporting (Kevin 2026-11-13: title,
 *  ISBN, format, country, date, net). net_usd = per-copy net after Stripe's fee and the book's MEASURED landed
 *  cost for that country (marginGuard.netPerItemUsd, the same figure the margin floor uses), times qty.
 *  US: the book's measured us_cost_usd and Stripe's US card fee; a book without one records net_usd=unmeasured. */
export function bookSaleMetadata(
	counts: Record<string, number>,
	destCode: string,
	dest: Parameters<typeof netPerItemUsd>[2] | null,
	pct: number,
	now = new Date(),
	firstOrder = false,
	/** sku -> the per-book bulk percent the line is charged at (bookTierFor); absent = the order's own offer */
	bookPct: Record<string, number> = {},
	/** the SMP books' order plan abroad (marginGuard.smpOrderPlan, 1A 2026-12-08): their units + the ONE shipping line */
	smp?: { units: Record<string, number>; shippingCents: number },
): Record<string, string> {
	const out: Record<string, string> = {};
	let k = 0;
	// the SMP books abroad net as ONE order (their shipping line pays the parcel): each line takes its share by value
	const smpItems = Object.entries(smp?.units ?? {}).map(([s, u]) => ({
		slug: s,
		qty: counts[s] ?? 0,
		unitCents: u,
	}));
	const smpNet =
		dest && smpItems.length ? orderNetUsd(smpItems, dest, smp?.shippingCents ?? 0) : null;
	const smpGoods = smpItems.reduce((t, it) => t + it.qty * it.unitCents, 0);
	for (const [slug, qty] of Object.entries(counts)) {
		const b = BOOK_SKUS[slug];
		if (!b || qty <= 0) continue;
		const unit = bookPct[slug]
			? unitAfter(EDITIONS[slug].retail, bookPct[slug])
			: (smp?.units[slug] ?? chargedUnit(slug, EDITIONS[slug].retail, pct, firstOrder, dest));
		const fee = dest ? handlingFeeCents(slug, unit, dest) : 0;
		// US: no country-list cost row, so the book's own MEASURED US cost (book-skus.json us_cost_usd) and
		// Stripe's standard US card fee (2.9% + 30c); unmeasured stays 'unmeasured', never a guess.
		const us = (bookUsCosts.usd as Record<string, number>)[slug] ?? null;
		// Author reporting needs a MEASURED net: a sale priced on the one-engine Bible-cost fallback (no own cost
		// for that country) reports 'unmeasured', never the fallback's estimate.
		const ownCost =
			(dest?.landed_cost_usd as Record<string, unknown> | undefined)?.[b.costKey] != null;
		const per = dest
			? ownCost
				? smp?.units[slug] != null
					? smpNet && smpGoods > 0
						? (smpNet.net * unit) / smpGoods
						: null
					: netPerItemUsd(slug, unit, dest, fee)
				: null
			: destCode === 'US' && us != null
				? unit / 100 - (unit / 100) * US_CARD_PCT - US_CARD_FIXED_USD - us
				: null;
		const net = per == null ? 'unmeasured' : (per * qty).toFixed(2);
		k += 1;
		out[`metadata[book_${k}]`] = [
			`title=${b.title}`,
			`isbn=${b.isbn}`,
			`format=${b.format}`,
			`qty=${qty}`,
			`unit_cents=${unit}`,
			`fee_cents=${fee}`,
			`country=${destCode}`,
			`date=${now.toISOString().slice(0, 10)}`,
			`net_usd=${net}`,
		]
			.join('|')
			.slice(0, 500);
	}
	if (k) out['metadata[book_lines]'] = String(k);
	return out;
}

// 3ee-1 (pmseoaeo 2026-11-13): BIBLE sales carry the same fields as book sales. ISBNs come from
// src/data/isbn-list.json, GENERATED from the publisher's ISBN master (projects/fhb-isbn-list/build.py); nothing
// is typed here. Server-only on purpose: order-pricing.ts is in the browser bundle and this table is not.
type IsbnPair = { hb: string; pb: string };
const ISBN_LIST = isbnList as unknown as {
	general: (IsbnPair & { colour: string })[];
	audience: (IsbnPair & { slug: string })[];
	journaling: IsbnPair;
	largePrint: (IsbnPair & { vol: number })[];
	languages: (IsbnPair & { code?: string; aliases?: string[] })[];
};
const ISBN_BY_STEM: Record<string, IsbnPair> = {
	...Object.fromEntries(
		ISBN_LIST.general.map((g) => [`general-regular-${g.colour.toLowerCase()}`, g]),
	),
	...Object.fromEntries(ISBN_LIST.audience.map((a) => [a.slug, a])),
	journaling: ISBN_LIST.journaling,
	...Object.fromEntries(ISBN_LIST.largePrint.map((v) => [`lp-vol${v.vol}`, v])),
	...Object.fromEntries(
		ISBN_LIST.languages.filter((l) => l.code).map((l) => [`lang-${l.code}`, l]),
	),
	// an old code (isbn-list aliases) resolves to the SAME pair, never one of its own
	...Object.fromEntries(
		ISBN_LIST.languages.flatMap((l) =>
			l.code ? (l.aliases ?? []).map((a) => [`lang-${a}`, l] as const) : [],
		),
	),
};

/** ISBN + format of a Bible SKU (<stem>-hb|pb). The Large Print SET has no ISBN of its own: 'none'.
 *  null = unmappable (the caller writes isbn=unresolved; scripts/bible-sale-metadata.test.mjs fails the build). */
export function bibleSkuIsbn(
	slug: string,
): { isbn: string; format: 'Hardback' | 'Paperback' } | null {
	const m = /^(.+)-(hb|pb)$/.exec(slug);
	if (!m) return null;
	const format = m[2] === 'hb' ? 'Hardback' : 'Paperback';
	if (m[1] === 'lp-set') return { isbn: 'none', format };
	const isbn = ISBN_BY_STEM[m[1]]?.[m[2] as 'hb' | 'pb'];
	return isbn ? { isbn, format } : null;
}

/** Stripe allows 50 metadata keys per session. */
export const STRIPE_META_KEYS_MAX = 50;

/** 3ee-1: one line per Bible SKU, the book fields (title|isbn|format|qty|unit_cents|fee_cents|country|date|
 *  net_usd), lines joined by ';' and PACKED into bible_1, bible_2… each under Stripe's 500-char value cap, never
 *  past `keyBudget` keys (a 100-SKU cart must not break the 50-key limit). Lines that do not fit are COUNTED in
 *  bible_unrecorded, never silently lost, and never fail the checkout. net_usd: measured landed cost for the
 *  country (same figure as the margin floor); the US has no measured Bible cost, so US = unmeasured. */
export function bibleSaleMetadata(
	counts: Record<string, number>,
	destCode: string,
	dest: Parameters<typeof netPerItemUsd>[2] | null,
	pct: number,
	keyBudget: number,
	now = new Date(),
): Record<string, string> {
	const lines: string[] = [];
	for (const [slug, qty] of Object.entries(counts)) {
		if (qty <= 0 || BOOK_SKUS[slug] || !EDITIONS[slug]) continue;
		const unit = chargedUnit(slug, EDITIONS[slug].retail, pct, false, dest);
		const fee = dest ? handlingFeeCents(slug, unit, dest) : 0;
		const per = dest ? netPerItemUsd(slug, unit, dest, fee) : null;
		const id = bibleSkuIsbn(slug);
		lines.push(
			[
				`title=${EDITIONS[slug].title.replace(/[;|]/g, ',').slice(0, 90)}`,
				`isbn=${id?.isbn ?? 'unresolved'}`,
				`format=${id?.format ?? 'unknown'}`,
				`qty=${qty}`,
				`unit_cents=${unit}`,
				`fee_cents=${fee}`,
				`country=${destCode}`,
				`date=${now.toISOString().slice(0, 10)}`,
				`net_usd=${per == null ? 'unmeasured' : (per * qty).toFixed(2)}`,
			].join('|'),
		);
	}
	const out: Record<string, string> = {};
	if (!lines.length) return out;
	// Reserve bible_lines + bible_unrecorded so the count keys always fit.
	const maxChunks = Math.max(0, keyBudget - 2);
	const chunks: string[] = [];
	let cur = '';
	let inCur = 0; // lines in `cur`
	let stored = 0; // lines in pushed chunks
	for (const l of lines) {
		if (cur && cur.length + 1 + l.length <= META_VALUE_MAX) {
			cur = `${cur};${l}`;
			inCur++;
			continue;
		}
		if (cur) {
			chunks.push(cur);
			stored += inCur;
		}
		cur = '';
		inCur = 0;
		if (chunks.length >= maxChunks) break;
		cur = l.slice(0, META_VALUE_MAX);
		inCur = 1;
	}
	if (cur && chunks.length < maxChunks) {
		chunks.push(cur);
		stored += inCur;
	}
	chunks.forEach((c, i) => {
		out[`metadata[bible_${i + 1}]`] = c;
	});
	out['metadata[bible_lines]'] = String(lines.length);
	if (stored < lines.length) out['metadata[bible_unrecorded]'] = String(lines.length - stored);
	return out;
}

const BOOK_EDITIONS: Record<
	string,
	{ title: string; retail: number; img: string; books: number; name: string; desc: string }
> = Object.fromEntries(
	// Sold SKUs: every format of a LIVE book on this site's catalogue (books.json), plus every registry row another site
	// owns (owner_site 'smp': SMP's book pages carry their own copy; pmseoaeo 2026-11-13 23:26Z #4 "B", plan D5). Such a
	// row with no measured cost_key sells US-only: checkoutForm refuses any country without its landed cost.
	[
		...(booksCatalog.books as { status: string; formats: string[] }[])
			.filter((b) => b.status === 'live')
			.map((b) => b.formats.filter((sku) => SOLD_ROWS[sku])),
		Object.entries(SOLD_ROWS as Record<string, { owner_site?: string }>)
			.filter(([, f]) => f.owner_site && f.owner_site !== 'fhb')
			.map(([sku]) => sku),
	].flatMap((formats) =>
		formats.map((sku) => {
			const f = SOLD_ROWS[sku];
			return [
				sku,
				{
					title: f.checkout_title as string,
					name: f.checkout_name as string,
					desc: f.checkout_desc as string,
					retail: f.list_cents as number,
					books: 0,
					img: f.checkout_img as string,
				},
			];
		}),
	),
);
for (const [sku, e] of Object.entries(BOOK_EDITIONS)) EDITIONS[sku] = e;

// The SET MUST NEVER COST MORE than the same three volumes bought separately, in either
// binding. Kevin's prices satisfy it today (299.99 < 329.97 HB, 249.99 < 279.97 PB), but a
// later edit to one volume's price could silently invert it, and a "set" that costs more
// than its parts is the kind of defect a buyer finds before we do. Checked at module load so
// a bad price cannot reach a checkout session, and asserted directly by the unit test.
export const setSavings = (binding: 'pb' | 'hb') => {
	const parts = (['lp-vol1', 'lp-vol2', 'lp-vol3'] as const).reduce(
		(s, v) => s + EDITIONS[`${v}-${binding}`].retail,
		0,
	);
	return parts - EDITIONS[`lp-set-${binding}`].retail;
};
for (const binding of ['pb', 'hb'] as const) {
	if (setSavings(binding) < 0) {
		throw new Error(
			`Large Print set (${binding}) costs more than its three volumes bought separately — ` +
				'fix the prices in projects/fhb-print-bible/editions/ISBNS.json and here.',
		);
	}
}

// Volume ladder. 1–9 pays full price; the published tiers stop at 250 because anyone
// buying 500+ negotiates directly, and publishing a 40% tier would permanently anchor the
// book at $59.99 (Kevin 2026-08-23, after reviewing category benchmarks).
// MUST match src/pages/print.astro `tiers`.
const TIERS: { min: number; pct: number }[] = [
	{ min: 250, pct: 30 },
	{ min: 100, pct: 25 },
	{ min: 50, pct: 20 },
	{ min: 25, pct: 15 },
	{ min: 10, pct: 10 },
	{ min: 1, pct: 0 },
];
const tierFor = (total: number) => TIERS.find((t) => total >= t.min) ?? null;

// STRIPE TAX CODES (Kevin 2026-12-02 "1 impliment 1-5 above", sales-tax-nexus-stripe-20261202.md Part 3 #1/#2/#4;
// every id + name verified against GET /v1/tax_codes 2026-12-02). Stripe HAS book-specific codes; states treat
// Bibles, books, e-books and handling differently, so each line says exactly what it is.
export const BOOK_TAX_CODE = 'txcd_35010000'; // "Books" (printed)
export const BIBLE_TAX_CODE = 'txcd_35010410'; // "Bibles" (printed)
export const HANDLING_TAX_CODE = 'txcd_92010004'; // "Handling Charge" (the per-copy international handling line)
export const SHIPPING_TAX_CODE = 'txcd_92010001'; // "Shipping" (the SMP books' one order shipping line, 1A 2026-12-08)
export const SHIPPING_LINE_NAME = 'Shipping & handling';
export const EBOOK_TAX_CODE = 'txcd_10302000'; // "Digital Books - downloaded - non subscription - with permanent rights"
/** The printed-goods tax code for one engine SKU: Bibles -> Bibles, every other book -> Books. */
export function printTaxCode(sku: string): string {
	return BOOK_SKUS[sku] ? BOOK_TAX_CODE : BIBLE_TAX_CODE;
}

export const EMAIL_RE = /^[^\s@'"\\]+@[^\s@'"\\]+\.[^\s@'"\\]+$/;
export function encodeForm(obj: Record<string, string | number>): string {
	return Object.entries(obj)
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
		.join('&');
}

// ── OPTION C TAGS (Kevin 2026-11-16 "1 store SMP. 2 shop windows FHB and SMP") ─────────────────────────────────────
// ONE store (this engine, one Stripe account), TWO shop windows. Every store Checkout Session says where it was sold
// (site: fhb | smp | vaneure), which shop window that is (window: fhb | smp; vaneure is an SMP author site, so smp) and
// what was sold (family: bible | fh_book | smp_book | bible_ebook, '+'-joined in that order for a mixed cart).
// FH book = a book in the FHB catalogue (src/data/books.json); every other registry book is an SMP book.
// storeTagErrors() is the ONE check: every function that creates a session refuses (no Stripe call) when it fails.
export const STORE_TAG_KEYS = ['metadata[site]', 'metadata[window]', 'metadata[family]'] as const;
export const STORE_SITES: Record<string, 'fhb' | 'smp'> = {
	fhb: 'fhb',
	smp: 'smp',
	vaneure: 'smp',
};
// fh_ebook / smp_ebook (Kevin 2026-11-16 "We point to our own ebook sales"): a book's eBook (EBOOK_SKUS below).
export const PRODUCT_FAMILIES = [
	'bible',
	'fh_book',
	'smp_book',
	'bible_ebook',
	'fh_ebook',
	'smp_ebook',
] as const;
export type ProductFamily = (typeof PRODUCT_FAMILIES)[number];
const FH_BOOK_SLUGS = new Set((booksCatalog.books as { slug: string }[]).map((b) => b.slug));
/** The product family of one engine SKU, or null for a SKU the engine does not sell. */
export function familyOfSku(sku: string): ProductFamily | null {
	if (BOOK_SKUS[sku]) return FH_BOOK_SLUGS.has(BOOK_SKUS[sku].bookSlug) ? 'fh_book' : 'smp_book';
	if (EBOOK_SKUS[sku])
		return FH_BOOK_SLUGS.has(EBOOK_SKUS[sku].bookSlug) ? 'fh_ebook' : 'smp_ebook';
	return EDITIONS[canonicalSku(sku)] ? 'bible' : null;
}
/** The family tag of a cart: every family with a quantity, in PRODUCT_FAMILIES order, '+'-joined ('' when empty). */
export function familyOf(counts: Record<string, number>): string {
	const got = new Set<string>();
	for (const [sku, n] of Object.entries(counts)) if (Number(n) > 0) got.add(familyOfSku(sku) ?? '');
	return PRODUCT_FAMILIES.filter((f) => got.has(f)).join('+');
}
/** The three Option C tags for a session sold on `site` (an unknown site is not tagged: storeTagErrors fails it). */
export function storeTags(site: string, family: string): Record<string, string> {
	return {
		'metadata[site]': site,
		'metadata[window]': STORE_SITES[site] ?? '',
		'metadata[family]': family,
	};
}
/** Why a session form is NOT properly tagged ([] = tagged). A session with any error must never reach Stripe. */
export function storeTagErrors(form: Record<string, string | number>): string[] {
	const errs: string[] = [];
	const site = String(form['metadata[site]'] ?? '');
	const win = String(form['metadata[window]'] ?? '');
	const fam = String(form['metadata[family]'] ?? '');
	if (!STORE_SITES[site]) errs.push(`site '${site}' is not a store site`);
	else if (win !== STORE_SITES[site])
		errs.push(`window '${win}' is not ${STORE_SITES[site]} for site ${site}`);
	if (!fam || fam.split('+').some((f) => !(PRODUCT_FAMILIES as readonly string[]).includes(f)))
		errs.push(`family '${fam}' is not a product family`);
	if (Object.keys(form).filter((k) => k.startsWith('metadata[')).length > STRIPE_META_KEYS_MAX)
		errs.push(`more than ${STRIPE_META_KEYS_MAX} metadata keys`);
	return errs;
}

// The Stripe-backed first-order lookups (moved verbatim from functions/dvc-checkout.ts, Phase 3: one copy for
// every checkout that uses the engine). Read-only GETs against the store's Stripe account.
// A FIRST ORDER = this email has never bought from the STORE (Kevin 2026-11-14: "Someone who has never purchased
// anything off our new SMP store"). Only paid Checkout sessions the store itself created count: kind dvc_print
// (this engine, Bibles + books) and print_bulk (the retired /print bulk path). Other payments on the same Stripe
// account (publishing invoices, pre-release sales, app charges) no longer make a buyer a "repeat".
// ebook_direct (2026-11-16): an eBook bought from the store is a store purchase too, so it ends the first order.
// audiobook_direct, tbl_ebook, ebook_bundle (I22 2026-11-23): TBL's audiobook, FHB language eBook and series bundle
// sales are store orders too (one store, TBL window), so they end the first order.
// tbl_cart (315, Kevin L5692, 2026-12-26): a TBL cart purchase (library-billing-store kind tbl_cart) ends it too, so it
// is not offered again on SMP or FHB (TBL's own tblIsFirstOrder already counts it).
export const STORE_ORDER_KINDS: readonly string[] = [
	'dvc_print',
	'print_bulk',
	'ebook_direct',
	'audiobook_direct',
	'tbl_ebook',
	'ebook_bundle',
	'tbl_cart',
];
export async function isFirstOrder(email: string, key: string): Promise<boolean> {
	const get = async (path: string) => {
		const r = await fetch(`https://api.stripe.com/v1/${path}`, {
			headers: { authorization: `Bearer ${key}` },
		});
		if (!r.ok) throw new Error(`stripe ${r.status}`);
		return (await r.json()) as { data: Record<string, unknown>[]; has_more?: boolean };
	};
	try {
		for (const e of new Set([email, email.toLowerCase()])) {
			const s = await get(
				`checkout/sessions?status=complete&limit=100&customer_details[email]=${encodeURIComponent(e)}`,
			);
			if (
				s.data.some(
					(x) =>
						x.payment_status === 'paid' &&
						STORE_ORDER_KINDS.includes(
							String((x.metadata as Record<string, unknown> | null)?.kind ?? ''),
						),
				)
			)
				return false;
		}
		return true;
	} catch {
		return false;
	}
}

/** The live WELCOME15 promotion code, only if its coupon still says FIRST_ORDER_PCT. */
export async function firstOrderPromo(key: string): Promise<string | null> {
	try {
		const r = await fetch(
			`https://api.stripe.com/v1/promotion_codes?active=true&limit=1&code=${FIRST_ORDER_CODE}`,
			{ headers: { authorization: `Bearer ${key}` } },
		);
		if (!r.ok) return null;
		const d = (await r.json()) as {
			data: { id: string; coupon?: { percent_off?: number; valid?: boolean } }[];
		};
		const p = d.data[0];
		return p && p.coupon?.valid && p.coupon.percent_off === FIRST_ORDER_PCT ? p.id : null;
	} catch {
		return null;
	}
}

/** What the order form posts. */
export type OrderPayload = {
	counts?: Record<string, number>;
	returnPath?: string;
	email?: string;
	country?: string;
	/** the order form asks: is this email a first order? (no session is created) */
	firstOrderCheck?: boolean;
};
/** The caller's Stripe-backed pieces (same calls, same order, as before the extraction). */
export type EngineDeps = {
	/** a Stripe key is bound (else the order is answered { disabled: true }) */
	enabled: boolean;
	isFirstOrder: (email: string) => Promise<boolean>;
	firstOrderPromo: () => Promise<string | null>;
	/** The live Stripe coupon id for a forwarder route's per-order credit, only if it still says the route's amount
	 *  (absent or null = the credit cannot be given, so a forwarder order is refused: never sold without its credit). */
	forwarderCoupon?: (f: Forwarder) => Promise<string | null>;
	/** TBL's base-shipping rule (shipCountries TBL_BASE_SHIPPING, Kevin 2026-12-19 02:01Z); absent = shipping as before.
	 *  A dep, never the payload: the buyer's request can never switch it. */
	baseShipping?: BaseShippingRule;
};
export type EngineResult =
	| { status: number; body: unknown }
	| { form: Record<string, string | number> };

/** One order -> the Stripe Checkout Session form, or the refusal the endpoint answers with. */
export async function checkoutForm(
	payload: OrderPayload,
	requestUrl: string,
	deps: EngineDeps,
): Promise<EngineResult> {
	const reply = (body: unknown, status = 200): EngineResult => ({ status, body });
	const counts: Record<string, number> = {};
	for (const slug of Object.keys(EDITIONS)) {
		const n = Math.floor(Number(payload.counts?.[slug] ?? 0));
		if (!Number.isFinite(n) || n < 0) return reply({ error: 'invalid_selection' }, 400);
		counts[slug] = n;
	}
	// an old-code SKU (SKU_ALIASES: lang-ak-hb = lang-tw-hb) is counted as its canonical SKU: one product, one line
	for (const [alias, slug] of Object.entries(SKU_ALIASES)) {
		const n = Math.floor(Number(payload.counts?.[alias] ?? 0));
		if (!Number.isFinite(n) || n < 0) return reply({ error: 'invalid_selection' }, 400);
		counts[slug] += n;
	}
	// THRESHOLDS COUNT PRODUCTS, one per SKU in the cart (Kevin 2026-09-17). A set is one
	// product however many volumes are in the box, so four sets are four products — the
	// same arithmetic as four of anything else.
	const total = Object.entries(counts).reduce(
		(s, [slug, n]) => s + n * (EDITIONS[slug].books ?? 1),
		0,
	);
	// A discount-exempt book adds nothing to the ladder (books: 0), so a cart of only that book has a
	// Bible total of 0: it is a real order with no tier and nothing the discounts can apply to.
	const exemptQty = Object.entries(counts).reduce(
		(s, [slug, n]) => s + (BOOK_SKUS[slug] ? n : 0),
		0,
	);
	const tier = total < 1 && exemptQty > 0 ? { min: 0, pct: 0 } : tierFor(total);
	// tierFor covers everything from 1 upward, so a null here means an empty order.
	if ((total < 1 && exemptQty < 1) || tier === null) return reply({ error: 'empty' }, 400);
	// One line item per SKU, and Stripe refuses a session with more than 100 of them.
	if (Object.values(counts).filter((n) => n > 0).length > MAX_LINE_ITEMS) {
		return reply(
			{
				error: 'too_many_items',
				message: `One order can hold up to ${MAX_LINE_ITEMS} different editions. Please split it into two orders.`,
			},
			400,
		);
	}

	// FAR-BAND BULK QUOTE (unit 2kx, Kevin 2026-11-09): 10+ physical copies to a far_band country
	// are never sold here. Refused before any Stripe call, whatever the client sent.
	const destCode = String(payload.country ?? 'US').toUpperCase();
	const dest = countryFor(destCode);
	const copies = Object.entries(counts).reduce((s, [slug, n]) => s + n * volumesFor(slug), 0);
	if (bulkQuoteRequired(dest?.bulkQuote, copies)) {
		return reply({ error: 'bulk_quote_required', message: BULK_QUOTE_COPY.error }, 400);
	}

	if (!deps.enabled) {
		return reply({ disabled: true, message: 'Checkout is not enabled yet.' });
	}

	// The apex router proxies this request, so new URL(request.url).origin resolves to
	// the raw Pages host and buyers were returned to fathersheartbible.pages.dev after
	// paying. Rewrite ONLY the production Pages host: preview deployments carry a
	// subdomain (dev.… / <hash>.…) and must keep sending their test purchases to
	// themselves, not to production.
	// Best discount, never both: the first-order 15% replaces the volume tier only when it is
	// larger AND this email has never paid before. Tie or larger tier → the tier, no lookup.
	const email = String(payload.email ?? '').trim();
	const validEmail = email.length <= 254 && EMAIL_RE.test(email);
	// MARGIN FLOOR + INTERNATIONAL HANDLING (units 2jz, 2kj). Destination: defaults to US (every form
	// before international shipping). A country that is not in the LIVE list (pending, unknown,
	// malformed) is refused, never passed to Stripe. US is outside the guard and shows no fee; every
	// other country needs a landed cost, or the sale cannot be sized and is refused (fail closed).
	const intl = destCode !== 'US';
	if (dest && intl && !dest.landed_cost_usd) {
		return reply(
			{ error: 'country_not_served', message: 'We do not ship to that country yet.' },
			400,
		);
	}
	// ONE ENGINE (Kevin 2026-11-15): a book is sized on its own measured landed cost, else the per-book cost model
	// (Kevin 2026-11-24), capped at the country's Bible cost (marginGuard.landedUnitCost). Refused only when nothing prices it.
	const unsized = Object.entries(counts).some(([slug, n]) => {
		if (n <= 0 || !BOOK_SKUS[slug]) return false;
		const via = forwarderFor(slug, dest);
		return via
			? forwarderLandedUsd(slug, via) == null
			: landedUnitCost(slug, dest?.landed_cost_usd, dest?.code) == null;
	});
	if (intl && unsized) {
		return reply(
			{ error: 'country_not_served', message: 'We do not ship that book to that country yet.' },
			400,
		);
	}
	const lines = Object.entries(counts)
		.filter(([, n]) => n > 0)
		.map(([slug]) => ({ slug, retail: EDITIONS[slug].retail }));
	// Only Bibles can take a discount; a cart of nothing else has none to apply.
	// Every line takes the first-order 15% (Bibles and books alike, Kevin 2026-11-14).
	const discountable = Object.entries(counts).some(([, n]) => n > 0);
	// FIRST-ORDER 15% IS FOR FHB BIBLES ONLY (Kevin 2026-12-08 "15% off is FHB only"; 315, L5692, 2026-12-26: no book of
	// any owner, print or eBook): a cart of books alone never looks it up, and paidUnit keeps every book line at list.
	// 315 (Kevin L5692, rule L4316/L5477): only an FHB BIBLE edition is eligible; any book (SMP or FHB) is not, and an
	// unknown SKU is not. A cart holding any book takes the 15% per Bible unit, never as a session-wide coupon.
	const smpLines = Object.entries(counts).some(([slug, n]) => n > 0 && Boolean(BOOK_SKUS[slug]));
	const firstOrderEligible = Object.entries(counts).some(
		([slug, n]) => n > 0 && familyOfSku(slug) === 'bible',
	);
	// A cart holding an SMP book takes the first-order 15% per FHB unit instead of Stripe's order-wide coupon, exactly like
	// international carts, because the coupon would discount the SMP book too. An FHB-only US cart keeps the coupon.
	const perUnitPromo = intl || smpLines;
	// FORWARDER ROUTE (Ukraine / Nova Poshta, Kevin 2026-11-25; Philippines / Buyandship, Kevin 2026-12-03; ship-countries.json
	// UA + PH `forwarder`): a cart holding a
	// SKU in the route's scope, SHIPPED TO the forwarder country (whoever the buyer is: the ship-to decides, Kevin 2026-11-26
	// L3025), ships to the buyer's forwarder address in the US. Decision 1: NO first-order 15% (the per-order credit
	// replaces it); decision 2: the credit is a Stripe amount_off coupon named on the Stripe page, with the explanation in
	// custom_text; scope = the route's ONE setting ('all' physical products, L3025 | 'bibles'). PH has NO credit since
	// 2026-12-03 ("Ukhraine is in a war. PH is not") and still takes no first-order 15% here: that block is per ROUTE
	// (`!fw` below), left as it was pending Kevin.
	const fw = intl
		? (Object.entries(counts)
				.filter(([, n]) => n > 0)
				.map(([slug]) => forwarderFor(slug, dest))
				.find(Boolean) ?? null)
		: null;
	let promo: string | null = null;
	// 1A (Kevin 2026-11-08): WELCOME15 is offered to EVERYONE, every country. The margin check is
	// now only the backstop (handling is sized to the floor, so it drops a discount only when the
	// fee cannot reach it, or the landed cost is unknown).
	// Far band: no volume ladder at all, so the first-order 15% is the only discount on offer.
	const tierPctNow = tierPctFor(dest?.bulkQuote, tier.pct);
	// PER-BOOK BULK TIERS (order-pricing.ts BOOK_BULK_TIERS, Kevin 2026-11-20): a book with its own ladder takes its tier
	// on THAT SKU's quantity (US only, margin-checked by bookTierFor). It never stacks with the first-order 15%: the
	// buyer gets whichever saves more on the whole order (a tie goes to the tiers, which need no first-order lookup),
	// so a first-order lookup runs only when 15% of the order would beat the tiers plus the Bible volume tier.
	const bookPct: Record<string, number> = {};
	let bookSaving = 0;
	for (const [slug, n] of Object.entries(counts)) {
		if (n <= 0 || !BOOK_SKUS[slug]) continue;
		const t = bookTierFor(slug, n, destCode);
		if (t.pct <= 0) continue;
		bookPct[slug] = t.pct;
		bookSaving += (EDITIONS[slug].retail - unitAfter(EDITIONS[slug].retail, t.pct)) * n;
	}
	const bookTiersWin =
		bookSaving > 0 &&
		bookSaving +
			Object.entries(counts).reduce(
				(s, [slug, n]) =>
					s +
					(BOOK_SKUS[slug]
						? 0
						: (EDITIONS[slug].retail - unitAfter(EDITIONS[slug].retail, tierPctNow)) * n),
				0,
			) >=
			Math.round(
				(Object.entries(counts).reduce(
					// the first-order 15% saves only on FHB units (an SMP book takes none, Kevin 2026-12-08)
					(s, [slug, n]) => s + (BOOK_SKUS[slug] ? 0 : EDITIONS[slug].retail * n),
					0,
				) *
					FIRST_ORDER_PCT) /
					100,
			);
	if (firstOrderEligible && validEmail && FIRST_ORDER_PCT > tierPctNow && !bookTiersWin && !fw) {
		const m = marginCheck(lines, FIRST_ORDER_PCT, destCode, undefined, undefined, true);
		if (!m.ok) {
			console.log(`margin-guard: dropped ${FIRST_ORDER_CODE}: ${m.reason}`);
		} else if (await deps.isFirstOrder(email)) {
			promo = await deps.firstOrderPromo();
		}
	}
	// the first-order 15% won: no book tier on top of it (never both)
	if (promo) for (const slug of Object.keys(bookPct)) delete bookPct[slug];
	let pct = promo ? 0 : discountable ? tierPctNow : 0;
	if (!promo && pct > 0) {
		const m = marginCheck(lines, pct, destCode);
		if (!m.ok) {
			console.log(`margin-guard: dropped ${pct}% volume tier: ${m.reason}`);
			pct = 0;
		}
	}
	// Outside the US the first-order discount is taken off each unit instead of by Stripe's coupon,
	// because a percent-off coupon discounts EVERY line, and the handling line must not be discounted
	// (the floor is sized on it). The buyer sees the same 15% as unit prices; the US is unchanged.
	// Last guard, whatever happened above: the order as it will be charged, handling included, must
	// net the floor. If it does not at the discounted price, charge list price; if still not, refuse.
	if (intl) {
		const last = marginCheck(
			lines,
			promo ? FIRST_ORDER_PCT : pct,
			destCode,
			undefined,
			undefined,
			Boolean(promo),
		);
		if (!last.ok) {
			if (!marginCheck(lines, 0, destCode).ok) {
				return reply(
					{ error: 'country_not_served', message: 'We cannot ship that order to that country.' },
					400,
				);
			}
			console.log(`margin-guard: backstop dropped discount: ${last.reason}`);
			promo = null;
			pct = 0;
		}
	}
	// US FULFILMENT-COST GUARD (Kevin 2026-12-07 L4139/L4168: "We can not allow this to happen - EVER"). The US was outside
	// every guard: a book sold at 15% off below its Ingram cost (Maggio 2026-11-30, paid $13.59, Ingram $13.78). Each US book
	// line must clear its floor on its MEASURED US landed cost (book-us-costs.json) x the US tax load, after Stripe's US card
	// fee, at the price it is charged. Below it at the discount: the discount is dropped; below it at list, or no measured
	// cost at all: the order is refused (fail closed, never a guess).
	if (!intl) {
		const usCosts = bookUsCosts.usd as Record<string, number>;
		const usShort = (first: boolean, p: number) =>
			lines.find((l) => {
				const book = BOOK_SKUS[l.slug];
				if (!book) return false;
				const cost = usCosts[l.slug];
				if (cost == null) return false; // unmeasured: refused above when US_REFUSE_UNMEASURED_BOOKS, else unguarded
				const unit = bookPct[l.slug]
					? unitAfter(l.retail, bookPct[l.slug])
					: paidUnit(l.slug, l.retail, p, first);
				return usBookNet(unit, cost * costTaxFactor('US')) < book.floorUsd - 1e-9;
			});
		const unmeasured = lines.find((l) => BOOK_SKUS[l.slug] && usCosts[l.slug] == null);
		if (unmeasured && US_REFUSE_UNMEASURED_BOOKS) {
			console.log(`cost-guard: refused ${unmeasured.slug} to US: no measured US fulfilment cost`);
			return reply(
				{ error: 'country_not_served', message: 'We cannot ship that order right now.' },
				400,
			);
		}
		if (usShort(Boolean(promo), promo ? FIRST_ORDER_PCT : pct)) {
			for (const k of Object.keys(bookPct)) delete bookPct[k];
			promo = null;
			pct = 0;
			const still = usShort(false, 0);
			if (still) {
				console.log(`cost-guard: refused ${still.slug} to US: list price is below fulfilment cost`);
				return reply(
					{ error: 'country_not_served', message: 'We cannot ship that order right now.' },
					400,
				);
			}
			console.log('cost-guard: US discount dropped: a book line would sell below fulfilment cost');
		}
	}
	// NEVER ABOVE LIST (marginGuard.chargedUnit): a line whose discount would cost the buyer more once its handling fee is
	// added is charged at list. An offer that lowers NO line is no offer: the order records none (metadata, line text).
	if (intl && (promo || pct > 0)) {
		const p0 = promo ? FIRST_ORDER_PCT : pct;
		// an SMP book abroad is judged per ORDER (smpOrderPlan: discounted units + shipping < list units + shipping)
		const gains =
			lines.some(
				(l) =>
					!bookPct[l.slug] &&
					!paysOrderShipping(l.slug, dest) &&
					chargedUnit(l.slug, l.retail, p0, Boolean(promo), dest) < l.retail,
			) ||
			Boolean(
				dest &&
					smpOrderPlan(counts, (k) => EDITIONS[k].retail, p0, Boolean(promo), dest)?.discounted,
			);
		if (!gains) {
			console.log(
				`never-above-list: ${promo ? FIRST_ORDER_CODE : `${pct}% tier`} saves nothing to ${destCode}: list price`,
			);
			promo = null;
			pct = 0;
		}
	}
	const unitPctFinal = perUnitPromo && promo ? FIRST_ORDER_PCT : pct;
	const useCode = Boolean(promo) && !perUnitPromo;
	// 1A FOR SMP BOOKS ABROAD (Kevin 2026-12-08 "1A 30% min and buyer pays for shipping. - except on FHB."): the SMP books
	// of an order ship on ONE "Shipping & handling" line sized on the order's real cost (marginGuard.smpOrderPlan); their
	// units come from the same plan. FHB SKUs, the US and forwarder routes never enter it. Nothing prices it: refused.
	const smp =
		intl && dest
			? smpOrderPlan(counts, (k) => EDITIONS[k].retail, unitPctFinal, Boolean(promo), dest)
			: null;
	if (intl && !smp) {
		return reply(
			{ error: 'country_not_served', message: 'We do not ship that book to that country yet.' },
			400,
		);
	}
	const smpShipping = smp?.shippingCents ?? 0;
	// The forwarder credit must exist in Stripe with the route's amount, or the order is refused (fail closed): the buyer
	// was promised the credit on the order form, so a session without it is never created. A route with NO credit (PH,
	// Kevin 2026-12-03 "Ukhraine is in a war. PH is not") never looks a coupon up and never applies one.
	const fwCredit = fw ? forwarderCreditCents(fw) : 0;
	const credit = fw && fwCredit > 0 ? ((await deps.forwarderCoupon?.(fw)) ?? null) : null;
	if (fw && fwCredit > 0 && !credit) {
		console.log(`forwarder: ${fw.id} coupon ${fw.coupon} unavailable: order refused`);
		return reply(
			{
				error: 'credit_unavailable',
				message: `Orders to ${dest?.name ?? destCode} are paused for a moment. Please try again later.`,
			},
			503,
		);
	}
	// `copies` = physical volumes (a Large Print set is three), which scales the expedited price.
	// an SMP book hardcover in the cart (owner_site smp, the books on SMP's BookOrder box, which says the same): the
	// standard estimate uses the measured hardcover print time (plan s8d #1). FHB Bibles and FHB books keep theirs: a
	// change to those is its own decision.
	const hasHardcover = Object.entries(counts).some(
		([slug, n]) => n > 0 && isSmpBook(slug) && isHardbackRow(BOOK_SKUS[slug]),
	);
	const shipForm = checkoutShippingForm(payload.country ?? 'US', copies, undefined, hasHardcover);
	if (!shipForm) {
		return reply(
			{ error: 'country_not_served', message: 'We do not ship to that country yet.' },
			400,
		);
	}
	// The per-copy handling lines: one Stripe line per (binding, fee) with quantity = units, named
	// for the destination (EU: "Import & handling"). Zero where the floor is already met.
	const handling: { binding: string; fee: number; qty: number }[] = [];
	if (dest && intl) {
		for (const [slug, qty] of Object.entries(counts)) {
			if (qty <= 0) continue;
			const fee = handlingFeeCents(
				slug,
				chargedUnit(slug, EDITIONS[slug].retail, unitPctFinal, Boolean(promo), dest),
				dest,
			);
			if (fee <= 0) continue;
			const binding = slug.endsWith('-hb') ? 'hardback' : 'paperback';
			const row = handling.find((h) => h.binding === binding && h.fee === fee);
			if (row) row.qty += qty;
			else handling.push({ binding, fee, qty });
		}
	}
	if (
		Object.values(counts).filter((n) => n > 0).length +
			handling.length +
			(smpShipping > 0 ? 1 : 0) >
		MAX_LINE_ITEMS
	) {
		return reply(
			{
				error: 'too_many_items',
				message: `One order can hold up to ${MAX_LINE_ITEMS} different editions. Please split it into two orders.`,
			},
			400,
		);
	}

	// PRE-ORDER (book-skus.json `_about_preorder`): a line still before its ship_after date is charged now and ships at
	// release. The whole order waits for the LATEST ship_after in it (one shipment), which the session carries for the
	// shipping desk and the buyer email; the Stripe line says so too.
	const preorder: Record<string, string> = {};
	for (const [slug, n] of Object.entries(counts)) {
		const d = n > 0 ? preorderShipAfter(slug) : null;
		if (d) preorder[slug] = d;
	}
	const shipAfter = Object.values(preorder).sort().pop() ?? null;
	// a business-day estimate counts from today, which is wrong for a book not yet released: the shipping options name
	// the release instead and carry no estimate
	// FORWARDER ROUTE: Ingram ships Standard Ground inside the US, so there is no expedited option (its price is a DDP
	// method this route never uses), and the Stripe page says what the credit is and how the buyer's parcel reaches them.
	if (fw) {
		for (const k of Object.keys(shipForm))
			if (k.startsWith('shipping_options[1]')) delete shipForm[k];
		// THE ADDRESS AT CHECKOUT (Kevin 2026-12-03 "Can't the order form for PH show You will need buyandship address to
		// continue?" + "Did you redo Ukraine?"): the shipping address IS the receiver's forwarder US address, so Stripe
		// allows the US only, and the box says which address (warehouse + code on line 2). The true destination travels
		// as metadata[ship_country]; the shipper desk validates the address at intake (wrong = parked, never placed).
		shipForm['shipping_address_collection[allowed_countries][0]'] = 'US';
		// never "Free standard shipping" on this route (deploy-1 2026-12-03 19:28Z): the option says how it ships
		shipForm['shipping_options[0][shipping_rate_data][display_name]'] = forwarderShipVia(fw);
		shipForm['custom_text[shipping_address][message]'] = forwarderAddressMessage(
			fw,
			dest?.name ?? destCode,
		);
		// a route may carry its own fee wording (PH / Buyandship: the RECEIVER is billed, Kevin 2026-12-03 +
		// feedback_say_who_pays_every_leg); absent = the Nova Poshta wording (UA, unchanged). The credit sentence leads only
		// on a route that has a credit (UA); PH says who pays each leg and nothing about a credit.
		shipForm['custom_text[submit][message]'] = [
			fwCredit > 0
				? `${fw.credit_name}: -$${(fwCredit / 100).toFixed(2)} (${fw.credit_note}).`
				: '',
			fw.fee_message ?? `You pay ${fw.name}'s fee when you collect your parcel.`,
			'Sold and shipped by Spirit Media Publishing.',
		]
			.filter(Boolean)
			.join(' ');
	}
	if (shipAfter)
		for (const k of Object.keys(shipForm)) {
			if (k.includes('[delivery_estimate]')) delete shipForm[k];
			else if (k.endsWith('[display_name]'))
				shipForm[k] = `${shipForm[k]} (ships at release · Releasing ${releaseDateText(shipAfter)})`;
		}

	const reqUrl = new URL(requestUrl);
	const origin =
		reqUrl.hostname === 'fathersheartbible.pages.dev'
			? 'https://fathersheartbible.com'
			: reqUrl.origin;
	const form: Record<string, string | number> = {
		mode: 'payment',
		// /order re-reads the session from Stripe and shows the buyer what they bought.
		// This used to be /print?order=success, which print.astro never read — so a buyer
		// landed back on the same order form with no acknowledgement (found 2026-09-03).
		success_url: `${origin}/order?s={CHECKOUT_SESSION_ID}`,
		// A language edition's quick order form (/bibles/<language>-bible/#order) sends its own
		// path so a cancelled checkout returns there. Only that exact shape is accepted — any
		// other value falls back to /print, so this can never become an open redirect.
		cancel_url: /^\/bibles\/[a-z0-9-]+-bible\/$/.test(payload.returnPath ?? '')
			? `${origin}${payload.returnPath}?order=canceled#order`
			: payload.returnPath === '/print/order/'
				? `${origin}/print/order/?order=canceled`
				: /^\/books\/[a-z0-9-]+\/(buy\/)?$/.test(String(payload.returnPath ?? '')) &&
						[
							...(booksCatalog.books as { slug: string }[]).map((b) => b.slug),
							// a book the registry sells for another site (owner_site smp) returns to its own book page
							...Object.values(BOOK_SKUS).map((b) => b.bookSlug),
						].some(
							// the book page, or its SMP checkout page /books/<slug>/buy/ (plan 3fb Phase 3)
							(slug) =>
								payload.returnPath === `/books/${slug}/` ||
								payload.returnPath === `/books/${slug}/buy/`,
						)
					? `${origin}${payload.returnPath}?order=canceled#order`
					: `${origin}/print/?order=canceled#bulk-order`,
		'automatic_tax[enabled]': 'true',
		// Country, shipping rate + delivery estimate, REQUIRED phone and the address-form hint all
		// come from src/data/ship-countries.json via checkoutShippingForm (unit 2js). US ships free
		// (baked into the unit price); a country with a rate adds it as the Stripe shipping option.
		...shipForm,
		// Kevin 2026-11-24 ~19:4xZ ("d b"): the seller line on every checkout. Expedited carts already carry it after their
		// disclaimer (shipCountries.ts); RIAB's own checkout replaces it with its book line + the same words.
		...('custom_text[submit][message]' in shipForm
			? {}
			: { 'custom_text[submit][message]': 'Sold and shipped by Spirit Media Publishing.' }),
		'metadata[kind]': 'dvc_print',
		// Physical copies, as the fulfilment email's subject and its "9+ copies" wording read it; the
		// Bible ladder count (which a discount-exempt book does not touch) travels as ladder_total.
		'metadata[total]': copies,
		'metadata[ladder_total]': total,
		'metadata[pct_off]': promo ? FIRST_ORDER_PCT : pct,
		'metadata[handling_cents]': handling.reduce((t, h) => t + h.fee * h.qty, 0),
		// the SMP books' ONE order shipping line (1A 2026-12-08); absent on every order without one (FHB, US: unchanged)
		...(smpShipping > 0 ? { 'metadata[shipping_cents]': smpShipping } : {}),
		// a forwarder order: the route, its credit and the TRUE destination (the Stripe address is the forwarder's US
		// warehouse); the shipper desk checks that address at intake and parks only a wrong one (desk.py NEED_*_ADDRESS)
		...(fw
			? {
					'metadata[ship_via]': fw.id,
					// only a route with a credit records one (UA); PH carries no credit key at all
					...(fwCredit > 0 ? { 'metadata[credit_cents]': fwCredit } : {}),
					'metadata[ship_country]': destCode,
				}
			: {}),
		'metadata[offer]': promo
			? 'first_order'
			: pct > 0
				? 'volume'
				: Object.keys(bookPct).length
					? 'book_bulk'
					: 'none',
		// which book lines took their own bulk tier, at what percent (absent when none did)
		...(Object.keys(bookPct).length
			? {
					'metadata[book_bulk]': Object.entries(bookPct)
						.map(([s, p]) => `${s}:${p}`)
						.join(',')
						.slice(0, 500),
				}
			: {}),
		...(shipAfter
			? {
					'metadata[preorder]': 'true',
					'metadata[ship_after]': shipAfter,
					'metadata[preorder_skus]': Object.keys(preorder).join(',').slice(0, 500),
				}
			: {}),
		// Split under Stripe's 500-char value cap (an 82-SKU cart was one 1,138-char value: 502).
		...packBreakdown(counts),
		// FHB-BOOKS (Kevin 2026-11-13): every BOOK sale carries title / ISBN / format / country / date / net
		// for author reporting. One value per book line (under Stripe's 500-char cap): see bookSaleMetadata.
		...bookSaleMetadata(
			counts,
			destCode,
			intl ? dest : null,
			unitPctFinal,
			undefined,
			Boolean(promo),
			bookPct,
			smp ?? undefined,
		),
	};
	// 3ee-1: Bible lines carry the same sale fields, packed into whatever keys Stripe's 50-key limit leaves.
	Object.assign(
		form,
		bibleSaleMetadata(
			counts,
			destCode,
			intl ? dest : null,
			unitPctFinal,
			// the three Option C store tags are added by the caller after this, so their keys are reserved here
			STRIPE_META_KEYS_MAX -
				STORE_TAG_KEYS.length -
				Object.keys(form).filter((k) => k.startsWith('metadata[')).length,
		),
	);

	let li = 0;
	// the books' subtotal as the lines charge it (before an order-level promotion code), for the base-shipping rule
	let bookSubtotal = 0;
	for (const [slug, qty] of Object.entries(counts)) {
		if (qty <= 0) continue;
		const e = EDITIONS[slug];
		const unit = bookPct[slug]
			? unitAfter(e.retail, bookPct[slug])
			: (smp?.units[slug] ??
				chargedUnit(slug, e.retail, unitPctFinal, Boolean(promo), intl ? dest : null));
		bookSubtotal += unit * qty;
		form[`line_items[${li}][quantity]`] = qty;
		form[`line_items[${li}][price_data][currency]`] = 'usd';
		form[`line_items[${li}][price_data][unit_amount]`] = unit;
		form[`line_items[${li}][price_data][tax_behavior]`] = 'exclusive';
		form[`line_items[${li}][price_data][product_data][name]`] =
			e.name ?? `Father’s Heart Bible™ — ${e.title}`;
		form[`line_items[${li}][price_data][product_data][description]`] =
			(e.desc && preorder[slug]
				? `${e.desc} · Pre-order: ships at release. Releasing ${releaseDateText(preorder[slug])}`
				: e.desc && bookPct[slug]
					? `${e.desc} · ${bookPct[slug]}% bulk discount`
					: e.desc) ??
			(perUnitPromo && promo && unit < e.retail
				? `Divine Voice Color · Complete Bible · ${FIRST_ORDER_PCT}% off your first order · free shipping`
				: pct > 0 && unit < e.retail
					? `Divine Voice Color · Complete Bible · ${pct}% volume discount · free shipping`
					: 'Divine Voice Color · Complete Bible · free shipping');
		// an SMP book abroad pays its shipping on the order's shipping line: never "free shipping" on its own line
		if (smp?.units[slug] != null) {
			const k = `line_items[${li}][price_data][product_data][description]`;
			form[k] = String(form[k]).replace(/ · free shipping/gi, '');
		}
		// a forwarder order is not "free shipping" (deploy-1 2026-12-03 19:28Z): the line says how it ships instead
		if (fw) {
			const k = `line_items[${li}][price_data][product_data][description]`;
			form[k] = String(form[k]).replace(/ · free shipping/gi, ` · ${forwarderShipVia(fw)}`);
		}
		form[`line_items[${li}][price_data][product_data][images][0]`] = e.img;
		form[`line_items[${li}][price_data][product_data][tax_code]`] = printTaxCode(slug);
		li++;
	}
	// Handling lines come after the books and are never discounted (see the first-order note above).
	for (const h of handling) {
		form[`line_items[${li}][quantity]`] = h.qty;
		form[`line_items[${li}][price_data][currency]`] = 'usd';
		form[`line_items[${li}][price_data][unit_amount]`] = h.fee;
		form[`line_items[${li}][price_data][tax_behavior]`] = 'exclusive';
		form[`line_items[${li}][price_data][product_data][name]`] = handlingLabel(destCode);
		form[`line_items[${li}][price_data][product_data][description]`] =
			`Per ${h.binding} copy · ${dest?.name ?? destCode}`;
		form[`line_items[${li}][price_data][product_data][tax_code]`] = HANDLING_TAX_CODE;
		li++;
	}
	// The SMP books' ONE order shipping line (1A 2026-12-08). Never discounted: abroad the first-order 15% is taken off the
	// units (perUnitPromo), never by a coupon, so nothing reaches this line.
	if (smpShipping > 0) {
		const smpCopies = Object.keys(smp?.units ?? {}).reduce((t, k) => t + counts[k], 0);
		form[`line_items[${li}][quantity]`] = 1;
		form[`line_items[${li}][price_data][currency]`] = 'usd';
		form[`line_items[${li}][price_data][unit_amount]`] = smpShipping;
		form[`line_items[${li}][price_data][tax_behavior]`] = 'exclusive';
		form[`line_items[${li}][price_data][product_data][name]`] = SHIPPING_LINE_NAME;
		form[`line_items[${li}][price_data][product_data][description]`] =
			`${smpCopies} ${smpCopies === 1 ? 'book' : 'books'} · ${dest?.name ?? destCode}`;
		form[`line_items[${li}][price_data][product_data][tax_code]`] = SHIPPING_TAX_CODE;
		li++;
		// the Stripe shipping option no longer says "Free" when the order pays shipping on its own line
		const k0 = 'shipping_options[0][shipping_rate_data][display_name]';
		if (typeof form[k0] === 'string' && /^Free standard shipping/.test(form[k0] as string))
			form[k0] = (form[k0] as string).replace(/^Free standard shipping/, 'Standard shipping');
	}

	// BASE SHIPPING RULE (TBL only: deps.baseShipping; Kevin 2026-12-19 02:01Z "1 B we pay base shipping over $35"): the
	// standard option is free when the books' subtotal is at or over the threshold ($35.00+), else the ruled buyer rate (US
	// $3.99, L5560 222-10). A country the rule has no rate for (every country but the US) keeps its option exactly as before. Never on a forwarder
	// route or an order that already pays its own shipping line (SMP books abroad, 1A).
	const base =
		deps.baseShipping && !fw && smpShipping <= 0
			? baseShippingCents(deps.baseShipping, destCode, bookSubtotal)
			: null;
	if (base !== null) {
		const o = 'shipping_options[0][shipping_rate_data]';
		form[`${o}[fixed_amount][amount]`] = base;
		const k0 = `${o}[display_name]`;
		const after = String(form[k0] ?? '').replace(
			/^(Free shipping|Free standard shipping|Shipping)/,
			'',
		);
		form[k0] = `${base === 0 ? 'Free standard shipping' : 'Standard shipping'}${after}`;
		// recorded for the desk/reporting only while a metadata key is free (the store tags are added after this)
		if (
			Object.keys(form).filter((k) => k.startsWith('metadata[')).length <
			STRIPE_META_KEYS_MAX - STORE_TAG_KEYS.length
		)
			form['metadata[base_shipping_cents]'] = base;
		// a book line never says "free shipping" when the buyer pays base shipping
		if (base > 0)
			for (const k of Object.keys(form))
				if (k.endsWith('[product_data][description]'))
					form[k] = String(form[k]).replace(/ · free shipping/gi, '');
	}

	if (validEmail) form.customer_email = email;
	// Abandoned-checkout recovery (Kevin 2026-11-11 "1 C"): an expired session gets a recovery URL.
	// consent_collection[promotions] (which lets Stripe email it) is refused until the Stripe
	// dashboard's Checkout terms are accepted — tested 2026-11-11, so it is not set here.
	form['after_expiration[recovery][enabled]'] = 'true';
	// Pre-applied, so the buyer never types it; Stripe shows WELCOME15 on the summary and counts
	// its redemptions. Units above are at list price when it applies — the two never stack.
	if (promo && useCode) form['discounts[0][promotion_code]'] = promo;
	// the forwarder credit: ONE per order (never per book); promo is always null here (no first-order on this route)
	if (credit) form['discounts[0][coupon]'] = credit;

	return { form };
}

/**
 * The ship-to credit an order form may show, answered by the SERVER only (Kevin 2026-11-26 L3025: "ONLY Ukhraine checkout
 * forms should show this credit. NO other buyer should even know"): null for every country without a forwarder route, so
 * no static page or bundle carries the route's name or credit. `skus` = the form's SKUs; `eligible` = those in the route's
 * scope (the form shows the credit only while its cart holds one: exactly when checkoutForm applies it).
 */
export function shipToCredit(
	country: unknown,
	skus: readonly unknown[] = [],
	/** test seam: the country row to answer from (default: the live list) */
	row?: Parameters<typeof forwarderFor>[1] & { code?: string },
): {
	country: string;
	cents: number;
	label: string;
	notice: string;
	/** replaces the form's "Free standard shipping" line on this route (deploy-1 2026-12-03 19:28Z) */
	via: string;
	/** the credit's short name, for that line */
	name: string;
	eligible: string[];
} | null {
	const code = String(country ?? '').toUpperCase();
	if (!code || code === 'US') return null;
	const c = row ?? countryFor(code);
	const fw = c?.forwarder;
	if (!fw) return null;
	const eligible = skus
		.map((k) => String(k))
		.filter((k) => !isEbookSku(k) && EDITIONS[canonicalSku(k)] && forwarderFor(canonicalSku(k), c));
	// a route with no credit (PH, Kevin 2026-12-03) answers cents 0 and an EMPTY label/name: the order forms then show no
	// credit line and take nothing off (they hide the line at 0), while the notice and `via` still say how it ships
	const cr = forwarderCreditCents(fw);
	return {
		country: code,
		cents: cr,
		label: cr > 0 ? `${fw.credit_name}: -$${(cr / 100).toFixed(2)} (${fw.credit_note})` : '',
		// the order form shows this BEFORE checkout: the buyer needs the receiver's forwarder US address to continue
		notice: forwarderNotice(fw, (c as { name?: string }).name ?? code),
		via: forwarderShipVia(fw),
		name: cr > 0 ? (fw.credit_name ?? '') : '',
		eligible,
	};
}

/**
 * THE SHIPPING QUOTE an SMP book page shows BEFORE checkout (1A, Kevin 2026-12-08 "1A 30% min and buyer pays for
 * shipping. - except on FHB."): the ONE order shipping line checkoutForm charges the SMP books in `counts` to `country`,
 * for a repeat buyer and a first order (with the units each is charged at: per order, never above list). Answered by the
 * SERVER only, so no cost ever reaches a page. null = US, a country not served, or no SMP book abroad in the cart (the
 * page then shows its build-time per-copy fees exactly as before). Read-only: no Stripe call.
 */
export function shipQuote(
	country: unknown,
	counts: unknown,
): {
	country: string;
	repeat: { units: Record<string, number>; cents: number };
	first: { units: Record<string, number>; cents: number };
} | null {
	const code = String(country ?? '').toUpperCase();
	if (!code || code === 'US' || !counts || typeof counts !== 'object') return null;
	const dest = countryFor(code);
	if (!dest?.landed_cost_usd) return null;
	const c: Record<string, number> = {};
	for (const [k, v] of Object.entries(counts as Record<string, unknown>).slice(0, 400)) {
		const n = Math.floor(Number(v));
		if (EDITIONS[k] && Number.isFinite(n) && n > 0) c[k] = Math.min(n, 999);
	}
	if (!Object.keys(c).some((k) => paysOrderShipping(k, dest))) return null;
	const retail = (k: string) => EDITIONS[k].retail;
	const repeat = smpOrderPlan(c, retail, 0, false, dest);
	// an SMP book never takes the first-order 15% (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books."): a
	// first order is quoted exactly like a repeat one
	const first = repeat;
	if (!repeat || !first) return null;
	return {
		country: code,
		repeat: { units: repeat.units, cents: repeat.shippingCents },
		first: { units: first.units, cents: first.shippingCents },
	};
}

/** The live Stripe coupon for a forwarder route's credit, only if it is valid and still says the route's amount in USD. */
export async function forwarderCoupon(key: string, f: Forwarder): Promise<string | null> {
	// a route with no credit has no coupon to look up (PH): never a Stripe call for it
	if (!f.coupon || forwarderCreditCents(f) <= 0) return null;
	try {
		const r = await fetch(`https://api.stripe.com/v1/coupons/${encodeURIComponent(f.coupon)}`, {
			headers: { authorization: `Bearer ${key}` },
		});
		if (!r.ok) return null;
		const c = (await r.json()) as {
			id?: string;
			valid?: boolean;
			amount_off?: number;
			currency?: string;
		};
		return c.valid && c.amount_off === f.credit_cents && c.currency === 'usd'
			? (c.id ?? null)
			: null;
	} catch {
		return null;
	}
}

// ── EBOOKS (Kevin 2026-11-16 "We point to our own ebook sales") ────────────────────────────────────────────────────
// A book's eBook sells from the ONE store like every product: same Stripe account, same first-order 15% (WELCOME15; FHB
// eBooks only since Kevin 2026-12-08, an SMP book's eBook is list price),
// same Option C tags, no shipping and no country limit beyond Stripe's. Its rows live in book-skus.json under `ebooks`
// (never `skus`: every print path, the merchant feed and the book pages read `skus`, so an eBook can never be sized,
// shipped or fed as print). A row exists only for a title with a CURRENT EPUB on R2 (where it is: the server-only
// src/data/ebook-files.json, read by functions/ebook-download.ts alone). `select_until` = the end of an active KDP
// Select term: until that date the eBook is NOT on sale here (exclusivity) and its page keeps the Amazon button.
// Generated by bin/fhb-ebook-config.py --smp (item 3 files + item 4 Select terms + the live Kindle price).
export interface EbookRow {
	title: string;
	isbn: string;
	listCents: number;
	bookSlug: string;
	img: string | null;
	/** YYYY-MM-DD the KDP Select term ends; null = not enrolled */
	selectUntil: string | null;
	/** book-skus.json ebooks `owner_site`: 'smp' = an SMP book's eBook (no first-order 15%, Kevin 2026-12-08); else FHB */
	ownerSite: string | null;
}
export const EBOOK_SKUS: Record<string, EbookRow> = Object.fromEntries(
	Object.entries(
		((bookSkus as { ebooks?: Record<string, Record<string, unknown>> }).ebooks ?? {}) as Record<
			string,
			Record<string, unknown>
		>,
	).map(([sku, f]) => [
		sku,
		{
			title: f.checkout_name as string,
			isbn: (f.isbn as string) ?? '',
			listCents: f.list_cents as number,
			bookSlug: f.book as string,
			img: (f.checkout_img as string) ?? null,
			selectUntil: (f.select_until as string) ?? null,
			ownerSite: (f.owner_site as string) ?? null,
		},
	]),
);
export const isEbookSku = (sku: string): boolean => Boolean(EBOOK_SKUS[sku]);
/** On sale from our store today: a row (= a current EPUB) and no active KDP Select term. */
export function ebookOnSale(sku: string, now = new Date()): boolean {
	const e = EBOOK_SKUS[sku];
	if (!e || !Number.isInteger(e.listCents) || e.listCents <= 0) return false;
	return !e.selectUntil || now.toISOString().slice(0, 10) >= e.selectUntil;
}
/** The eBook SKU a book page sells today, or null. */
export function ebookForBook(bookSlug: string, now = new Date()): string | null {
	for (const [sku, e] of Object.entries(EBOOK_SKUS))
		if (e.bookSlug === bookSlug && ebookOnSale(sku, now)) return sku;
	return null;
}
// eBook lines use EBOOK_TAX_CODE (top of the Stripe tax codes block; the Bible eBook in bibleEbook.ts uses the same).

/** One eBook order -> the Stripe Checkout Session form, or the refusal. Exactly one eBook per checkout (a download is
 *  one copy); a cart mixing an eBook with print is refused (`ebook_separate`): print needs shipping, an eBook never. */
export async function ebookCheckoutForm(
	payload: OrderPayload,
	requestUrl: string,
	deps: EngineDeps,
	now = new Date(),
): Promise<EngineResult> {
	const reply = (body: unknown, status = 200): EngineResult => ({ status, body });
	const lines = Object.entries(payload.counts ?? {}).filter(([, n]) => Number(n) > 0);
	if (lines.some(([sku]) => !isEbookSku(sku))) {
		return lines.some(([sku]) => isEbookSku(sku))
			? reply(
					{
						error: 'ebook_separate',
						message: 'Please check out the eBook on its own; print copies ship separately.',
					},
					400,
				)
			: reply({ error: 'invalid_selection' }, 400);
	}
	if (lines.length !== 1 || Number(lines[0][1]) !== 1)
		return reply({ error: 'invalid_selection' }, 400);
	const sku = lines[0][0];
	const e = EBOOK_SKUS[sku];
	if (!ebookOnSale(sku, now)) return reply({ error: 'not_on_sale' }, 400);
	if (!deps.enabled) return reply({ disabled: true, message: 'Checkout is not enabled yet.' });

	const email = String(payload.email ?? '').trim();
	const validEmail = email.length <= 254 && EMAIL_RE.test(email);
	// the first-order 15% applies to an FHB eBook only (no shipping, so no margin floor to size against); an SMP book's
	// eBook is always list price and never looks the offer up (Kevin 2026-12-08 "15% off is FHB only. No 15% off SMP books.")
	// 315 (Kevin L5692, rule L4316/L5477): no first-order 15% on ANY engine book eBook (EBOOK_SKUS holds books only;
	// Bible eBooks sell through bibleEbook.ts). Always list price, and the offer is never looked up.
	const promo: string | null = null;
	const unit = promo ? unitAfter(e.listCents, FIRST_ORDER_PCT) : e.listCents;
	const reqUrl = new URL(requestUrl);
	const origin =
		reqUrl.hostname === 'fathersheartbible.pages.dev'
			? 'https://fathersheartbible.com'
			: reqUrl.hostname === 'spirit-media-publishing.pages.dev'
				? 'https://spiritmediapublishing.com'
				: reqUrl.origin;
	const page = `/books/${e.bookSlug}/`;
	// the eBook's own book page (or its /buy/ alias) is the only accepted return path: never an open redirect
	const back =
		payload.returnPath === page || payload.returnPath === `${page}buy/`
			? `${origin}${payload.returnPath}?order=canceled#order`
			: `${origin}/bookstore/?order=canceled`;
	const form: Record<string, string | number> = {
		mode: 'payment',
		'custom_text[submit][message]': 'Sold by Spirit Media Publishing.', // Kevin 2026-11-24 seller line (eBook: nothing ships)
		// lands on /ebook-download, which re-reads the session from Stripe and hands over the signed download link
		success_url: `${origin}/ebook-download?s={CHECKOUT_SESSION_ID}`,
		cancel_url: back,
		'automatic_tax[enabled]': 'true',
		billing_address_collection: 'required', // digital goods: the billing address drives tax
		customer_creation: 'always',
		'metadata[kind]': 'ebook_direct',
		'metadata[ebook_sku]': sku,
		'metadata[pct_off]': promo ? FIRST_ORDER_PCT : 0,
		'metadata[offer]': promo ? 'first_order' : 'none',
		// author reporting, the same fields as a print book line; the country is the billing address on the session
		'metadata[book_1]': [
			`title=${e.title}`,
			`isbn=${e.isbn || 'none'}`,
			'format=eBook',
			'qty=1',
			`unit_cents=${unit}`,
			'fee_cents=0',
			'country=billing_address',
			`date=${now.toISOString().slice(0, 10)}`,
			`net_usd=${(unit / 100 - (unit / 100) * US_CARD_PCT - US_CARD_FIXED_USD).toFixed(2)}`,
		]
			.join('|')
			.slice(0, META_VALUE_MAX),
		'metadata[book_lines]': '1',
		'line_items[0][quantity]': 1,
		'line_items[0][price_data][currency]': 'usd',
		'line_items[0][price_data][unit_amount]': e.listCents,
		'line_items[0][price_data][tax_behavior]': 'exclusive',
		'line_items[0][price_data][product_data][name]': `${e.title} — eBook`,
		'line_items[0][price_data][product_data][description]':
			'eBook · instant download · DRM-free EPUB',
		'line_items[0][price_data][product_data][tax_code]': EBOOK_TAX_CODE,
		'after_expiration[recovery][enabled]': 'true',
	};
	if (e.img) form['line_items[0][price_data][product_data][images][0]'] = e.img;
	if (validEmail) form.customer_email = email;
	// pre-applied, so Stripe shows WELCOME15 on the summary and counts its redemptions (the line stays at list price)
	if (promo) form['discounts[0][promotion_code]'] = promo;
	return { form };
}

/** Metadata keys a mixed cart may use before the eBook's 3 are added: Stripe allows 50, and the window/family tags and
 *  utm keys (functions/store-checkout.ts) are added after the engine. */
const MIXED_META_MAX = 40;

/**
 * ONE CHECKOUT FOR PRINT + EBOOK (SMP Master Plan s8d #3, Kevin L5162): one payment, print shipped by the shipper desk and
 * the eBook delivered by its own signed link. The print part is EXACTLY checkoutForm's order (same prices, shipping,
 * margin guard, breakdown); the eBook is one more line at its list price. Nothing else changes:
 *  - `metadata[kind]` stays `dvc_print` and `breakdown` holds the print SKUs only, so desk.py places only the print lines;
 *  - `metadata[ebook_sku]` + `metadata[ebook_cents]` say which eBook was sold and for how much (desk.py subtracts it from
 *    the print budget; /ebook-download, sessionGrantsEbook and the webhook deliver it);
 *  - the eBook's author line is one more `book_N` (format=eBook), as a lone eBook sale records it.
 * Refused, with `ebook_separate` (the buyer checks the eBook out alone, as before): more than one eBook or more than one
 * copy, an eBook not on sale, or an order-wide discount on the print form (a promotion code or coupon would also cut the
 * eBook line, and an SMP eBook is never discounted). A cart with only print or only an eBook is not a mixed cart.
 */
export async function mixedCheckoutForm(
	payload: OrderPayload,
	requestUrl: string,
	deps: EngineDeps,
	now = new Date(),
): Promise<EngineResult> {
	const reply = (body: unknown, status = 200): EngineResult => ({ status, body });
	const separate = () =>
		reply(
			{
				error: 'ebook_separate',
				message: 'Please check out the eBook on its own; print copies ship separately.',
			},
			400,
		);
	const lines = Object.entries(payload.counts ?? {}).filter(([, n]) => Number(n) > 0);
	const ebooks = lines.filter(([sku]) => isEbookSku(sku));
	const print = lines.filter(([sku]) => !isEbookSku(sku));
	if (!ebooks.length || !print.length) return reply({ error: 'invalid_selection' }, 400);
	if (ebooks.length !== 1 || Number(ebooks[0][1]) !== 1) return separate();
	const sku = ebooks[0][0];
	const e = EBOOK_SKUS[sku];
	if (!ebookOnSale(sku, now)) return reply({ error: 'not_on_sale' }, 400);

	const r = await checkoutForm(
		{ ...payload, counts: Object.fromEntries(print.map(([k, n]) => [k, Number(n)])) },
		requestUrl,
		deps,
	);
	if (!('form' in r)) return r;
	const form = r.form;
	if ('discounts[0][promotion_code]' in form || 'discounts[0][coupon]' in form) return separate();
	if (Object.keys(form).filter((k) => k.startsWith('metadata[')).length > MIXED_META_MAX)
		return separate();

	let li = 0;
	while (`line_items[${li}][quantity]` in form) li += 1;
	form[`line_items[${li}][quantity]`] = 1;
	form[`line_items[${li}][price_data][currency]`] = 'usd';
	form[`line_items[${li}][price_data][unit_amount]`] = e.listCents;
	form[`line_items[${li}][price_data][tax_behavior]`] = 'exclusive';
	form[`line_items[${li}][price_data][product_data][name]`] = `${e.title} — eBook`;
	form[`line_items[${li}][price_data][product_data][description]`] =
		'eBook · instant download · DRM-free EPUB (delivered by email; print copies ship separately)';
	form[`line_items[${li}][price_data][product_data][tax_code]`] = EBOOK_TAX_CODE;
	if (e.img) form[`line_items[${li}][price_data][product_data][images][0]`] = e.img;

	const k = Number(form['metadata[book_lines]'] ?? 0) + 1;
	form[`metadata[book_${k}]`] = [
		`title=${e.title}`,
		`isbn=${e.isbn || 'none'}`,
		'format=eBook',
		'qty=1',
		`unit_cents=${e.listCents}`,
		'fee_cents=0',
		'country=billing_address',
		`date=${now.toISOString().slice(0, 10)}`,
		`net_usd=${(e.listCents / 100 - (e.listCents / 100) * US_CARD_PCT).toFixed(2)}`,
	]
		.join('|')
		.slice(0, META_VALUE_MAX);
	form['metadata[book_lines]'] = String(k);
	form['metadata[ebook_sku]'] = sku;
	form['metadata[ebook_cents]'] = e.listCents;
	return { form };
}
