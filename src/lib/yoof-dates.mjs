// BUILD-TIME ONLY (git): the dateModified half of the pm2027 Jan 1 brief item 3. Kept out of yoof.mjs because Cloudflare
// Functions (functions/api/yoof-claim*.js) import yoof.mjs and have no child_process.
import { execFileSync } from 'node:child_process';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD of the newest git commit touching any of files, or '' (no git: no guess). */
export function gitDate(files) {
	try {
		const out = execFileSync('git', ['log', '-1', '--format=%cI', '--', ...files], { encoding: 'utf8' }).trim();
		return ISO.test(out.slice(0, 10)) ? out.slice(0, 10) : '';
	} catch {
		return '';
	}
}

/** dateModified: the later of go-live and the files' last commit (never before go-live). */
export function modifiedDate(files, published) {
	const g = gitDate(files);
	return g && g > published ? g : published;
}
