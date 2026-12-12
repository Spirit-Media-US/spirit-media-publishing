import assert from 'node:assert/strict';
const m = await import('../src/lib/riabOrder.ts');
const base = () => ({ 'shipping_address_collection[allowed_countries][0]': 'US', 'shipping_options[0][shipping_rate_data][display_name]': 'Free shipping', 'shipping_options[1][shipping_rate_data][display_name]': 'Expedited delivery', 'shipping_options[1][shipping_rate_data][fixed_amount][amount]': 999, 'custom_text[submit][message]': "Expedited delivery: your order is printed and dispatched sooner, with faster shipping where available. Delivery dates are estimates from our printer and carriers and can't be guaranteed, as delays outside our control can occur. Raised in a Barn by Van Eure. Sold and shipped by Spirit Media Publishing." });
const d = (s) => new Date(s);
let f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 2, 'raised-in-a-barn-hb': 1 }, d('2026-12-12T17:00:00Z'));
assert.equal(f['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], 700 + 400 + 400);
assert.match(f['shipping_options[1][shipping_rate_data][display_name]'], /Expedited/);
assert.equal(f['shipping_options[0][shipping_rate_data][display_name]'], 'Free shipping');
assert.match(f['custom_text[submit][message]'], /December 16.*Probable but not guaranteed\. Raised in a Barn by Van Eure\. Sold and shipped/);
assert.doesNotMatch(f['custom_text[submit][message]'], /dispatched sooner/);
// last minute of Dec 16 ET (04:59Z Dec 17) still offered; 05:00Z Dec 17 = Dec 17 ET -> removed
assert.ok(m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-17T04:59:00Z'))['shipping_options[1][shipping_rate_data][display_name]']);
f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-17T05:00:00Z'));
assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')));
assert.equal(f['custom_text[submit][message]'], 'Raised in a Barn by Van Eure. Sold and shipped by Spirit Media Publishing.');
f = m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-23T12:00:00Z'));
assert.ok(!Object.keys(f).some((k) => k.startsWith('shipping_options[1]')));
// after Christmas, other books, other countries: untouched
assert.deepEqual(m.addRiabChristmasShipping(base(), { 'raised-in-a-barn-pb': 1 }, d('2026-12-27T12:00:00Z')), base());
assert.deepEqual(m.addRiabChristmasShipping(base(), { 'other-book-pb': 3 }, d('2026-12-12T12:00:00Z')), base());
const ca = { ...base(), 'shipping_address_collection[allowed_countries][0]': 'CA' };
assert.deepEqual(m.addRiabChristmasShipping({ ...ca }, { 'raised-in-a-barn-pb': 1 }, d('2026-12-12T12:00:00Z')), ca);
console.log('xmas: all assertions pass');
