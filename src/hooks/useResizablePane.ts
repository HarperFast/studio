import { useLocalStorage } from '@/hooks/useLocalStorage';
import type { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const KEYBOARD_STEP = 10;

const EDGES = {
	right: {
		position: (event: { clientX: number; clientY: number }) => event.clientX,
		viewport: () => window.innerWidth,
		growKey: 'ArrowRight',
		shrinkKey: 'ArrowLeft',
	},
	top: {
		position: (event: { clientX: number; clientY: number }) => -event.clientY,
		viewport: () => window.innerHeight,
		growKey: 'ArrowUp',
		shrinkKey: 'ArrowDown',
	},
};

export interface ResizablePaneOptions {
	/** Users' saved sizes live under this key, so renaming it resets every one of them. */
	storageKey: LocalStorageKeys;
	defaultSize: number;
	minSize: number;
	/** Written onto every element given `paneRef`. */
	cssVariable: `--${string}`;
	edge: keyof typeof EDGES;
	/** Viewport the pane doesn't share with the main pane, so the main pane's half doesn't count it. */
	reserved?: number;
	/** What the main pane keeps: `minSize` gives way to it, down to an even split where there isn't room for both. */
	mainMinSize?: number;
}

interface Gesture {
	pointerId: number;
	target: Element;
	startPosition: number;
	startSize: number;
	/** Null until the pointer moves; only this is ever saved, never a viewport re-clamp. */
	dragSize: number | null;
	liveSize: number;
}

/** Half the viewport, so the main pane keeps the larger share — but never below the minimum. */
export function maxPaneSize(minSize: number, viewportSize: number): number {
	return Math.max(minSize, Math.floor(viewportSize / 2));
}

export function clampPaneSize(
	size: number,
	viewportSize: number,
	{ minSize, defaultSize }: Pick<ResizablePaneOptions, 'minSize' | 'defaultSize'>,
): number {
	// The saved value is whatever JSON is under the key, so it can be a string or object; arithmetic on
	// that is NaN, which would render `NaNpx` and collapse the pane.
	const usable = Number.isFinite(size) ? size : defaultSize;
	return Math.round(Math.min(Math.max(usable, minSize), maxPaneSize(minSize, viewportSize)));
}

/**
 * Pointer and Arrow-key resizing for a pane whose size is a CSS custom property.
 *
 * The hook is the only writer of `cssVariable` — attach `paneRef` to every element that reads it
 * rather than setting it through `style` — and a drag writes it without rendering. Only a released drag
 * or a key press saves a size; a cancelled drag and a viewport resize never do, so shrinking the window
 * can't lose the user's preference.
 */
export function useResizablePane(
	{ storageKey, defaultSize, minSize, cssVariable, edge, reserved = 0, mainMinSize }: ResizablePaneOptions,
) {
	const { position, viewport, growKey, shrinkKey } = EDGES[edge];
	const [persistedSize, setPersistedSize] = useLocalStorage(storageKey, defaultSize);
	const persistedSizeRef = useRef(persistedSize);
	useLayoutEffect(() => {
		persistedSizeRef.current = persistedSize;
	}, [persistedSize]);

	const measure = useCallback(() => {
		const available = Math.max(0, viewport() - reserved);
		const spare = mainMinSize === undefined ? minSize : Math.max(Math.floor(available / 2), available - mainMinSize);
		return { available, minSize: Math.min(minSize, spare) };
	}, [viewport, reserved, mainMinSize, minSize]);
	const clamp = useCallback((value: number) => {
		const { available, minSize } = measure();
		return clampPaneSize(value, available, { minSize, defaultSize });
	}, [measure, defaultSize]);

	const [size, setSize] = useState(() => clamp(persistedSize));
	const sizeRef = useRef(size);
	// The next press or key can arrive before React renders, so the ref leads the state. This is the only
	// writer of both, which is what keeps them equal without writing the ref during render.
	const showSize = useCallback((next: number) => {
		sizeRef.current = next;
		setSize(next);
	}, []);
	const [isResizing, setIsResizing] = useState(false);
	const gestureRef = useRef<Gesture | null>(null);
	const nodesRef = useRef(new Set<HTMLElement>());

	const paint = useCallback((value: number) => {
		const px = `${value}px`;
		for (const node of nodesRef.current) {
			node.style.setProperty(cssVariable, px);
		}
	}, [cssVariable]);

	const paneRef = useCallback((node: HTMLElement | null) => {
		if (!node) {
			return;
		}
		nodesRef.current.add(node);
		node.style.setProperty(cssVariable, `${gestureRef.current?.liveSize ?? sizeRef.current}px`);
		return () => {
			nodesRef.current.delete(node);
		};
	}, [cssVariable]);

	useLayoutEffect(() => paint(size), [paint, size]);

	useEffect(() => {
		const onResize = () => {
			const gesture = gestureRef.current;
			if (gesture) {
				gesture.liveSize = clamp(gesture.dragSize ?? persistedSizeRef.current);
				paint(gesture.liveSize);
			} else {
				showSize(clamp(persistedSizeRef.current));
			}
		};
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	}, [clamp, paint, showSize]);

	const startResizing = useCallback((event: React.PointerEvent) => {
		if (event.button !== 0 || gestureRef.current) {
			return;
		}
		event.preventDefault();
		const target = event.currentTarget;
		gestureRef.current = {
			pointerId: event.pointerId,
			target,
			startPosition: position(event),
			startSize: sizeRef.current,
			dragSize: null,
			liveSize: sizeRef.current,
		};
		try {
			// Capture keeps the moves and the release coming even over an iframe or outside the window.
			target.setPointerCapture?.(event.pointerId);
		} catch {
			// A pointer that is no longer active can't be captured; the window listeners still end the drag.
		}
		setIsResizing(true);
	}, [position]);

	useEffect(() => {
		if (!isResizing) {
			return;
		}
		const endGesture = (commit: boolean) => {
			const gesture = gestureRef.current;
			if (!gesture) {
				return;
			}
			gestureRef.current = null;
			if (gesture.target.hasPointerCapture?.(gesture.pointerId)) {
				gesture.target.releasePointerCapture(gesture.pointerId);
			}
			const saved = commit && gesture.dragSize !== null && gesture.dragSize !== gesture.startSize
				? gesture.dragSize
				: null;
			const next = clamp(saved ?? persistedSizeRef.current);
			paint(next);
			showSize(next);
			if (saved !== null) {
				setPersistedSize(saved);
			}
			setIsResizing(false);
		};
		const onPointerMove = (event: PointerEvent) => {
			const gesture = gestureRef.current;
			if (gesture?.pointerId === event.pointerId) {
				gesture.dragSize = clamp(gesture.startSize + (position(event) - gesture.startPosition));
				gesture.liveSize = gesture.dragSize;
				paint(gesture.liveSize);
			}
		};
		const onPointerUp = (event: PointerEvent) => {
			if (gestureRef.current?.pointerId === event.pointerId) {
				endGesture(true);
			}
		};
		const onPointerAbort = (event: PointerEvent) => {
			if (gestureRef.current?.pointerId === event.pointerId) {
				endGesture(false);
			}
		};
		const onBlur = () => endGesture(false);

		const previousUserSelect = document.body.style.userSelect;
		document.body.style.userSelect = 'none';
		window.addEventListener('pointermove', onPointerMove);
		window.addEventListener('pointerup', onPointerUp);
		window.addEventListener('pointercancel', onPointerAbort);
		window.addEventListener('lostpointercapture', onPointerAbort);
		window.addEventListener('blur', onBlur);
		return () => {
			document.body.style.userSelect = previousUserSelect;
			window.removeEventListener('pointermove', onPointerMove);
			window.removeEventListener('pointerup', onPointerUp);
			window.removeEventListener('pointercancel', onPointerAbort);
			window.removeEventListener('lostpointercapture', onPointerAbort);
			window.removeEventListener('blur', onBlur);
		};
	}, [isResizing, position, clamp, paint, showSize, setPersistedSize]);

	const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
		const step = event.key === shrinkKey ? -KEYBOARD_STEP : event.key === growKey ? KEYBOARD_STEP : 0;
		if (!step) {
			return;
		}
		event.preventDefault();
		const next = clamp(sizeRef.current + step);
		if (next !== sizeRef.current) {
			showSize(next);
			setPersistedSize(next);
		}
	}, [growKey, shrinkKey, clamp, showSize, setPersistedSize]);

	const limits = measure();
	return {
		size,
		minSize: limits.minSize,
		maxSize: maxPaneSize(limits.minSize, limits.available),
		isResizing,
		paneRef,
		startResizing,
		handleKeyDown,
	};
}
