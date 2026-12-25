/** @vitest-environment jsdom */
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { act, renderHook } from '@testing-library/react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { type ResizablePaneOptions, useResizablePane } from './useResizablePane';

const OPTIONS: ResizablePaneOptions = {
	storageKey: LocalStorageKeys.ApplicationsLogPanelHeight,
	defaultSize: 280,
	minSize: 160,
	cssVariable: '--test-pane-height',
	edge: 'top',
};

function renderPane() {
	const { result } = renderHook(() => useResizablePane(OPTIONS));
	const node = document.createElement('div');
	act(() => {
		result.current.paneRef(node);
	});
	return {
		result,
		painted: () => node.style.getPropertyValue(OPTIONS.cssVariable),
		saved: () => localStorage.getItem(OPTIONS.storageKey),
		press: (key: string) =>
			act(() => result.current.handleKeyDown({ key, preventDefault() {} } as unknown as ReactKeyboardEvent)),
		drag: (from: number, to: number) => {
			act(() =>
				result.current.startResizing(
					{
						button: 0,
						pointerId: 1,
						clientX: 0,
						clientY: from,
						currentTarget: node,
						preventDefault() {},
					} as unknown as ReactPointerEvent,
				)
			);
			// The sideways travel is noise a real drag always has.
			act(() => void window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 90, clientY: to })));
		},
		release: () => act(() => void window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))),
	};
}

// The rest of the behaviour is the sidebars' too, and `useResizableSidebar.test.ts` covers it.
describe('useResizablePane dragged by its top edge', () => {
	afterEach(() => localStorage.clear());

	it('grows as the edge is dragged up and saves the height on release', () => {
		const pane = renderPane();
		pane.drag(500, 440);
		expect(pane.painted()).toBe('340px');
		pane.release();
		expect(pane.result.current.size).toBe(340);
		expect(pane.saved()).toBe('340');
	});

	it('shrinks no further than the minimum, and grows to at most half the viewport height', () => {
		const pane = renderPane();
		pane.drag(500, 760);
		expect(pane.painted()).toBe('160px');
		pane.release();
		pane.drag(500, -500);
		// jsdom's viewport is 1024 by 768.
		expect(pane.painted()).toBe('384px');
		pane.release();
		expect(pane.result.current.maxSize).toBe(384);
	});

	it('resizes with the Up and Down arrows, and leaves Left and Right alone', () => {
		const pane = renderPane();
		pane.press('ArrowUp');
		pane.press('ArrowUp');
		pane.press('ArrowDown');
		pane.press('ArrowLeft');
		pane.press('ArrowRight');
		expect(pane.painted()).toBe('290px');
		expect(pane.saved()).toBe('290');
	});
});
