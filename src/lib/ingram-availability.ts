// BUILD-CHECK: SMP PORT of community/src/lib/ingram-availability.ts (pmbuilder 2026-12-24, M10 LINE 8).
// NEAREST: community/src/lib/ingram-availability.ts (TBL, same rule, same file format).
// NOT-REUSED-BECAUSE: it is reused: ported, not rebuilt (brief: "Port what The Believer's Library already does ... Do not
//   build a second one"). One difference: SMP's tests run on plain Node (no import.meta.glob), so these lookups are pure and
//   take the out-of-stock table; the book page loads src/data/ingram-availability.json (gitignored, prebuild) and passes it.
// APPROVED-BY: Kevin L5607 (master plan 8d), pmsmp brief jobs/briefs/mp24-pmbuilder-m10-smp-halves-20261224.md item 2.
//
// INGRAM AVAILABILITY: which of our print ISBNs Ingram is not selling right now (scripts/gen-ingram-availability.mjs writes
// the table from the shipper desk's own "Title Available" rule). No file, or ok:false = an empty table = every print offer
// InStock (today's behaviour). Pure.
import { BOOK_SKUS, preorderShipAfter } from '../store-engine/lib/order-pricing.ts';

export type AvailDoc = { ok?: boolean; outOfStock?: Record<string, string> };
/** The usable out-of-stock table from the generated file (anything but ok:true = empty, fail safe). */
export const outOfStockTable = (doc: AvailDoc | null | undefined): Record<string, string> =>
	doc?.ok === true && doc.outOfStock ? doc.outOfStock : {};

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');

/** Ingram is not selling this ISBN (expired / cancelled / Processing). */
export function isbnOutOfStock(isbn: unknown, table: Record<string, string>): boolean {
	const d = digits(isbn);
	return d.length === 13 && Object.hasOwn(table, d);
}

/** An SMP print SKU (book-skus.json) that is not a pre-order and whose ISBN Ingram is not selling. */
export function skuOutOfStock(sku: string, table: Record<string, string>): boolean {
	return !preorderShipAfter(sku) && isbnOutOfStock(BOOK_SKUS[sku]?.isbn, table);
}

/** schema.org availability for a print Offer: PreOrder (ship_after ahead) > OutOfStock (Ingram) > InStock. */
export function printAvailability(
	pre: string | null | undefined,
	isbn: unknown,
	table: Record<string, string>,
): string {
	return pre
		? 'https://schema.org/PreOrder'
		: isbnOutOfStock(isbn, table)
			? 'https://schema.org/OutOfStock'
			: 'https://schema.org/InStock';
}
