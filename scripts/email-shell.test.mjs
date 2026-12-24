// node --test scripts/email-shell.test.mjs — the ONE email standard (Kevin L5674 2026-12-24): order emails look exactly
// like the live e-sign emails, and carry exactly the words of their plain-text part.
import { register } from 'tsx/esm/api';
register();
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const { storeMailHtml } = await import('../src/lib/emailShell.ts');
const { orderMailHtml, SIGNATURE, SMC_FROM, TBL_ORDER_LINE } = await import('../functions/store-webhook.ts');
const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/email-shell-esign.json', import.meta.url), 'utf8'));
const words = (html) =>
	html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean);

test('same bytes as the live e-sign email', () => {
	assert.equal(golden.cases.length, 4);
	for (const c of golden.cases) assert.equal(storeMailHtml(c.text, c.signature ?? ''), c.html);
});

test('words = the plain text; a hand-broken sentence is joined, lists and addresses keep their lines', () => {
	const text = `Need to change or ask about this order? Just reply to this email and it comes\nstraight to us.\n\nIt's a DRM-free EPUB — open it in Apple Books, Google Play Books,\nKindle, or any reader.\n\nShipping to:\nSample Buyer\n1 Main St <b> & "Co"\n\n${SIGNATURE}\n`;
	const html = storeMailHtml(text, SIGNATURE);
	assert.deepEqual(words(html), text.split(/\s+/).filter(Boolean));
	assert.match(html, /it comes straight to us/);
	assert.match(html, /Google Play Books, Kindle/);
	assert.match(html, /Shipping to:<br>Sample Buyer<br>1 Main St &lt;b&gt;/);
	assert.doesNotMatch(html, /<b>/);
});

test("other brands are untouched until Kevin rules: TBL sales and the Spirit Media Charities receipt keep today's look", () => {
	assert.ok(orderMailHtml(`${TBL_ORDER_LINE}\n\nThank you`, { tblLockup: true }).includes('lockup-a70'));
	assert.ok(orderMailHtml(`${TBL_ORDER_LINE}\n\nThank you`, {}).startsWith('<pre'));
	assert.ok(orderMailHtml('Thank you for your gift.', { from: SMC_FROM }).startsWith('<pre'));
});
