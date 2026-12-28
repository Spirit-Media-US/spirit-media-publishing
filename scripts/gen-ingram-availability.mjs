#!/usr/bin/env node
// BUILD-CHECK: tool-inventory "ingram availability stock orderable" 2026-12-24 (pmbuilder): no build step reads Ingram
//   status into the store; read /home/deploy/bin/shipper-desk/desk.py publication_index (L1168-1196).
// NEAREST: desk.py publication_index / sellable_now (the shipper desk's "Title Available" rule, Python, server-side).
// NOT-REUSED-BECAUSE: desk.py is the desk's Python runtime (not importable from an Astro build); its rule is PORTED
//   here unchanged (same two files, same status test) so the store and the desk can never disagree. Not a bin/ tool.
// APPROVED-BY: Kevin L5607 (master plan 8d "Price and stock kept in step"), spec
//   jobs/briefs/mp24-m10-stock-availability-spec-20261224.md (pmshipping).
//
// SMP PORT (pmbuilder 2026-12-24, M10 LINE 8, pmsmp brief mp24-pmbuilder-m10-smp-halves: "Port what The Believer's
//   Library already does ... Do not build a second one"): byte-identical rule to community/scripts/gen-ingram-availability.mjs.
//
// gen-ingram-availability.mjs — which of OUR print ISBNs Ingram is not selling right now, for the book page JSON-LD,
// its Buy row and the Merchant feed (src/lib/ingram-availability.ts reads the output).
//
// RULE (= desk.py publication_index): an ISBN is orderable when ANY Ingram title for it has status "Title Available" in
// the hourly sweep state (projects/ingram-browser/ingram-status-state.json, keyed by Ingram title id, mapped to ISBN
// through fhb-titles.json), or the live-read file ingram-orderable.json says "Title Available" for it.
// OUT OF STOCK = an ISBN we track (some Ingram status known) that is not orderable, EXCEPT "Revision Incomplete"
// (Ingram keeps selling the old version, e.g. Untouchable PB 9781958304358). An ISBN we do not track = not ours here,
// left InStock. A pre-order (book-skus.json ship_after) is decided on the page and wins over this file.
// FAIL SAFE: if the sweep files cannot be read, write {ok:false} with NO out-of-stock ISBNs (= today's InStock) and print
// a WARNING. Never marks the store out of stock off an unreadable file. Exit 0 always (never breaks the build).
//
// Output: src/data/ingram-availability.json (generated at prebuild, gitignored). Run: node scripts/gen-ingram-availability.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = process.env.INGRAM_BROWSER_DIR || "/home/deploy/projects/ingram-browser";
const AVAILABLE = "Title Available";
const STILL_SELLS = new Set(["Revision Incomplete"]);
const digits = (s) => String(s ?? "").replace(/\D/g, "");

/** Pure: { outOfStock: {isbn: status}, available, tracked } from the three parsed files (orderable may be null). */
export function availabilityFrom(titlesDoc, state, orderable) {
	const titles = Array.isArray(titlesDoc?.titles) ? titlesDoc.titles : [];
	const avail = new Set();
	const known = new Map();
	for (const t of titles) {
		const st = state?.[t?.id];
		if (!st || typeof st !== "object" || Array.isArray(st)) continue; // _knownDay / _alertSig etc.
		const isbn = digits(t.isbn);
		if (!isbn) continue;
		if (!known.has(isbn)) known.set(isbn, new Set());
		known.get(isbn).add(String(st.status ?? ""));
		if (st.status === AVAILABLE) avail.add(isbn);
	}
	for (const [k, v] of Object.entries(orderable ?? {}))
		if (v && typeof v === "object" && v.status === AVAILABLE) avail.add(digits(k));
	const outOfStock = {};
	for (const [isbn, sts] of [...known].sort()) {
		if (avail.has(isbn) || [...sts].some((s) => STILL_SELLS.has(s))) continue;
		outOfStock[isbn] = [...sts].sort().join(" / ");
	}
	return { outOfStock, available: avail.size, tracked: known.size };
}

function readJson(f) {
	return JSON.parse(fs.readFileSync(f, "utf8"));
}

function main() {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const out = process.env.INGRAM_AVAILABILITY_OUT || path.join(root, "src", "data", "ingram-availability.json");
	let doc;
	try {
		const titles = readJson(path.join(DIR, "fhb-titles.json"));
		const state = readJson(path.join(DIR, "ingram-status-state.json"));
		let orderable = null;
		try {
			orderable = readJson(path.join(DIR, "ingram-orderable.json"));
		} catch {
			// no live-read file: the hourly sweep state alone decides (as desk.py)
		}
		const r = availabilityFrom(titles, state, orderable);
		if (!r.tracked) throw new Error("no Ingram title has a known status");
		doc = { ok: true, ...r };
		console.log(
			`ingram-availability: ${r.tracked} ISBNs tracked, ${r.available} Title Available, ${Object.keys(r.outOfStock).length} out of stock`,
		);
	} catch (e) {
		doc = { ok: false, error: String(e?.message ?? e).slice(0, 200), outOfStock: {}, available: 0, tracked: 0 };
		console.warn(
			`WARNING ingram-availability: Ingram status files unreadable (${doc.error}); every print offer stays InStock`,
		);
	}
	fs.writeFileSync(out, `${JSON.stringify(doc, null, "\t")}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
