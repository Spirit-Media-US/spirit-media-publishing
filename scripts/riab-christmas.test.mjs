import { register } from 'tsx/esm/api';
if (!process.features?.typescript) register(); // CF Pages git build = Node 20: no native .ts (Bethel's Node 22.18+ strips types)
import assert from 'node:assert/strict';
const m = await import('../src/lib/riabOrder.ts');
const base = () => ({ 'shipping_address_collection[allowed_countries][0]': 'US', 'shipping_options[0][shipping_rate_data][display_name]': 'Free shipping', 'shipping_options[1][shipping_rate_data][display_name]': 'Expedited delivery', 'shipping_options[1][shipping_rate_data][fixed_amount][amount]': 999, 'custom_text[submit][message]': "Expedited delivery: your order is printed and dispatched sooner, with faster shipping where available. Delivery dates are estimates from our printer and carriers and can't be guaranteed, as delays outside our control can occur. Raised in a Barn by Van Eure. Sold and shipped by Spirit Media Publishing." });
const d = (s) => new Date(s);
let f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 2, 'raised-in-a-barn-hb': 1 }, d('2026-12-12T17:00:00Z'));
assert.equal(f['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], 700 + 400 + 400);
assert.match(f['shipping_options[1][shipping_rate_data][display_name]'], /Expedited/);
assert.equal(f['shipping_options[0][shipping_rate_data][display_name]'], 'Free shipping');
assert.match(f['custom_text[submit][message]'], /choose Christmas Expedited delivery at checkout by Wednesday, December 16\. Free shipping may arrive after Christmas\. Raised in a Barn by Van Eure\. Sold and shipped/);
assert.doesNotMatch(f['custom_text[submit][message]'], /dispatched sooner/);
// last minute of Dec 16 ET (04:59Z Dec 17) still the Christmas Expedited option
assert.match(m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-17T04:59:00Z'))['shipping_options[1][shipping_rate_data][display_name]'], /Christmas Expedited/);
// AIR (g3): Dec 17-18 ET = 2nd Day Air, Dec 19-21 = Next Day Air; price = MEASURED residential cost + rush per copy
const grid = (await import('../src/data/riab-xmas-air.json', { with: { type: 'json' } })).default;
f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-17T05:00:00Z'));
assert.match(f['shipping_options[1][shipping_rate_data][display_name]'], /2nd Day Air/);
assert.equal(f['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], grid['raised-in-a-barn-pb']['1'].second + 200);
assert.match(f['custom_text[submit][message]'], /^Christmas air: .*Raised in a Barn by Van Eure\. Sold and shipped/);
f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-hb': 2 }, d('2026-12-19T15:00:00Z'));
assert.match(f['shipping_options[1][shipping_rate_data][display_name]'], /Next Day Air/);
assert.equal(f['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], grid['raised-in-a-barn-hb']['2'].next + 800);
// NO extrapolation: a mixed cart or an unmeasured quantity gets no air (option 1 removed, branding kept)
for (const c of [{ 'raised-in-a-barn-pb': 1, 'raised-in-a-barn-hb': 1 }, { 'raised-in-a-barn-pb': 7 }]) {
	f = m.addRiabChristmasShipping(base(), c, d('2026-12-18T15:00:00Z'));
	assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')));
	assert.equal(f['custom_text[submit][message]'], 'Raised in a Barn by Van Eure. Sold and shipped by Spirit Media Publishing.');
}
// Dec 22 ET (05:00Z) no air any more
assert.equal(m.riabXmasAir({ 'raised-in-a-barn-pb': 1 }, d('2026-12-22T05:00:00Z')), null);
f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-23T12:00:00Z'));
assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')));
// after Christmas, other books, other countries: untouched
assert.deepEqual(m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-27T12:00:00Z')), base());
assert.deepEqual(m.addRiabChristmasShipping(base(), { 'other-book-pb': 3 }, d('2026-12-12T12:00:00Z')), base());
const ca = { ...base(), 'shipping_address_collection[allowed_countries][0]': 'CA' };
assert.deepEqual(m.addRiabChristmasShipping({ ...ca }, { 'raised-in-a-barn-pb': 1 }, d('2026-12-12T12:00:00Z')), ca);
console.log('xmas: all assertions pass');
