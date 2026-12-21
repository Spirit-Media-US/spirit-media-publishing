#!/usr/bin/env node
// BUILD-CHECK: tool-inventory.py "localhost canonical" 2026-12-21 (nothing that reads built HTML for this) + grep
//   scripts/ in SMP, FHB, community for "localhost".
// NEAREST: SMP scripts/site-url-guard.test.mjs (refuses the BUILD when PUBLIC_SITE_URL is unset, at config load);
//   FHB scripts/aeo-validate.mjs (walks dist/ for JSON-LD + slashless internal URLs).
// NOT-REUSED-BECAUSE: the guard proves one cause (unset env var) before dist exists; this proves the PROPERTY in the
//   output, whatever the cause (a fallback, a wrong env value, a new layout). aeo-validate exists only in FHB; the same
//   file has to run in SMP, FHB and community, so it is one small identical script per repo (like async-css.mjs).
// APPROVED-BY: deploy PM P0 2026-12-21 "fail any build that emits a localhost canonical".
//
// check-no-localhost-urls.mjs [distDir=dist] — post-build. Exit 1 if any built HTML has a canonical, an hreflang /
// alternate <link>, or og:url pointing at localhost / 127.0.0.1 / 0.0.0.0, or any sitemap <loc> does. Exit 1 too
// when distDir is missing (fail closed). Root cause it guards: SMP branch seo-lane5-blog-ssr (2026-10-22) was built
// without PUBLIC_SITE_URL, so astro.config `site: PUBLIC_SITE_URL || "http://localhost:4321"` shipped
// canonical/og:url http://localhost:4321/ on a public preview that Google ranked.
import fs from "node:fs";
import path from "node:path";

const BAD = /^(?:https?:)?\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?:[:/]|$)/i;
const attr = (tag, name) => {
	const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
	return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};

export function findLocalhostUrls(html) {
	const out = [];
	for (const tag of html.match(/<(?:link|meta)\b[^>]*>/gi) ?? []) {
		if (/^<link/i.test(tag)) {
			const rel = (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/);
			const href = attr(tag, "href") ?? "";
			if ((rel.includes("canonical") || rel.includes("alternate")) && BAD.test(href.trim())) out.push(tag);
		} else {
			const prop = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
			if (prop === "og:url" && BAD.test((attr(tag, "content") ?? "").trim())) out.push(tag);
		}
	}
	for (const m of html.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) if (BAD.test(m[1])) out.push(m[0]);
	return out;
}

function* walk(dir) {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) yield* walk(p);
		else if (/\.(html|xml)$/i.test(e.name)) yield p;
	}
}

export function check(dist) {
	if (!fs.existsSync(dist)) return { files: 0, bad: [{ file: dist, tag: "dist directory missing" }] };
	let files = 0;
	const bad = [];
	for (const f of walk(dist)) {
		files++;
		for (const tag of findLocalhostUrls(fs.readFileSync(f, "utf8"))) bad.push({ file: path.relative(dist, f), tag });
	}
	return { files, bad };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("check-no-localhost-urls.mjs")) {
	const dist = path.resolve(process.argv[2] ?? "dist");
	const { files, bad } = check(dist);
	if (bad.length) {
		console.error(`[no-localhost-urls] FAIL: ${bad.length} localhost URL(s) in ${dist}`);
		for (const b of bad.slice(0, 20)) console.error(`  ${b.file}: ${b.tag}`);
		console.error("  Set PUBLIC_SITE_URL to the real domain (a worktree has no .env) and rebuild.");
		process.exit(1);
	}
	console.log(`[no-localhost-urls] OK: ${files} html/xml file(s), no localhost canonical/hreflang/og:url/sitemap URL`);
}
