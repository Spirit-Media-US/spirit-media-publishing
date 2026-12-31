// Preview Comment button gate (pmbuilder 2026-12-31): preview hosts + preview bindings only; production never.
// BUILD-CHECK: tests for the new functions/_lib/preview-notes.js; nearest scripts/pagesdev-redirect.test.mjs.
// NEAREST: scripts/pagesdev-redirect.test.mjs (tests the production-alias redirect, same host family).
// NOT-REUSED-BECAUSE: that file tests a different module; this one tests the notes gate + the dist check.
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isPreviewHost, normPath, notesEnabled } from '../functions/_lib/preview-notes.js';
import { PREVIEW_NOTES_UI } from '../functions/_lib/preview-notes-ui.js';

const ENV = { PREVIEW_NOTES_DB: {}, PREVIEW_NOTES_KEY: 'k' };
test('preview aliases are preview hosts', () => {
	for (const h of ['dev', 'yoof-release', 'a1b2c3d4', 'x.y'])
		assert.equal(isPreviewHost(`${h}.spirit-media-publishing.pages.dev`), true, h);
});
test('production alias, real domain and look-alikes are not', () => {
	for (const h of [
		'spirit-media-publishing.pages.dev',
		'spiritmediapublishing.com',
		'www.spiritmediapublishing.com',
		'spirit-media-publishing.pages.dev.evil.com',
		'evilspirit-media-publishing.pages.dev',
		'.spirit-media-publishing.pages.dev',
		'',
	])
		assert.equal(isPreviewHost(h), false, h);
});
test('needs BOTH preview bindings (a production deployment has neither)', () => {
	const h = 'abc123.spirit-media-publishing.pages.dev';
	assert.equal(notesEnabled(ENV, h), true);
	assert.equal(notesEnabled({}, h), false);
	assert.equal(notesEnabled({ PREVIEW_NOTES_DB: {} }, h), false);
	assert.equal(notesEnabled({ PREVIEW_NOTES_KEY: 'k' }, h), false);
	assert.equal(notesEnabled(ENV, 'spiritmediapublishing.com'), false);
});
test('notes are keyed by page path, not address', () => {
	assert.equal(normPath('/2027-the-year-of-our-father/gloria?c=1#x'), '/2027-the-year-of-our-father/gloria/');
	assert.equal(normPath('2027-the-year-of-our-father/'), '/2027-the-year-of-our-father/');
	assert.equal(normPath('/a/file.html'), '/a/file.html');
});
test('button script parses and carries no key', () => {
	assert.doesNotThrow(() => new Function(PREVIEW_NOTES_UI));
	assert.doesNotMatch(PREVIEW_NOTES_UI, /PREVIEW_NOTES_KEY|x-preview-notes-key['"]?\s*:\s*['"][A-Za-z0-9_-]{10,}/);
});
test('production build output never contains the button', { skip: !existsSync('dist') }, () => {
	let hits = '';
	try {
		hits = execSync("grep -rlE 'preview-notes|smp-pn' dist --include=*.html --include=*.js", { encoding: 'utf8' });
	} catch (e) {
		hits = e.stdout || ''; // grep exit 1 = no match
	}
	assert.equal(hits.trim(), '', 'dist contains the preview button: ' + hits);
});
