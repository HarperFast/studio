/**
 * A ref callback that keeps a CSS variable on the document root equal to its element's height, for
 * fixed-position surfaces that have to clear it. Create one per variable at module level, so the ref
 * identity is stable: React runs it on mount and its cleanup on unmount, and the observer follows
 * wrapping and stacking in between.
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
