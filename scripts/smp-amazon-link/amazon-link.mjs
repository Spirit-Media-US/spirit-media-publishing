// smp-amazon-link/amazon-link.mjs — THE one Amazon link builder for every SMP site (core, pure JS).
// BUILD-CHECK: searched amazon affiliate associates link rewrite (bin/tool-inventory.py, 2026-11-29) -> 25 near
// NEAREST: bin/amazon-book.mjs, bin/amazon-search.mjs, bin/smp-amazon-audit.mjs (all SCRAPERS of amazon.com)
// NOT-REUSED-BECAUSE: those fetch data FROM Amazon with a browser; none builds or rewrites the links WE render,
//   and none can run inside an Astro build or a Cloudflare Worker (they need Playwright + network).
// APPROVED-BY: kevin-decisions 2026-11-29 L3395 "we are also linking to Amazon for our authors who are 100%
//   royalty so we should earn as possible" (Kevin ordered ONE central link builder, task T-20261129-AMZ-ASSOC-TAGGING)
//
// No node imports: this file runs in node (Astro build, CLI) AND in a Cloudflare Worker (community SSR).
// Callers: astro.mjs (build-time dist rewrite), middleware.mjs (SSR rewrite), smp-amazon-link (CLI gate).
// Sites import a VENDORED copy (scripts/smp-amazon-link/) so Cloudflare's own git builds work; the master is
// /home/deploy/bin/smp-amazon-link/ and `smp-amazon-link install <site>` refreshes a copy. Never edit a copy.

export const DISCLOSURE_TEXT = "As an Amazon Associate we earn from qualifying purchases";
export const DISCLOSURE_MARK = "data-smp-amazon-disclosure";
export const DISCLOSURE_HTML =
	`<p ${DISCLOSURE_MARK} style="margin:1.5rem auto;padding:0 1rem;max-width:72rem;font-size:.8125rem;` +
	`line-height:1.4;text-align:center;opacity:.75">${DISCLOSURE_TEXT}</p>`;

// Amazon retail storefronts (the Associates programmes). Anything else on amazon.* is a SERVICE and is never
// tagged: kdp., sellercentral., author., affiliate-program., advertising., aws., developer., music. ...
const STOREFRONT_TLDS = new Set([
	"com", "ca", "com.mx", "com.br", "co.uk", "de", "fr", "es", "it", "nl", "pl", "se", "com.be", "ie",
	"co.jp", "in", "com.au", "sg", "ae", "sa", "eg", "com.tr", "cn",
]);
const SHORT_HOSTS = new Set(["amzn.to", "a.co", "amzn.eu", "amzn.asia"]);
// Product / book / author / search pages only. Account, sign-in, review forms, Send-to-Kindle, help: untouched.
const PRODUCT_PATH = [
	/^\/(?:[^/]+\/)?dp\//i, // /dp/ASIN and /Title-Words/dp/ASIN
	/^\/gp\/product\//i,
	/^\/gp\/aw\/d\//i, // mobile product
	/^\/stores\//i, // /stores/author/<id>/allbooks, brand stores
	/^\/(?:[^/]+\/)?e\/[A-Z0-9]{6,}/i, // /Author-Name/e/B0XXXX (author page)
	/^\/s(?:\/|$)/i, // search
	/^\/b(?:\/|$)/i, // browse node
];

const URL_RE =
	/https?:\/\/(?:[a-z0-9-]+\.)*(?:amazon\.[a-z.]{2,7}|amzn\.to|a\.co|amzn\.eu|amzn\.asia)(?=[/?#"'\s<>&\\]|$)[^\s"'<>\\]*/gi;
const LDJSON_RE = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script\s*>/gi;

/** Valid-looking Associates tracking id (e.g. spiritmedia-20). Anything else is refused, never used. */
export function validTag(tag) {
	return typeof tag === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{1,60}-\d{2}$/.test(tag);
}

// The URL text as it sits in HTML can end in an entity fragment (&quot; ...) — split that off first.
function splitTail(raw) {
	const m = raw.match(/(&(?:quot|#34|#x22|#39|#x27|apos|lt|gt);.*)$/i);
	return m ? [raw.slice(0, m.index), m[1]] : [raw, ""];
}

/** True when the URL is an Amazon storefront product/book/author/search link (never a service). */
export function isAmazonProductUrl(url) {
	let u;
	try {
		u = new URL(String(url).replace(/&amp;/gi, "&"));
	} catch {
		return false;
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") return false;
	const host = u.hostname.toLowerCase().replace(/\.$/, "");
	if (SHORT_HOSTS.has(host)) return u.pathname.length > 1;
	const m = host.match(/^(?:(www|smile|m)\.)?amazon\.([a-z.]+)$/);
	if (!m || !STOREFRONT_TLDS.has(m[2])) return false;
	return PRODUCT_PATH.some((re) => re.test(u.pathname));
}

/** Does the URL already carry exactly this tag? */
export function hasTag(url, tag) {
	const q = String(url).replace(/&amp;/gi, "&").split("#")[0].split("?")[1] ?? "";
	return q.split("&").includes(`tag=${encodeURIComponent(tag)}`);
}

/** Set tag=<tag> on an Amazon product URL (replacing any other tag=, never duplicating). Others: unchanged. */
export function tagAmazonUrl(url, tag) {
	if (!validTag(tag) || !isAmazonProductUrl(url)) return url;
	const s = String(url);
	const amp = /&amp;/i.test(s) ? "&amp;" : "&";
	const m = s.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
	if (!m) return url;
	const [, base, q = "", hash = ""] = m;
	const params = q
		? q
				.slice(1)
				.split(/&amp;|&/i)
				.filter((p) => p && !/^tag=/i.test(p))
		: [];
	params.push(`tag=${encodeURIComponent(tag)}`);
	return `${base}?${params.join(amp)}${hash}`;
}

// Apply fn to every region of html that is NOT a JSON-LD block (structured data is never rewritten).
function outsideLdJson(html, fn) {
	let out = "";
	let last = 0;
	for (const m of html.matchAll(LDJSON_RE)) {
		out += fn(html.slice(last, m.index)) + m[0];
		last = m.index + m[0].length;
	}
	return out + fn(html.slice(last));
}

/** Every Amazon product URL in a page (outside JSON-LD), as written. */
export function findAmazonProductUrls(html) {
	const found = [];
	outsideLdJson(String(html), (chunk) => {
		for (const m of chunk.matchAll(URL_RE)) {
			const [u] = splitTail(m[0]);
			if (isAmazonProductUrl(u)) found.push(u);
		}
		return "";
	});
	return found;
}

/** Tag every Amazon product URL inside a run of text (an attribute value, a chunk of HTML). */
export function tagUrlsInText(text, tag) {
	let rewritten = 0;
	let tagged = 0;
	const out = String(text).replace(URL_RE, (whole) => {
		const [u, tail] = splitTail(whole);
		if (!isAmazonProductUrl(u)) return whole;
		tagged++;
		if (hasTag(u, tag) && !/[?&](?:amp;)?tag=[^&#]*.*[?&](?:amp;)?tag=/i.test(u)) return whole;
		rewritten++;
		return tagAmazonUrl(u, tag) + tail;
	});
	return { text: out, rewritten, tagged };
}

/** rel value of a tagged (paid) link: "sponsored" added once, every other word kept (Google's rule for paid links). */
export function relSponsored(rel) {
	const words = String(rel ?? "").split(/\s+/).filter(Boolean);
	return words.some((w) => w.toLowerCase() === "sponsored") ? String(rel) : [...words, "sponsored"].join(" ");
}

const A_RE = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const attrOf = (el, name) => {
	const m = el.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
	return m ? { whole: m[0], value: m[1] ?? m[2] ?? m[3] } : null;
};
const isTaggedLink = (el, tag) => {
	const href = attrOf(el, "href")?.value;
	return Boolean(href && isAmazonProductUrl(href) && hasTag(href, tag));
};

/** Mark every <a> that carries our tag rel="... sponsored". The link itself is not touched. */
export function markSponsored(html, tag) {
	return String(html).replace(A_RE, (el) => {
		if (!isTaggedLink(el, tag)) return el;
		const rel = attrOf(el, "rel");
		const next = relSponsored(rel?.value);
		if (!rel) return el.replace(/^<a\b/i, (a) => `${a} rel="${next}"`);
		return rel.value === next ? el : el.replace(rel.whole, () => ` rel="${next}"`);
	});
}

/**
 * Rewrite a whole HTML page: tag every Amazon product URL (hrefs, island props, inline data — not JSON-LD), mark each
 * tagged <a> rel=sponsored and,
 * when at least one link carries the tag, add the disclosure once (end of <main>, else end of <body>).
 * With no valid tag nothing changes. Returns { html, rewritten, tagged, disclosure }.
 */
export function rewriteHtml(html, tag) {
	const src = String(html);
	if (!validTag(tag)) return { html: src, rewritten: 0, tagged: 0, disclosure: false };
	let rewritten = 0;
	let tagged = 0;
	let out = outsideLdJson(src, (chunk) => {
		const r = tagUrlsInText(chunk, tag);
		rewritten += r.rewritten;
		tagged += r.tagged;
		return markSponsored(r.text, tag);
	});
	let disclosure = out.includes(DISCLOSURE_MARK);
	if (tagged > 0 && !disclosure) {
		const i = out.lastIndexOf("</main>");
		const j = i >= 0 ? i : out.lastIndexOf("</body>");
		if (j >= 0) {
			out = out.slice(0, j) + DISCLOSURE_HTML + out.slice(j);
			disclosure = true;
		}
	}
	return { html: out, rewritten, tagged, disclosure };
}

/**
 * Audit one page. tag absent: every product URL is "pending". tag present: any URL without exactly our tag is
 * a failure, and a page with tagged links must carry the disclosure. A disclosure with no valid tag is a failure
 * too (Kevin: no disclosure for untagged links).
 */
export function auditHtml(html, tag) {
	const urls = findAmazonProductUrls(html);
	const has = validTag(tag);
	const untagged = has ? urls.filter((u) => !hasTag(u, tag)) : urls;
	const disclosure = String(html).includes(DISCLOSURE_MARK);
	const problems = [];
	if (has && untagged.length) problems.push(`${untagged.length} untagged Amazon link(s)`);
	if (has && urls.length && !disclosure) problems.push("tagged links but no disclosure");
	let unmarked = 0;
	if (has)
		outsideLdJson(String(html), (chunk) => {
			for (const [el] of chunk.matchAll(A_RE))
				if (isTaggedLink(el, tag) && !/(?:^|\s)sponsored(?:\s|$)/i.test(attrOf(el, "rel")?.value ?? "")) unmarked++;
			return "";
		});
	if (unmarked) problems.push(`${unmarked} tagged link(s) without rel=sponsored`);
	if (!has && disclosure) problems.push("disclosure shown but no Associates tag");
	return { links: urls.length, untagged, disclosure, problems };
}
