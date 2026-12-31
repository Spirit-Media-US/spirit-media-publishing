// The 2027 form routes (/api/yoof-*) answer 404 on the real domain until the first page is approved, like the pages.
import { APPROVED } from '../../src/data/yoof-approved.mjs';

const PROD_HOSTS = new Set(['spiritmediapublishing.com', 'www.spiritmediapublishing.com']);
export function yoofApiClosed(url, approved = APPROVED) {
	const u = new URL(url);
	return approved.length === 0 && PROD_HOSTS.has(u.hostname) && u.pathname.startsWith('/api/yoof-');
}
