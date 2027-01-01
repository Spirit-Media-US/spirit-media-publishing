// format-price.js — the ONE price rule for the publishing services (eBook, audiobook).
// Used by the page + form (/additional-formats/), the intake (functions/api/author-survey.js) and the tests, over the ONE
// data file src/data/publishing-service-pricing.json. No price is ever typed anywhere else.
// NEAREST: psPrice in functions/api/author-survey.js (moved here unchanged in behaviour, so the browser can use it too).

/** Price in cents for a door ('ebook', 'ebook-picture', ...) at a word count. null = no price. `draft` also reads draft_cents. */
export function psPrice(P, door, words, { draft = false } = {}) {
	const d = P.doors[door];
	if (!d || !(words > 0)) return null;
	if (d.sum) {
		const parts = d.sum.map((k) => psPrice(P, k, words, { draft }));
		return parts.includes(null) ? null : parts.reduce((a, b) => a + b, 0);
	}
	if (d.rate) {
		const { per, price_cents, up_to, after_cents, min_cents } = d.rate;
		const n = Math.ceil(words / per);
		const first = Math.min(n, up_to / per);
		return Math.max(min_cents, first * price_cents + (n - first) * after_cents);
	}
	const cents = (x) => (x ? (x.price_cents ?? (draft ? (x.draft_cents ?? null) : null)) : null);
	const hit = d.bands.find((b) => !b.max || words <= b.max);
	if (hit) return cents(hit);
	const last = d.bands[d.bands.length - 1];
	const base = cents(last);
	const over = cents(d.over);
	if (base == null || over == null) return null;
	return base + Math.ceil((words - last.max) / d.over.per) * over;
}

/** The one door of an order: the door itself, or for two formats the door whose `sum` is exactly those two. */
export function orderDoor(P, parts) {
	if (parts.length === 1) return parts[0];
	const same = (sum) => sum?.length === parts.length && parts.every((k) => sum.includes(k));
	return Object.keys(P.doors).find((k) => same(P.doors[k].sum)) ?? null;
}

/** A door can be ordered only when the file AND the door are approved and it has a price (`sum`: every part too). */
export function doorOrderable(P, door) {
	const d = P.doors[door];
	if (P.approved !== true || d?.approved !== true) return false;
	if (d.sum) return d.sum.every((k) => doorOrderable(P, k));
	return (d.rate?.price_cents ?? d.bands?.[0]?.price_cents) != null;
}

/** The orderable doors of a service ('ebook' | 'audiobook' | 'ebook-audiobook'), in file order. */
export function orderableDoors(P, service) {
	return Object.keys(P.doors).filter((k) => P.doors[k].service === service && doorOrderable(P, k));
}

/** The agreement switch of a door: its own (`agreement`, the human voice) or that of its service. */
const agreementOf = (P, door) => {
	const d = P.doors[door];
	return P.agreements?.[d?.agreement ?? d?.service];
};

/** Can this customer sign on their own today, or does the team prepare the agreement? */
export function agreementReady(P, door, status) {
	const a = agreementOf(P, door);
	return a?.[status === 'smp' ? 'smp' : 'new_author'] === true;
}

/** Is any agreement of this door live? If not, nobody can have signed one, so nothing can be paid for it. */
export function agreementLive(P, door) {
	const a = agreementOf(P, door);
	return a?.smp === true || a?.new_author === true;
}

/** The computer-voice audiobook. The form sends the door of the chosen voice as `audio_door`. */
export const AUDIO_DOOR = 'audiobook-ai-voice';
/** The two voices that can be ordered online -> their audiobook door. */
export const AUDIO_DOORS = { computer: AUDIO_DOOR, human: 'audiobook-human-voice' };

/** What an order costs, for the calculator and the form. format = 'ebook' | 'audiobook' | 'both'; voice = 'computer' |
 *  'human' (any other voice: no price; an eBook alone ignores it). -> { door, words, rows: [[name, cents | null]], total };
 *  total null = not enough known yet (or not orderable), show no price. A picture book eBook alone needs no word count;
 *  its audiobook does. */
export function orderLines(P, format, picture, words, voice = 'computer') {
	const eb = picture ? 'ebook-picture' : 'ebook';
	const ab = Object.hasOwn(AUDIO_DOORS, voice) ? AUDIO_DOORS[voice] : '';
	const n = Math.floor(Number(words) || 0);
	const w = Number.isSafeInteger(n) && n > 0 ? n : 0;
	const row = (name, door, count) => [name, psPrice(P, door, count)];
	const rows = [];
	if (format === 'ebook' || format === 'both') rows.push(row('eBook', eb, picture ? w || 1 : w));
	if (format === 'audiobook' || format === 'both') rows.push(row('Audiobook', ab, w));
	const parts = { ebook: [eb], audiobook: [ab], both: [eb, ab] }[format] ?? [];
	const door = orderDoor(P, parts);
	const known = door && rows.every(([, c]) => c != null);
	return { door, words: w, rows, total: known ? rows.reduce((t, [, c]) => t + c, 0) : null };
}

export const usd = (cents) => `$${(cents / 100).toLocaleString('en-US')}`;

/** Price table rows for the page: [{label, cents}]. Not for a `sum` door: show its parts. */
export function priceRows(P, door) {
	const d = P.doors[door];
	const n = (x) => x.toLocaleString('en-US');
	if (d.rate) {
		// the minimum price holds up to the last whole step it covers; then a few common book lengths
		const flat = Math.floor(d.rate.min_cents / d.rate.price_cents) * d.rate.per;
		const lengths = [25000, 50000, 75000, 100000].filter((w) => w > flat);
		return [flat, ...lengths].map((w, i) => ({
			label: i ? `${n(w)} words` : `Up to ${n(w)} words`,
			cents: psPrice(P, door, w),
		}));
	}
	const rows = d.bands.map((b) => ({
		label: b.max ? `Up to ${n(b.max)} words` : 'One price',
		cents: b.price_cents,
	}));
	if (d.over)
		rows.push({
			label: `Each extra ${n(d.over.per)} words`,
			cents: d.over.price_cents,
			plus: true,
		});
	return rows;
}

/** What the browser may see: the orderable doors with their prices, nothing else (no notes, no unpriced tiers). */
export function publicPricing(P) {
	const doors = {};
	for (const [k, d] of Object.entries(P.doors))
		if (doorOrderable(P, k))
			doors[k] = {
				label: d.label,
				service: d.service,
				bands: d.bands,
				over: d.over,
				rate: d.rate,
				sum: d.sum,
			};
	return { doors };
}
