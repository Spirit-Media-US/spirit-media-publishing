// node --test scripts/corp-signature.test.mjs — the order-email SIGNATURE (functions/store-webhook.ts) is Kevin's
// CORPORATE signature, byte for byte (kevin-decisions L3292 2026-11-28: "Corporate is when I am corresponding with
// logistics like magic link, etc"; text = claude-config/templates/kevin-signature-corporate.txt). Imports the constant
// only: no Stripe, no Mailgun, no network.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const { SIGNATURE } = await import('../functions/store-webhook.ts');

const CORPORATE = [
	'Spirit Media Publishing',
	'Tel. 1-888-800-3744',
	'kevin@spiritmediapublishing.com',
	'',
	"Spirit Media Publishing publishes Christian books and the Father's Heart Bible™ in Divine Voice™ Color. We deliver them through The Believer's Library: one app for every believer worldwide providing free Bibles and access to all Christian books.",
	'',
	'spiritmediapublishing.com',
	'fathersheartbible.com',
	'thebelieverslibrary.com',
].join('\n');
const TEMPLATE = '/home/deploy/claude-config/templates/kevin-signature-corporate.txt';

test('SIGNATURE is the corporate signature, line for line', () => {
	assert.equal(SIGNATURE, CORPORATE);
	for (const old of ['Phone: ', 'Email: hello@', '205 S Academy St']) assert.ok(!SIGNATURE.includes(old), old);
});

test('SIGNATURE matches templates/kevin-signature-corporate.txt byte for byte', { skip: !fs.existsSync(TEMPLATE) }, () => {
	assert.equal(SIGNATURE, fs.readFileSync(TEMPLATE, 'utf8').replace(/\n+$/, ''));
});
