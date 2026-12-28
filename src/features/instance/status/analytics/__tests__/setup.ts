// Polyfills for chart primitive tests under jsdom. Recharts (and the wrapper
// chart components) read ResizeObserver via ResponsiveContainer; jsdom does
// not implement it. The implementation is a no-op stub — the chart tests
// don't depend on actual layout, just on the SVG markup Recharts emits.
import { aroundAll } from 'vitest';

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

if (typeof globalThis.ResizeObserver === 'undefined') {
	globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

const undo: (() => void)[] = [];
function patch(owner: object, name: string, descriptor: PropertyDescriptor) {
	const original = Object.getOwnPropertyDescriptor(owner, name);
	undo.push(() => {
		if (original) { Object.defineProperty(owner, name, original); }
		else { Reflect.deleteProperty(owner, name); }
	});
	Object.defineProperty(owner, name, { configurable: true, ...descriptor });
}

// happy-dom's classes outlive the file in a shared worker, so the patches come off after its tests. Vitest
// skips this hook for a file that fails to load or has no test to run, so those leave nothing behind either.
if (typeof globalThis.Element !== 'undefined') {
	aroundAll(async (runSuite) => {
		try {
			patchSizes();
			await runSuite();
		} finally {
			undo.forEach((restore) => restore());
		}
	});
}

// Recharts' ResponsiveContainer measures its parent and refuses to render at
// 0×0. Both jsdom and happy-dom report 0×0 for everything, so override
// getBoundingClientRect on Element to give charts a usable viewport.
function patchSizes() {
	const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;
	const getBoundingClientRect = function(this: Element) {
		const rect = origGetBoundingClientRect.call(this);
		if (rect.width === 0 && rect.height === 0) {
			return {
				...rect,
				x: 0,
				y: 0,
				top: 0,
				left: 0,
				right: 800,
				bottom: 600,
				width: 800,
				height: 600,
				toJSON: () => ({}),
			};
		}
		return rect;
	};
	patch(Element.prototype, 'getBoundingClientRect', { value: getBoundingClientRect });
	// HTMLElement offsetWidth / offsetHeight are read-only properties in some
	// DOM implementations; define them so Recharts' fallback measurement path
	// also reports a non-zero size.
	patch(HTMLElement.prototype, 'offsetWidth', { value: 800 });
	patch(HTMLElement.prototype, 'offsetHeight', { value: 600 });

	// Since recharts 3.11.3 a chart sizes itself from clientWidth / clientHeight
	// (recharts#7898), not getBoundingClientRect, and both DOMs report 0 for
	// them. Fake them only on the two elements recharts measures that way, so
	// tests that set their own clientWidth / clientHeight see the DOM's value.
	// jsdom defines them on Element.prototype, happy-dom on HTMLElement.prototype:
	// patch whichever prototype owns them.
	const measuredByRecharts = (element: Element) =>
		element.classList.contains('recharts-responsive-container') || element.classList.contains('recharts-wrapper');
	const fakeChartSize = (name: 'clientWidth' | 'clientHeight', fallback: number) => {
		let owner: object | null = HTMLElement.prototype;
		while (owner && !Object.hasOwn(owner, name)) { owner = Object.getPrototypeOf(owner); }
		owner ??= HTMLElement.prototype;
		const original = Object.getOwnPropertyDescriptor(owner, name);
		patch(owner, name, {
			get(this: Element) {
				const size = original?.get?.call(this) ?? 0;
				return size === 0 && measuredByRecharts(this) ? fallback : size;
			},
		});
	};
	fakeChartSize('clientWidth', 800);
	fakeChartSize('clientHeight', 600);
}
