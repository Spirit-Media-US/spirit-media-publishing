// THE price arithmetic for a translated edition. One copy, used by the quote form (TranslationQuote.astro), the
// calculator (translate/PriceCalculator.astro), the page's worked example and scripts/translation-price.test.mjs,
// so every total on /translate-your-book/ agrees. Prices themselves live in src/data/translation-pricing.json.

/** Price of one language for a book of `words` words. Over the top band every STARTED block is charged. */
export function pricePerLanguage(door, words) {
	const hit = door.bands.find((b) => words <= b.max);
	if (hit) return hit.price;
	const last = door.bands[door.bands.length - 1];
	return last.price + Math.ceil((words - last.max) / door.over.per) * door.over.price;
}

/** Re-lettering for one language. Step rates like tax brackets: each page is charged at the rate of its step. */
export function reletterCost(steps, pages) {
	let cost = 0;
	let prev = 0;
	for (const s of steps) {
		const top = s.upTo || Number.POSITIVE_INFINITY;
		if (pages > prev) cost += (Math.min(pages, top) - prev) * s.perPage;
		prev = top;
	}
	return cost;
}

/** The whole quote. `door` is 'childrens' or 'all'; `pct` is 0 below the first bundle. */
export function quoteTotals(pricing, door, words, languages, reletterPages = 0) {
	const per = pricePerLanguage(pricing.doors[door], words);
	const reletter = reletterCost(pricing.extras.reletterSteps, reletterPages);
	const extras = reletter * languages;
	const subtotal = per * languages + extras;
	const tier = [...pricing.bundles]
		.sort((a, b) => b.min - a.min)
		.find((b) => languages >= b.min);
	const pct = tier?.pct ?? 0;
	const savings = Math.round((subtotal * pct) / 100);
	return { per, reletter, extras, subtotal, pct, savings, total: subtotal - savings };
}
