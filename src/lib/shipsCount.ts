/** The ships-to count as CLAIMED in copy: "220" (Kevin 2026-12-31 note 158 "We ship to 220 countries!"; it replaces the
 *  "over 220" of 2026-12-20 L5355), from the LIVE count rounded down to a ten it really exceeds (222 -> 220), so the claim stays true
 *  as countries are added. 10 or fewer = the exact number. FHB src/lib/orderStrings.ts still says "over 220".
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
	return fmt(floor);
}
