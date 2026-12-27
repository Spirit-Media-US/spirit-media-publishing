/** The ships-to count as CLAIMED in copy (Kevin 2026-12-20 L5355 "6 over 220"): "over 220" in English, "220+" in
 *  other languages, from the LIVE count rounded down to a ten it really exceeds (222 -> 220), so the claim stays true
 *  as countries are added. 10 or fewer = the exact number. Same rule as FHB src/lib/orderStrings.ts shipsCountText.
 *  Lives here, not in src/store-engine/ (that folder is a manifest-checked copy of FHB's engine). */
export function shipsCountText(lang: string, n: number): string {
	const fmt = (x: number) => {
		try {
			return new Intl.NumberFormat(lang === 'en' ? 'en-US' : lang).format(x);
		} catch {
			return String(x);
		}
	};
	if (!(n > 10)) return fmt(n);
	const floor = Math.floor((n - 1) / 10) * 10;
	return lang === 'en' ? `over ${floor}` : `${fmt(floor)}+`;
}
