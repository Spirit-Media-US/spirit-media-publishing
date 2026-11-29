// smp-amazon-link/astro.mjs — Astro integration: every Amazon product link a site renders carries our
// Associates tag, from every source (Sanity / Portable Text, markdown, components, data files).
// BUILD-CHECK: searched amazon affiliate associates link rewrite (bin/tool-inventory.py, 2026-11-29) -> 25 near
// NEAREST: bin/amazon-book.mjs / amazon-search.mjs / smp-amazon-audit.mjs (scrapers, not link builders)
// NOT-REUSED-BECAUSE: none of them runs inside an Astro build; this is the build hook of amazon-link.mjs.
// APPROVED-BY: kevin-decisions 2026-11-29 L3395 + L3397 "1 Everything we link to on Amazon!"
//
// HOW: astro:build:done rewrites every prerendered .html in dist (amazon-link.mjs rewriteHtml), then AUDITS the
// result and FAILS THE BUILD if, with the tag set, any Amazon product link is still untagged or a page with tagged
// links lacks the disclosure. For output:'server' sites it also adds middleware.mjs (SSR pages) and inlines the tag.
// TAG: env AMAZON_ASSOCIATES_TAG, else the same line in /home/deploy/.secrets (so cron/webhook builds on Bethel
// get it too). Absent = no change at all + a loud "PENDING" line (not green). Malformed = build fails.
// The value is never printed.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { auditHtml, rewriteHtml, validTag } from "./amazon-link.mjs";

const SECRETS = "/home/deploy/.secrets";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const MASTER = "/home/deploy/bin/smp-amazon-link";

export function readTag(env = process.env) {
	let v = (env.AMAZON_ASSOCIATES_TAG ?? "").trim();
	if (!v && env.SMP_AMAZON_NO_SECRETS !== "1" && existsSync(SECRETS)) {
		try {
			const m = readFileSync(SECRETS, "utf8").match(/^(?:export\s+)?AMAZON_ASSOCIATES_TAG=(.*)$/m);
			if (m) v = m[1].trim().replace(/^(["'])(.*)\1$/, "$2");
		} catch {
			/* unreadable secrets = absent */
		}
	}
	return v;
}

export function walkHtml(dir, out = []) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const st = statSync(p);
		if (st.isDirectory()) {
			if (name === "_worker.js" || name === "node_modules" || name === "studio") continue;
			walkHtml(p, out);
		} else if (name.endsWith(".html")) out.push(p);
	}
	return out;
}

/** Rewrite (when tag valid) then audit a dist dir. Returns a summary; never throws. */
export function processDist(dir, tag, { write = true } = {}) {
	const files = walkHtml(dir);
	const sum = { pages: 0, links: 0, rewritten: 0, untagged: 0, failures: [] };
	for (const f of files) {
		let html = readFileSync(f, "utf8");
		if (!/amazon\.|amzn\.|a\.co\/|data-smp-amazon-disclosure/i.test(html)) continue;
		if (validTag(tag) && write) {
			const r = rewriteHtml(html, tag);
			if (r.html !== html) {
				writeFileSync(f, r.html);
				html = r.html;
			}
			sum.rewritten += r.rewritten;
		}
		const a = auditHtml(html, tag);
		if (a.links) sum.pages++;
		sum.links += a.links;
		sum.untagged += a.untagged.length;
		if (a.problems.length) sum.failures.push(`${relative(dir, f)}: ${a.problems.join("; ")}`);
	}
	return sum;
}

function driftWarning(log) {
	// A vendored copy (site/scripts/smp-amazon-link) that no longer matches the master is reported, never silent.
	if (HERE.replace(/\/$/, "") === MASTER || !existsSync(MASTER)) return;
	for (const f of ["amazon-link.mjs", "astro.mjs", "middleware.mjs"]) {
		try {
			if (readFileSync(join(HERE, f), "utf8") !== readFileSync(join(MASTER, f), "utf8"))
				log(`⚠ smp-amazon-link: vendored ${f} differs from the master — run: ${MASTER}/smp-amazon-link install <site>`);
		} catch {
			/* missing file is reported by the CLI check */
		}
	}
}

export default function smpAmazonAssociates() {
	let tag = "";
	let server = false;
	return {
		name: "smp-amazon-associates",
		hooks: {
			"astro:config:setup": ({ config, updateConfig, addMiddleware, logger, command }) => {
				tag = readTag();
				if (tag && !validTag(tag)) {
					if (command === "build")
						throw new Error("AMAZON_ASSOCIATES_TAG is set but malformed (expected e.g. name-20) — refusing to build.");
					logger.warn("AMAZON_ASSOCIATES_TAG is malformed — links stay untagged in dev.");
					tag = "";
				}
				server = config.output === "server";
				updateConfig({ vite: { define: { __SMP_AMAZON_ASSOCIATES_TAG__: JSON.stringify(tag) } } });
				if (server && addMiddleware) addMiddleware({ entrypoint: join(HERE, "middleware.mjs"), order: "pre" });
				driftWarning((m) => logger.warn(m));
			},
			"astro:build:done": ({ dir, logger }) => {
				const d = fileURLToPath(dir);
				const s = processDist(d, tag);
				if (!validTag(tag)) {
					logger.warn(
						`AMAZON-ASSOCIATES PENDING (not green): tag absent — ${s.links} untagged Amazon link(s) on ${s.pages} page(s) pending; they tag on the first build after AMAZON_ASSOCIATES_TAG exists.`,
					);
				} else {
					logger.info(
						`AMAZON-ASSOCIATES: ${s.links} Amazon link(s) on ${s.pages} page(s) tagged (${s.rewritten} rewritten)${server ? "; SSR pages tagged by middleware" : ""}.`,
					);
				}
				if (s.failures.length) {
					for (const f of s.failures.slice(0, 20)) logger.error(f);
					throw new Error(`AMAZON-ASSOCIATES GATE FAILED: ${s.failures.length} page(s) — see above.`);
				}
			},
		},
	};
}
