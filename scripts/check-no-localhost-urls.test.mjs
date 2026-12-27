// BUILD-CHECK: tool-inventory.py "localhost canonical" 2026-12-21; grep scripts/*.test.mjs for localhost.
// NEAREST: scripts/site-url-guard.test.mjs (tests the config-load refusal, not built output).
// NOT-REUSED-BECAUSE: this is the test of check-no-localhost-urls.mjs (a dist reader); site-url-guard never builds or
//   reads dist. A test, not a runner: it writes only to an os.tmpdir() scratch dir it removes.
// APPROVED-BY: deploy PM P0 2026-12-21 "fail any build that emits a localhost canonical".
//
// node --test scripts/check-no-localhost-urls.test.mjs — the post-build localhost-URL check (check-no-localhost-urls.mjs)
// REJECTS a localhost canonical / hreflang / og:url / sitemap loc and a missing dist (exit 1), and passes clean output.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findLocalhostUrls } from "./check-no-localhost-urls.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-no-localhost-urls.mjs");
const run = (dir) => spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
const site = (files) => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), "nolocal-"));
	for (const [f, s] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
		fs.writeFileSync(path.join(d, f), s);
	}
	return d;
};

test("each bad form is found", () => {
	for (const h of [
		'<link rel="canonical" href="http://localhost:4321/">',
		"<link href='http://127.0.0.1:8788/x/' rel='alternate' hreflang='es'>",
		'<meta property="og:url" content="http://localhost:4321/blog/">',
		'<link rel="canonical" href="//0.0.0.0/">',
		"<url><loc>http://localhost:4321/about/</loc></url>",
	])
		assert.equal(findLocalhostUrls(h).length, 1, h);
});

test("real URLs, other links and look-alike hosts pass", () => {
	for (const h of [
		'<link rel="canonical" href="https://spiritmediapublishing.com/">',
		'<link rel="stylesheet" href="http://localhost:4321/x.css">',
		'<meta property="og:url" content="https://localhost.example.com/">',
		'<a href="http://localhost:4321/">dev</a>',
	])
		assert.equal(findLocalhostUrls(h).length, 0, h);
});

test("CLI: clean dist exits 0; one bad file exits 1 naming it; missing dist exits 1", () => {
	const good = '<html><head><link rel="canonical" href="https://example.org/"></head></html>';
	const d = site({ "index.html": good, "a/index.html": good });
	try {
		assert.equal(run(d).status, 0);
		fs.writeFileSync(path.join(d, "a/bad.html"), '<meta property="og:url" content="http://localhost:4321/a/">');
		const r = run(d);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /a\/bad\.html/);
	} finally {
		fs.rmSync(d, { recursive: true, force: true });
	}
	assert.equal(run(path.join(os.tmpdir(), "no-such-dist-xyz")).status, 1);
});
