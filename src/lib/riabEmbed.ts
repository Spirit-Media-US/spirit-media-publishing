// BUILD-CHECK: searched tool-inventory.py iframe embed postMessage frame height + grep src for postMessage/window.top (2026-11-20): none
// NEAREST: src/lib/riabOrder.ts (the RIAB pricing module; server-side, imports book-skus.json + engine pricing)
// NOT-REUSED-BECAUSE: this runs in the BROWSER inside the iframe; putting it in riabOrder.ts would ship the SKU registry
//   and engine pricing to every embed visitor. Two DOM-injected functions, no run loop, no pricing.
// APPROVED-BY: Kevin 2026-11-20 ~05:00Z "needs our SMP order form without the discount" (embed on raisedinabarn.org/buy,
//   brief claude-config/jobs/riab-buy-embed-no-discount-brief.md item 2, queue b2672b87)
//
// The RIAB order form inside an iframe on raisedinabarn.org/buy. Two jobs, kept DOM-injected so
// scripts/store-checkout.test.mjs proves them without a browser: (1) Stripe Checkout opens in the TOP window, never
// inside the frame; (2) the frame's height is posted to the parent as {riabHeight: n} so the host page sizes the iframe
// with no inner scrollbar.

type Win = {
	top: { location: { href: string } } | null;
	parent: unknown;
	ResizeObserver?: new (cb: () => void) => { observe: (el: unknown) => void };
};
/** the element wrapping the whole embed (its offsetHeight is the frame height; scrollHeight of <html> never shrinks) */
type Box = { offsetHeight: number };
type Msg = {
	textContent: string | null;
	ownerDocument: {
		createElement: (t: string) => Record<string, unknown> & { textContent: string | null };
	};
	append: (...n: unknown[]) => void;
};

/** Only a Stripe Checkout URL is ever sent to the top window. */
export const isStripeCheckoutUrl = (url: string): boolean => {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && u.hostname === 'checkout.stripe.com';
	} catch {
		return false;
	}
};

/** Navigate the TOP window to Stripe. If the browser refuses (no user activation left), show a link that opens there. */
export function goTop(win: Win, url: string, msg: Msg): 'top' | 'link' | 'refused' {
	if (!isStripeCheckoutUrl(url)) {
		msg.textContent = 'Checkout could not start. Please try again.';
		return 'refused';
	}
	try {
		if (!win.top) throw new Error('no top');
		win.top.location.href = url;
		return 'top';
	} catch {
		const a = msg.ownerDocument.createElement('a');
		a.href = url;
		a.target = '_top';
		a.rel = 'noopener';
		a.className = 'underline font-semibold';
		a.textContent = 'Open secure checkout';
		msg.textContent = '';
		msg.append(a);
		return 'link';
	}
}

/** Post {riabHeight} to the parent now and whenever the page's height changes. No-op when not framed. */
export function postHeight(win: Win, box: Box): number | null {
	if (!win.parent || win.parent === win) return null;
	const parent = win.parent as { postMessage: (m: unknown, origin: string) => void };
	let last = -1;
	const send = () => {
		const h = Math.ceil(box.offsetHeight);
		if (h === last) return;
		last = h;
		parent.postMessage({ riabHeight: h }, '*');
	};
	send();
	if (win.ResizeObserver) new win.ResizeObserver(send).observe(box);
	return last;
}

// RIAB RESELLER SHIPPING (Kevin 2026-12-04, pmseoaeo) — the ONE function the order form (browser) and
// functions/store-checkout.ts (via riabOrder.ts addRiabResellerShipping, which re-exports it) both charge with. It lives
// HERE, not in riabOrder.ts, so the browser bundle does not pull the SKU registry / engine pricing (see header).
// The shop pays actual shipping, industry practice. Pre-Christmas rule = Ingram's Commercial Ground cost + 10% handling,
// rounded UP to the next dollar. PUBLIC MODE IS UNCHANGED (free US).
// SOURCE: IngramSpark Print and Ship Calculator (myaccount.ingramspark.com/Tools/ShippingCalculator, acct 9324744,
// read-only, no cart, no order), read 2026-12-04 by /home/deploy/projects/pmpublish/checks/shipcalc.mjs, print
// location LS US, ship method "Commercial Ground". The calculator quotes ONE ISBN at a time, so a MIXED order is
// bounded by the heavier of the two formats at that count (max of HB 9798893073034 and PB 9798893073027), and by
// the HIGHER of Raleigh NC 27615 and Seattle WA 98101.
//   copies | HB 27615 NC | HB 98101 WA | PB 27615 NC | PB 98101 WA | highest +10% | at the point
//       10 |      $26.24 |      $26.24 |      $24.04 |      $24.04 |      $28.86  |  $29
//       24 |      $55.95 |      $55.95 |      $33.11 |      $33.11 |      $61.55  |  $62
//       48 |      $94.34 |      $94.34 |      $66.21 |      $66.21 |     $103.77  | $104
//      100 |     $174.58 |     $174.58 |     $152.58 |     $152.58 |     $192.04  | $193
//      250 |     $343.60 |     $343.60 |     $355.12 |     $355.12 |     $390.63  | $391  (PB is the heavier box here)
// Commercial Ground, USD, read 2026-12-04. Ingram's Ground price came back IDENTICAL for both ZIPs in every pair
// read (not zoned by US destination). Raw text: /home/deploy/projects/riab-reseller-shipping-quotes-20261204/
// CHARGE (Kevin 2026-12-04 fix: the first cut charged each band's TOP quote, so 11 copies paid the 24-copy $62 and 101
// paid $391): LINEAR INTERPOLATION between the measured points (each = highest quote + 10%), rounded UP to the next
// dollar. At or below 10 = the 10-copy point (form + server refuse under 10). Over 250 = the 250 point's per-copy rate
// x copies, rounded up. Integer arithmetic in tenths of a cent (quote cents x 11): "rounded up" never trips on float.

/** Measured points: copies -> highest Ingram Commercial Ground quote in cents (BEFORE the +10%). */
export const RIAB_RESELLER_SHIP_POINTS: readonly { copies: number; quoteCents: number }[] = [
	{ copies: 10, quoteCents: 2624 },
	{ copies: 24, quoteCents: 5595 },
	{ copies: 48, quoteCents: 9434 },
	{ copies: 100, quoteCents: 17458 },
	{ copies: 250, quoteCents: 35512 },
];

/** ceil(num / den) whole dollars, returned in cents; num / den is in tenths of a cent. */
const upToDollar = (num: number, den: number) => Math.ceil(num / (den * 1000)) * 100;

/** The reseller order's Ground shipping in cents for `copies` (HB + PB together). */
export function riabResellerShipping(copies: number): number {
	const P = RIAB_RESELLER_SHIP_POINTS;
	if (copies <= P[0].copies) return upToDollar(P[0].quoteCents * 11, 1);
	for (let i = 1; i < P.length; i++) {
		const a = P[i - 1];
		const b = P[i];
		if (copies <= b.copies) {
			const span = b.copies - a.copies;
			return upToDollar(
				a.quoteCents * 11 * span + (b.quoteCents - a.quoteCents) * 11 * (copies - a.copies),
				span,
			);
		}
	}
	const top = P[P.length - 1];
	return upToDollar(top.quoteCents * 11 * copies, top.copies);
}
