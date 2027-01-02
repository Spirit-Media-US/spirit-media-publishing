// Where the full-page New Year greeting (components/NewYearPopup.astro) must NOT open: anywhere it would interrupt a
// purchase, a signature or a private step. Every other page shows it once per browser.
const NEVER = [
	/^\/checkout\//, // order pages
	/^\/books\/[^/]+\/buy\//, // a book's order page
	/^\/thank-you\//,
	/^\/partnership\//, // private step
	/^\/2027-the-year-of-our-father\/(receive|nominate|preview)\//, // private claim page, nomination form, share-card renders
];

/** A page opened with one of these in its address is a return from payment or signing (done, success or canceled). */
export const PAYMENT_PARAMS = ['order', 'ebook', 'pay', 'paid', 'signed', 'session', 'ut'];

/** The greeting comes down by itself after January 31, 2027: from this moment (Feb 1, 00:00 New York time) it never opens.
 *  Checked in the visitor's browser as the page loads, because these pages are built ahead of time. */
export const NEW_YEAR_ENDS = '2027-02-01T05:00:00Z';

export function hasNewYearPopup(pathname: string): boolean {
	const path = pathname.replace(/\/?$/, '/');
	return !NEVER.some((re) => re.test(path));
}
