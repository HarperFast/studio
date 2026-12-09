/**
 * Create one per variable at module level: a new ref identity each render would make React detach and
 * re-attach it, dropping the variable and its observer every time.
 */
export function publishHeightAs(variable: string) {
	return (element: HTMLElement | null) => {
		if (!element) { return; }
		const root = document.documentElement;
		let published = -1;
		const update = () => {
			if (element.offsetHeight === published) { return; }
			published = element.offsetHeight;
			root.style.setProperty(variable, `${published}px`);
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => {
			observer.disconnect();
			root.style.removeProperty(variable);
		};
	};
}
