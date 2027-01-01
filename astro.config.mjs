import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { loadEnv } from "vite";
// Amazon Associates tag on every Amazon link (Kevin 2026-11-29 L3395 + L3397). Vendored copy of the master in
// /home/deploy/bin/smp-amazon-link — refresh with `smp-amazon-link install .`, never edit it here.
import smpAmazonAssociates from "./scripts/smp-amazon-link/astro.mjs";
// 2027 The Year of Our Father: what is public follows src/data/yoof-approved.mjs (empty = nothing).
import { applyRelease, inSitemap } from "./src/lib/yoof-release.mjs";
// Preview switches of the author offer pages: out of the sitemap while true.
import { FORMATS_PREVIEW, NEW_BOOK_PREVIEW, TRANSLATE_PREVIEW } from "./src/data/translate-release.ts";

const { PUBLIC_SITE_URL, PUBLIC_PREVIEW_DRAFTS } = loadEnv(process.env.NODE_ENV ?? "development", process.cwd(), "");

// REFUSE A BUILD WITHOUT PUBLIC_SITE_URL (pmbuilder 2026-11-27): a worktree has no copy of the gitignored .env, and
// the localhost fallback below silently built every canonical, og:url and sitemap URL as http://localhost:4321.
// `astro dev` keeps the fallback; `astro build` stops here.
if (process.argv.includes("build") && !PUBLIC_SITE_URL) {
  throw new Error(
    "PUBLIC_SITE_URL is unset: this build would emit http://localhost:4321 canonicals. " +
      "Copy .env from /srv/sites/spirit-media-publishing (a worktree has none) or export PUBLIC_SITE_URL.",
  );
}

// ── Sitemap <lastmod> (2tp, 2026-11-11) ────────────────────────────────────────
// lastmod USED to be `new Date()` for every URL: each deploy told Google all 43 pages changed
// now, which teaches it to ignore the signal. Same honest-date approach as FHB: each URL gets
// max( the page's own JSON-LD "dateModified" in the built HTML,
//      the last git commit date of its static source src/pages/<path>(.astro|/index.astro) ).
// No date known (e.g. a dynamic route with no dateModified) = NO lastmod. Absent is honest;
// invented is not. @astrojs/sitemap runs serialize at astro:build:done, so dist/ is written.
const DIST = path.resolve("dist");
const builtHtml = (url) => {
  try {
    const p = new URL(url).pathname;
    const f = p.endsWith("/") ? path.join(DIST, p, "index.html") : path.join(DIST, `${p}.html`);
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const GIT_DATES = (() => {
  const m = new Map();
  try {
    const out = execFileSync("git", ["log", "--format=@%cI", "--name-only", "--", "src/pages"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    let date = "";
    for (const line of out.split("\n")) {
      if (line.startsWith("@")) date = line.slice(1, 11);
      else if (line && !m.has(line)) m.set(line, date);
    }
  } catch {
    /* no git: no git dates, never a guess */
  }
  return m;
})();
function lastmodFor(url) {
  const dates = [];
  const dm = builtHtml(url).match(/"dateModified":"(\d{4}-\d{2}-\d{2})/);
  if (dm) dates.push(dm[1]);
  try {
    const p = new URL(url).pathname.replace(/^\/|\/$/g, "");
    for (const f of p ? [`src/pages/${p}.astro`, `src/pages/${p}/index.astro`] : ["src/pages/index.astro"]) {
      if (GIT_DATES.has(f)) dates.push(GIT_DATES.get(f));
    }
  } catch {
    /* unparsable url: no lastmod */
  }
  return dates.length ? dates.sort().at(-1) : undefined;
}

// ── SMP worldwide retires itself (Kevin 2026-11-16: "SMP worldwide (showing those available for shipping until we get
// all \"SMP only\" showing)"). BookstoreBody.astro sets globalThis.__smpWorldwideRetired when every SMP-only card is
// orderable here; this build then ships /bookstore/smp-worldwide/ as a 301 to /bookstore/smp/ (its page dropped, so
// the redirect is what answers) and leaves it out of the sitemap. Until then: nothing.
const worldwideRetired = () => globalThis.__smpWorldwideRetired === true;
const smpWorldwideRetire = {
  name: "smp-worldwide-retire",
  hooks: {
    "astro:build:done": ({ dir }) => {
      if (!worldwideRetired()) return;
      const out = new URL(dir).pathname;
      fs.appendFileSync(
        path.join(out, "_redirects"),
        "\n# SMP worldwide == SMP only (build-time check, BookstoreBody.astro): retired\n/bookstore/smp-worldwide/ /bookstore/smp/ 301\n/bookstore/smp-worldwide /bookstore/smp/ 301\n",
      );
      fs.rmSync(path.join(out, "bookstore", "smp-worldwide"), { recursive: true, force: true });
      console.log("[bookstore] SMP worldwide equals SMP only: retired to a 301 -> /bookstore/smp/");
    },
  },
};

const yoofEnv = { PUBLIC_PREVIEW_DRAFTS };
const yoofRelease = {
  name: "yoof-release",
  hooks: {
    "astro:build:done": ({ dir }) => {
      console.log(`[yoof] 2027 pages: ${applyRelease(new URL(dir).pathname, { env: yoofEnv })}`);
    },
  },
};

// https://astro.build/config
export default defineConfig({
  site: PUBLIC_SITE_URL || "http://localhost:4321",
  output: "static",
  build: {
    // Phase 3 of 100 Club plan: small per-page sheets inlined automatically;
    // the full Tailwind bundle is emitted as external CSS and rewritten to
    // async (media="print" onload swap) by scripts/async-css.mjs postbuild.
    // Hand-rolled critical CSS in Layout.astro covers above-fold paint so the
    // async window doesn't cause FOUC. Validated pattern from
    // the-kohler-group (TW v4, same utility profile as SMP).
    inlineStylesheets: 'auto',
  },
  integrations: [smpAmazonAssociates(), 
    smpWorldwideRetire,
    yoofRelease,
    sitemap({
      // Assign crawl priority by page type
      customPages: [],
      // Keep noindex'd pages (/partnership, /thank-you) out of the sitemap: a sitemap lists only pages we want indexed.
      // /books/<slug>/buy/ = noindex,follow checkout pages (plan 3fb contract 3fe): never in a sitemap.
      filter: (page) => inSitemap(page, { env: yoofEnv }) && !(NEW_BOOK_PREVIEW && page.includes('/publish-your-new-book/')) && !(FORMATS_PREVIEW && page.includes('/additional-formats/')) && !(TRANSLATE_PREVIEW && page.includes('/translate-your-book/')) && !(worldwideRetired() && page.includes('/bookstore/smp-worldwide/')) && !page.includes('/partnership') && !page.includes('/thank-you') && !page.includes('/checkout/') && !/\/books\/[^/]+\/buy\/$/.test(page),
      serialize(item) {
        const lastmod = lastmodFor(item.url);
        if (lastmod) item = { ...item, lastmod };
        else delete item.lastmod;
        // Blog posts — highest priority, weekly refresh
        if (item.url.includes('/blog/') && item.url !== 'https://spiritmediapublishing.com/blog/') {
          return { ...item, changefreq: 'weekly', priority: 0.9 };
        }
        // Core service pages
        if (['/publish-your-new-book/', '/marketing/', '/bookstore/', '/express-books/'].some(p => item.url.endsWith(p))) {
          return { ...item, changefreq: 'monthly', priority: 0.85 };
        }
        // Blog index, about, contact
        if (['/blog/', '/about/', '/contact/'].some(p => item.url.endsWith(p))) {
          return { ...item, changefreq: 'weekly', priority: 0.8 };
        }
        // Ministry arms
        if (['/fathers-heart-bible/'].some(p => item.url.endsWith(p))) {
          return { ...item, changefreq: 'monthly', priority: 0.75 };
        }
        // Homepage
        if (item.url === 'https://spiritmediapublishing.com/') {
          return { ...item, changefreq: 'weekly', priority: 1.0 };
        }
        // Utility pages (privacy, terms, thank-you) — exclude from priority crawl
        if (['/privacy/', '/terms/', '/thank-you/'].some(p => item.url.endsWith(p))) {
          return { ...item, changefreq: 'yearly', priority: 0.2 };
        }
        // Default
        return { ...item, changefreq: 'monthly', priority: 0.6 };
      },
    }),
  ],
  vite: {
		server: { allowedHosts: true },
    plugins: [tailwindcss()],
  },
});
