import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesDevRedirectTarget as t } from '../functions/_lib/pagesdev-redirect.js';

const H = (o = {}) => new Headers(o);
test('production alias redirects, path + query preserved', () => {
	assert.equal(t('https://spirit-media-publishing.pages.dev/books/gods-dream/', H()), 'https://spiritmediapublishing.com/books/gods-dream/');
	assert.equal(t('https://spirit-media-publishing.pages.dev/', H()), 'https://spiritmediapublishing.com/');
	assert.equal(t('https://spirit-media-publishing.pages.dev/blog/?page=2&q=a%20b', H()), 'https://spiritmediapublishing.com/blog/?page=2&q=a%20b');
	assert.equal(t('https://Spirit-Media-Publishing.pages.dev/x', H()), 'https://spiritmediapublishing.com/x');
});
test('preview, branch and hash aliases are never redirected', () => {
	for (const h of ['dev', 'pmbuilder-visibility-fixes', 'read-design', 'a1b2c3d4', 'x.y']) {
		assert.equal(t(`https://${h}.spirit-media-publishing.pages.dev/blog/`, H()), null, h);
	}
});
test('the real domain and look-alike hosts are untouched', () => {
	assert.equal(t('https://spiritmediapublishing.com/blog/', H()), null);
	assert.equal(t('https://www.spiritmediapublishing.com/', H()), null);
	assert.equal(t('https://spirit-media-publishing.pages.dev.evil.com/', H()), null);
	assert.equal(t('https://notspirit-media-publishing.pages.dev/', H()), null);
	assert.equal(t('https://fathersheartbible.pages.dev/', H()), null);
});
test('router subrequests to the production alias are served (no redirect loop)', () => {
	assert.equal(t('https://spirit-media-publishing.pages.dev/bookstore/', H({ 'cf-worker': 'spiritmediapublishing.com' })), null);
	assert.equal(t('https://spirit-media-publishing.pages.dev/bookstore/', H({ 'x-apex-proxy': 's' })), null);
});
