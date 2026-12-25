// node scripts/sync-email-shell.mjs — copies THE email shell (Kevin L5677 2026-12-24: one design for every brand, only the
// logo changes) from its MASTER into the named targets. Edit the master, run this per repo worktree, commit each copy.
// MASTER: /home/deploy/claude-config/templates/email-shell/email-shell.json (Python reads it directly: bin/email_shell.py).
// Each repo's test refuses a copy that differs from the master (scripts/email-shell.test.mjs here).
import fs from 'node:fs';

export const MASTER = '/home/deploy/claude-config/templates/email-shell/email-shell.json';
export const DESTS = [
	'/srv/sites/spirit-media-publishing/src/lib/email-shell.json',
	'/srv/sites/community/src/lib/email-shell.json',
	'/srv/sites/FHB/functions/_lib/email-shell.json',
];

/** Paths whose copy differs from the master (missing counts as differing). */
export function drifted(master = MASTER, dests = DESTS) {
	const m = fs.readFileSync(master, 'utf8');
	return dests.filter((d) => !fs.existsSync(d) || fs.readFileSync(d, 'utf8') !== m);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
	const only = process.argv.slice(2);
	// deploy OPS 2026-12-25 00:33Z: no implicit writes into the shared checkouts; name each target (a worktree path)
	if (!only.length) {
		console.error(`usage: node scripts/sync-email-shell.mjs <target email-shell.json> [...]   (known copies: ${DESTS.join(', ')})`);
		process.exit(2);
	}
	const m = fs.readFileSync(MASTER, 'utf8');
	for (const d of only) {
		fs.mkdirSync(d.slice(0, d.lastIndexOf('/')), { recursive: true });
		fs.writeFileSync(d, m);
		console.log(`email shell -> ${d}`);
	}
}
