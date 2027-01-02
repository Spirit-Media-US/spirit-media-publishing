// node --test scripts/new-year-popup.test.mjs — the New Year greeting stops by itself after January 31, 2027 (New York
// time) and never opens on order, signing or private pages. Runs the component's REAL inline script with a set clock.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const { NEW_YEAR_ENDS, PAYMENT_PARAMS, hasNewYearPopup } = await import('../src/lib/new-year-popup.ts');
const source = fs.readFileSync(new URL('../src/components/NewYearPopup.astro', import.meta.url), 'utf8');
const script = source.match(/<script is:inline>([\s\S]*?)<\/script>/)[1];

/** Does the greeting open for a browser whose clock says `now`? */
function opens(now, { seen = null, search = '' } = {}) {
	let opened = false;
	const el = () => ({
		style: { setProperty() {} },
		classList: { add() {}, remove() {} },
		addEventListener() {},
		focus() {},
		remove() {},
		querySelector: el,
		querySelectorAll: () => [],
	});
	const dialog = {
		...el(),
		dataset: { pay: PAYMENT_PARAMS.join(' '), ends: NEW_YEAR_ENDS },
		showModal() {
			opened = true;
		},
	};
	class Clock extends Date {
		static now() {
			return Date.parse(now);
		}
	}
	vm.runInNewContext(script, {
		Date: Clock,
		URLSearchParams,
		location: { search, pathname: '/' },
		localStorage: { getItem: () => seen, setItem() {} },
		addEventListener() {},
		document: {
			getElementById: (id) => (id === 'new-year' ? dialog : el()),
			documentElement: el(),
			createElement: el,
			body: { appendChild() {} },
		},
	});
	return opened;
}

test('the end is midnight New York time at the start of February 1, 2027', () => {
	const ny = new Date(NEW_YEAR_ENDS).toLocaleString('en-US', { timeZone: 'America/New_York', hourCycle: 'h23' });
	assert.equal(ny, '2/1/2027, 00:00:00');
});

test('opens until the last second of January 31, never after', () => {
	assert.equal(opens('2027-01-02T12:00:00Z'), true);
	assert.equal(opens('2027-02-01T04:59:59Z'), true);
	assert.equal(opens('2027-02-01T05:00:00Z'), false);
	assert.equal(opens('2027-02-01T05:01:00Z'), false);
	assert.equal(opens('2028-01-01T12:00:00Z'), false);
});

test('once per browser, and never on a return from payment or signing', () => {
	assert.equal(opens('2027-01-02T12:00:00Z', { seen: '1' }), false);
	for (const p of PAYMENT_PARAMS) assert.equal(opens('2027-01-02T12:00:00Z', { search: `?${p}=1` }), false, p);
});

test('never on order, thank-you or private pages', () => {
	for (const p of ['/checkout/x/', '/books/x/buy/', '/thank-you/', '/partnership', '/2027-the-year-of-our-father/receive/'])
		assert.equal(hasNewYearPopup(p), false, p);
	for (const p of ['/', '/bookstore/', '/books/x/', '/blog/', '/2027-the-year-of-our-father/']) assert.equal(hasNewYearPopup(p), true, p);
});
