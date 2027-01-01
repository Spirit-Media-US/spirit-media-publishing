// Which pages get the red share tab (components/yoof/ShareFloat.astro) from Layout.astro: every public page, except
// pages nobody shares or that are private, and pages that already have share buttons of their own.
const NO_TAB = [
	/^\/(privacy|terms|returns|thank-you|partnership|404|404\.html)\/$/, // legal, thank-you, private step, error page
	/^\/checkout\//, // order pages
	/^\/2027-the-year-of-our-father\/(?!nominate\/)/, // hub and honoree pages place their own; receive is private
	/^\/blog\/./, // posts have the share bar at the end (components/ShareBar.astro)
];

export function hasShareTab(pathname: string): boolean {
	const path = pathname.replace(/\/?$/, '/');
	return !NO_TAB.some((re) => re.test(path));
}
