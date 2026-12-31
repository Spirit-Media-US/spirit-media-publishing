// smp-amazon-link/middleware.mjs — SSR half of the one Amazon link builder (added by astro.mjs for
// output:'server' sites, order "pre" = outermost, so edge-cached copies are tagged on the way out too).
// BUILD-CHECK: searched amazon affiliate associates link rewrite (bin/tool-inventory.py, 2026-11-29) -> 25 near
// NEAREST: bin/amazon-book.mjs / amazon-search.mjs / smp-amazon-audit.mjs (scrapers, not link builders)
// NOT-REUSED-BECAUSE: SSR pages never reach dist/, so only a response rewrite can tag them.
// APPROVED-BY: kevin-decisions 2026-11-29 L3395 + L3397 "1 Everything we link to on Amazon!"
//
// The tag is inlined at BUILD time (vite define from astro.mjs); empty = this middleware returns the response
// untouched. Streams through Cloudflare's HTMLRewriter (no buffering, no module-scope state); outside a Worker
// (astro dev) it falls back to the string rewrite.
import { DISCLOSURE_HTML, DISCLOSURE_MARK, relSponsored, rewriteHtml, tagUrlsInText, validTag } from "./amazon-link.mjs";

// biome-ignore lint/correctness/noUndeclaredVariables: replaced at build time by vite define
const TAG = typeof __SMP_AMAZON_ASSOCIATES_TAG__ === "string" ? __SMP_AMAZON_ASSOCIATES_TAG__ : "";

export function tagResponse(res, tag = TAG) {
	if (!validTag(tag) || !res || !res.body || res.status !== 200) return res;
	if (!/text\/html/i.test(res.headers.get("content-type") ?? "")) return res;
	if (typeof HTMLRewriter === "function") {
		const st = { tagged: 0, done: false };
		const fix = (attr) => ({
			element(el) {
				const v = el.getAttribute(attr);
				if (!v || !/amazon\.|amzn\.|a\.co\//i.test(v)) return;
				const r = tagUrlsInText(v, tag);
				const nv = r.text;
				st.tagged += r.tagged;
				if (nv !== v) el.setAttribute(attr, nv);
				if (attr === "href" && r.tagged) {
					const rel = el.getAttribute("rel");
					const next = relSponsored(rel);
					if (next !== rel) el.setAttribute("rel", next);
				}
			},
		});
		const close = {
			element(el) {
				el.onEndTag((end) => {
					if (st.tagged && !st.done) {
						end.before(DISCLOSURE_HTML, { html: true });
						st.done = true;
					}
				});
			},
		};
		return new HTMLRewriter()
			.on(`[${DISCLOSURE_MARK}]`, { element: () => void (st.done = true) })
			.on("a[href]", fix("href"))
			.on("astro-island[props]", fix("props"))
			.on("main", close)
			.on("body", close)
			.transform(res);
	}
	return res.text().then((html) => {
		const r = rewriteHtml(html, tag);
		const h = new Headers(res.headers);
		h.delete("content-length");
		return new Response(r.html, { status: res.status, statusText: res.statusText, headers: h });
	});
}

export const onRequest = async (_context, next) => {
	const res = await next();
	if (!TAG) return res;
	try {
		return await tagResponse(res);
	} catch {
		return res; // never let link tagging take down the page it decorates
	}
};
