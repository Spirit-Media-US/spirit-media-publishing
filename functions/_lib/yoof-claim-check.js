// 2027 The Year of Our Father: the PRIVATE look at a gift request (Kevin 2026-12-31, note #83: "We can then validate the
// information as true or not ... privately flag it as suspicious ... Don't state this! Practice this!").
// It never blocks, never changes what the sender sees, and never ships anything. It only sorts requests for our own eyes:
//   looks-right / check / suspicious, with reason codes. The admin list turns the codes into sentences (explain()).
// Codes only: no name, address, email or phone is ever put in a reason.
// Good practice it follows: ic3.gov PSA230324 (the email domain belongs to the business it claims to be from; call the
// business's main phone line, not a number from the message) and the UK Entertainment Agents' Association checklist
// (pollstar.com 2018-05-15: check the email domain; call the agency, not on the number in the email).
// THE HUMAN STEP that must follow, whatever the result: see the header of functions/api/yoof-claim-admin.js.
import { OFFICIAL_DOMAINS } from './yoof-official-domains.js';

// code -> [weight, sentence]. good = speaks for it · note = information · concern = look closer · strong = suspicious alone
export const REASONS = {
	'domain-official': [
		'good',
		"The email's company is one of the honoree's official contacts we already hold.",
	],
	'domain-matches-company': ['good', 'The email domain matches the company named.'],
	'mail-ok': ['good', 'The email domain is set up to receive mail.'],
	'says-honoree': ['note', 'The sender says they are the honoree.'],
	'mail-not-checked': ['note', 'The mail check could not be completed.'],
	'repeat-request': ['note', 'The same sender asked before for this honoree.'],
	'free-mail': ['concern', 'A free email address (such as Gmail or Yahoo), not a company one.'],
	'no-company': [
		'concern',
		'No company is named and the sender does not say they are the honoree.',
	],
	'domain-unrelated': [
		'concern',
		'The email domain matches neither the company named nor our official contacts.',
	],
	'honoree-not-in-contacts': ['concern', 'We hold no official contact for this honoree name.'],
	'country-unknown': ['concern', 'The country in the address is not recognised.'],
	'country-differs': ['concern', 'The request was sent from another country than the address.'],
	'address-odd': ['concern', 'The address looks incomplete or does not fit its country.'],
	'phone-odd': ['concern', 'The phone number does not look like a real number.'],
	'conflicting-request': [
		'concern',
		'Someone else also asked for this honoree, with other details.',
	],
	'already-verified': ['concern', 'A request for this honoree was already confirmed.'],
	'check-incomplete': ['concern', 'The automatic check did not finish. Look at this one by hand.'],
	'throwaway-mail': ['strong', 'A throwaway email service.'],
	'no-mail': ['strong', 'The email domain does not exist or cannot receive mail.'],
	'domain-lookalike': ['strong', 'The email domain is almost, but not quite, an official one.'],
	placeholder: ['strong', 'Test or filler words in the name, company or address.'],
};

export function verdict(codes) {
	const n = (w) => codes.filter((c) => REASONS[c]?.[0] === w).length;
	if (n('strong') || n('concern') >= 3) return 'suspicious';
	const known = codes.includes('domain-official') || codes.includes('domain-matches-company');
	return known && !n('concern') ? 'looks-right' : 'check';
}

export const explain = (codes) => (codes || []).map((c) => REASONS[c]?.[1] || c);

const FREE = new Set(
	(
		'gmail.com googlemail.com yahoo.com yahoo.co.uk ymail.com rocketmail.com hotmail.com hotmail.co.uk outlook.com live.com ' +
		'msn.com aol.com icloud.com me.com mac.com proton.me protonmail.com pm.me gmx.com gmx.net gmx.de web.de mail.com ' +
		'zoho.com yandex.com yandex.ru mail.ru qq.com 163.com comcast.net att.net sbcglobal.net verizon.net bellsouth.net ' +
		'cox.net charter.net btinternet.com fastmail.com hey.com tutanota.com'
	).split(' '),
);
const THROWAWAY = new Set(
	(
		'mailinator.com guerrillamail.com 10minutemail.com temp-mail.org tempmail.com yopmail.com trashmail.com sharklasers.com ' +
		'getnada.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com'
	).split(' '),
);
// Words that say what someone does, not which company they are with.
const JOB = new Set(
	(
		'a an the of for to and at in with my his her their i am is manager management manages producer executive personal ' +
		'assistant label publicist publicity agent booking tour team staff representative rep wife husband friend pastor artist ' +
		'honoree myself self director owner office worship leader band church music media group company records entertainment'
	).split(' '),
);
const words = (s) =>
	String(s || '')
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(' ')
		.filter(Boolean);

/** 'mail.abc-mgmt.co.uk' -> 'abcmgmt' (the name part of a domain). */
export function domainName(d) {
	const p = String(d).split('.');
	p.pop();
	if (p.length > 1 && /^(co|com|org|net|ac|gov)$/.test(p[p.length - 1])) p.pop();
	return (p.pop() || '').replace(/-/g, '');
}

const under = (d, official) => d === official || d.endsWith(`.${official}`);

export function matchesCompany(domain, company) {
	const name = domainName(domain);
	const all = words(company);
	if (name.length < 2 || !all.length) return false;
	const own = all.filter((w) => !JOB.has(w));
	if (own.some((w) => (w.length >= 4 ? name.includes(w) : w.length === 3 && name.startsWith(w))))
		return true;
	if (name.length >= 4 && all.join('').includes(name)) return true;
	return (
		own.length > 0 &&
		name.length >= 3 &&
		all
			.map((w) => w[0])
			.join('')
			.endsWith(name)
	); // initials
}

function distance(a, b) {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++)
			next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		row = next;
	}
	return row[b.length];
}

const ALIAS = {
	usa: 'US',
	us: 'US',
	america: 'US',
	unitedstatesofamerica: 'US',
	uk: 'GB',
	greatbritain: 'GB',
	england: 'GB',
	scotland: 'GB',
	wales: 'GB',
	northernireland: 'GB',
	uae: 'AE',
	holland: 'NL',
	korea: 'KR',
	southkorea: 'KR',
	turkey: 'TR',
	czechrepublic: 'CZ',
	ivorycoast: 'CI',
};
let byName;
/** Country as typed (name or two letters) -> two-letter code, or ''. */
export function countryCode(s) {
	const k = words(s).join('');
	if (ALIAS[k]) return ALIAS[k];
	if (!byName) {
		byName = new Map();
		const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
		for (let i = 65; i <= 90; i++)
			for (let j = 65; j <= 90; j++) {
				const c = String.fromCharCode(i, j);
				const n = names.of(c);
				if (n && c !== 'ZZ' && c !== 'UK') {
					const w = words(n).join('');
					if (!byName.has(w)) byName.set(w, c);
					byName.set(c.toLowerCase(), c);
				}
			}
	}
	return byName.get(k) || '';
}

const POSTAL = {
	US: /^\d{5}(-?\d{4})?$/,
	CA: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i,
	GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i,
	AU: /^\d{4}$/,
};

/** Can this domain receive mail? true / false / null (not known). Only the domain name is looked up, never the address. */
export async function receivesMail(domain) {
	try {
		const r = await fetch(
			`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
			{
				headers: { accept: 'application/dns-json' },
				signal: AbortSignal.timeout(2500),
			},
		);
		if (!r.ok) return null;
		const d = await r.json();
		if (d.Status === 3) return false;
		if (d.Status !== 0) return null;
		return (d.Answer || []).some((a) => a.type === 15 && !/^\d+\s+\.$/.test(a.data));
	} catch {
		return null;
	}
}

/**
 * values = the validated request; earlier = [{ email, line1, postal_code }] other open requests for the same honoree.
 * Returns { result, codes }.
 */
export async function checkRequest(
	values,
	{ slug, earlier = [], alreadyVerified = false, fromCountry = '' } = {},
) {
	const codes = [];
	const domain = values.email.split('@').pop();
	const company = values.role;
	const official = OFFICIAL_DOMAINS[slug] || [];
	const own = words(company).filter((w) => !JOB.has(w));
	const self =
		/\b(honoree|myself|self|i am the artist)\b/i.test(company) ||
		words(values.claimant_name).join('-') === slug;

	if (self) codes.push('says-honoree');
	else if (!own.length) codes.push('no-company');
	if (!OFFICIAL_DOMAINS[slug]) codes.push('honoree-not-in-contacts');

	if (THROWAWAY.has(domain)) codes.push('throwaway-mail');
	else if (FREE.has(domain)) codes.push('free-mail');
	else {
		if (official.some((o) => under(domain, o))) codes.push('domain-official');
		else {
			const name = domainName(domain);
			const near = official.some((o) => {
				const n = domainName(o);
				return n.length >= 6 && n !== name && distance(n, name) <= 2;
			});
			if (near) codes.push('domain-lookalike');
			else
				codes.push(matchesCompany(domain, company) ? 'domain-matches-company' : 'domain-unrelated');
		}
		const mail = await receivesMail(domain);
		codes.push(mail === null ? 'mail-not-checked' : mail ? 'mail-ok' : 'no-mail');
	}

	if (values.line1) {
		const cc = countryCode(values.country);
		if (!cc) codes.push('country-unknown');
		else if (
			/^[A-Z]{2}$/.test(fromCountry) &&
			!['XX', 'T1'].includes(fromCountry) &&
			fromCountry !== cc
		)
			codes.push('country-differs');
		const street = `${values.line1} ${values.line2}`;
		if (
			street.trim().length < 5 ||
			(POSTAL[cc] && !POSTAL[cc].test(values.postal_code)) ||
			(cc === 'US' && (!/\d/.test(street) || !values.state))
		)
			codes.push('address-odd');
		const digits = values.phone.replace(/\D/g, '');
		if (
			digits.length < (cc === 'US' || cc === 'CA' ? 10 : 7) ||
			digits.length > 15 ||
			/^(\d)\1+$/.test(digits)
		)
			codes.push('phone-odd');
	}
	if (
		[values.claimant_name, company, values.line1, values.city, values.honoree].some((s) =>
			/\b(test|testing|asdf\w*|qwerty|fake|lorem|xxx+)\b|^(none|n\/?a|no|x)$/i.test(s),
		)
	)
		codes.push('placeholder');

	const key = (x) => `${words(x.line1).join('')}|${words(x.postal_code).join('')}`;
	for (const e of earlier) {
		const same = e.email === values.email && key(e) === key(values);
		const code = same ? 'repeat-request' : 'conflicting-request';
		if (!codes.includes(code)) codes.push(code);
	}
	if (alreadyVerified) codes.push('already-verified');
	return { result: verdict(codes), codes };
}
