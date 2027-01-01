// The calculator and the quote form on /translate-your-book/ must give the same total (Kevin note 145, 2026-12-31).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { quoteTotals } from '../src/lib/translation-price.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const P = JSON.parse(read('src/data/translation-pricing.json'));

test("Kevin's example: 1,001 to 10,000 words in 5 languages is $3,750 less $938 = $2,812", () => {
	for (const words of [1001, 10000]) {
		const q = quoteTotals(P, 'all', words, 5);
		assert.deepEqual([q.subtotal, q.pct, q.savings, q.total], [3750, 25, 938, 2812]);
	}
});

test('every band edge and 1 to 80 languages match the approved prices, for both kinds of book', () => {
	// The approved ladder, typed out here on purpose: a changed price or formula must fail this test.
	const ladder = [
		[1, 500], [1000, 500], [1001, 750], [10000, 750], [10001, 1000], [25000, 1000], [25001, 1500],
		[50000, 1500], [50001, 1800], [60000, 1800], [60001, 2100], [150000, 4500], [150001, 4800],
	];
	for (const door of ['childrens', 'all'])
		for (const [words, per] of ladder)
			for (let n = 1; n <= 80; n++) {
				const pct = n >= 10 ? 30 : n >= 5 ? 25 : n >= 3 ? 20 : 0;
				const save = Math.round((per * n * pct) / 100);
				const q = quoteTotals(P, door, words, n);
				assert.deepEqual([q.per, q.pct, q.total], [per, pct, per * n - save], `${door} ${words} x ${n}`);
			}
});

test('form and calculator both take their totals from quoteTotals and keep no arithmetic of their own', () => {
	for (const f of ['src/components/TranslationQuote.astro', 'src/components/translate/PriceCalculator.astro']) {
		const src = read(f);
		assert.match(src, /import \{ quoteTotals \} from '.*lib\/translation-price\.mjs'/, f);
		assert.match(src, /quoteTotals\(P, /, f);
		assert.doesNotMatch(src, /Math\.ceil|\.over\.price|\* ?tier/, f);
	}
});

test('order (Kevin L5559): account, choose, agreement, payment, upload, next steps; no file field in the order form', () => {
	const src = readFileSync(new URL('../src/components/TranslationQuote.astro', import.meta.url), 'utf8');
	assert.match(src, /trackSteps = \['Account', 'Choose', 'Agreement', 'Payment', 'Upload', 'Next steps'\]/);
	const form = src.slice(src.indexOf('<form id="tq-form"'), src.indexOf('</form>'));
	assert.ok(form.includes('name="words"') && !form.includes('type="file"') && !form.includes('files_link'));
	assert.ok(src.indexOf('id="tq-files"') > src.indexOf('id="tq-after"'));
});
