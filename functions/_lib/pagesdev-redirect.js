// pages.dev production-alias redirect — copied from FHB functions/_lib/pagesdev-redirect.js (unit 2mp),
// same logic, SMP host + origin (pmbuilder visibility fix 1, 2026-12-21).
//
// WHY: spirit-media-publishing.pages.dev served 200 + "index, follow", a duplicate of
// spiritmediapublishing.com that search engines and AI answer engines can cite instead of the real domain.
//
// WHAT IT TOUCHES: ONLY the exact production alias host. Preview aliases have extra labels
// (dev.spirit-media-publishing.pages.dev, <branch>.spirit-media-publishing.pages.dev,
// <hash>.spirit-media-publishing.pages.dev) and are never redirected, so previews, the FHB preview
// store (STORE_PREVIEW = dev.spirit-media-publishing.pages.dev) and branch previews keep working.
//
// LOOP GUARD (kept from FHB): a Worker subrequest to this alias (cf-worker header) or one carrying
// x-apex-proxy is served, never redirected.
export const PROD_ALIAS = 'spirit-media-publishing.pages.dev';
export const CANONICAL_ORIGIN = 'https://spiritmediapublishing.com';

export function isRouterSubrequest(headers) {
	return headers.has('cf-worker') || headers.has('x-apex-proxy');
}

// Returns the redirect target string, or null to serve normally.
export function pagesDevRedirectTarget(requestUrl, headers) {
	const url = new URL(requestUrl);
	if (url.hostname.toLowerCase() !== PROD_ALIAS) return null; // preview/branch/hash aliases + .com: untouched
	if (isRouterSubrequest(headers)) return null;
	return CANONICAL_ORIGIN + url.pathname + url.search;
}
