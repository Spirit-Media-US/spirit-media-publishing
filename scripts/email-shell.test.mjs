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

// Kevin L5677 2026-12-25: ONE shell for every brand, only the logo changes; one master copied into each repo.
const { emailHead } = await import('../src/lib/emailShell.ts');
const { MASTER, drifted } = await import('./sync-email-shell.mjs');
const SHELL = JSON.parse(fs.readFileSync(new URL('../src/lib/email-shell.json', import.meta.url), 'utf8'));

test('this repo\'s shell is byte for byte the master (when the master is on this machine)', { skip: !fs.existsSync(MASTER) }, () => {
	assert.deepEqual(drifted(MASTER, [new URL('../src/lib/email-shell.json', import.meta.url).pathname]), []);
});

test('the drift check refuses a changed copy (failure path)', () => {
	const tmp = `${fs.mkdtempSync('/tmp/email-shell-')}/copy.json`;
	fs.writeFileSync(tmp, '{}');
	const src = fs.existsSync(MASTER) ? MASTER : new URL('../src/lib/email-shell.json', import.meta.url).pathname;
	assert.deepEqual(drifted(src, [tmp]), [tmp]);
});

test('every brand: same shell, only its own logo; an unknown brand throws', () => {
	const strip = (h, b) =>
		h
			.replace(b.logo_text ? SHELL.logo_text_block.replace('{logo_text}', b.logo_text) : '\u0000', '')
			.replaceAll(b.logo_url, '')
			.replaceAll(`width="${b.logo_width}"`, '')
			.replaceAll(`width:${b.logo_width}px`, '')
			.replace(`alt="${b.logo_alt.replace(/&/g, '&amp;')}"`, 'alt=""');
	const base = strip(storeMailHtml('Hi.', '', 'smp'), SHELL.brands.smp);
	for (const [name, b] of Object.entries(SHELL.brands)) {
		const h = storeMailHtml('Hi.', '', name);
		assert.ok(h.includes(b.logo_url), name);
		for (const [other, o] of Object.entries(SHELL.brands)) if (other !== name) assert.ok(!h.includes(o.logo_url), `${name} shows ${other}`);
		assert.equal(strip(h, b), base, `${name} differs beyond the logo`);
	}
	assert.throws(() => emailHead('nobrand'));
	assert.ok(!storeMailHtml('Hi.', '', 'fhb').includes('{'), 'no unfilled placeholder');
	assert.ok(storeMailHtml('Hi.', '', 'fhb').includes("Father's Heart Bible™</div>"), 'fhb name line');
});
