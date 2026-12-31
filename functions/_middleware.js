// Production pages.dev alias (spirit-media-publishing.pages.dev) -> 301 to spiritmediapublishing.com,
// same path + query. Preview aliases and the real domain pass straight through. Mirrors FHB's
// functions/_middleware.js redirect step (unit 2mp).
import { pagesDevRedirectTarget } from './_lib/pagesdev-redirect.js';
import { yoofApiClosed } from './_lib/yoof-closed.js';

export async function onRequest(context) {
	const { request, next } = context;
	const pd = pagesDevRedirectTarget(request.url, request.headers);
	if (pd)
		return new Response(null, {
			status: 301,
			headers: { Location: pd, 'Cache-Control': 'public, max-age=3600' },
		});
	if (yoofApiClosed(request.url)) return new Response('Not found', { status: 404 });
	return next();
}
