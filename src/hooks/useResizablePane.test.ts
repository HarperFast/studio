/** @vitest-environment jsdom */
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { act, renderHook } from '@testing-library/react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ResizablePaneOptions, useResizablePane } from './useResizablePane';

const OPTIONS: ResizablePaneOptions = {
	storageKey: LocalStorageKeys.ApplicationsLogPanelHeight,
	defaultSize: 280,
	minSize: 160,
	cssVariable: '--test-pane-height',
	edge: 'top',
	reserved: 128,
	mainMinSize: 80,
};

function renderPane(options = OPTIONS) {
	const { result } = renderHook(() => useResizablePane(options));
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
			act(() => void window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 90, clientY: to })));
		},
		release: () => act(() => void window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))),
	};
}

const resizeTo = (height: number) =>
	act(() => {
		vi.stubGlobal('innerHeight', height);
		window.dispatchEvent(new Event('resize'));
	});

describe('useResizablePane dragged by its top edge', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		localStorage.clear();
	});

	it('grows as the edge is dragged up and saves the height on release', () => {
		const pane = renderPane();
		pane.drag(500, 470);
		expect(pane.painted()).toBe('310px');
		pane.release();
		expect(pane.result.current.size).toBe(310);
		expect(pane.saved()).toBe('310');
	});

	it('shrinks no further than the minimum, and leaves the main pane half of what the page header leaves', () => {
		const pane = renderPane();
		pane.drag(500, 760);
		expect(pane.painted()).toBe('160px');
		pane.release();
		pane.drag(500, -500);
		// jsdom's viewport is 1024 by 768.
		expect(pane.painted()).toBe('320px');
		pane.release();
		expect(pane.result.current.maxSize).toBe(320);
	});

	it('gives up its minimum rather than the main pane in a short window, and gets its height back', () => {
		const pane = renderPane();
		resizeTo(375);
		expect(pane.painted()).toBe('160px');
		resizeTo(300);
		expect(pane.painted()).toBe('92px');
		resizeTo(240);
		expect(pane.painted()).toBe('56px');
		expect(pane.result.current).toMatchObject({ minSize: 56, maxSize: 56 });
		pane.press('ArrowUp');
		expect(pane.painted()).toBe('56px');
		resizeTo(768);
		expect(pane.painted()).toBe('280px');
	});

	it('keeps its minimum in any window when the main pane has none, as for the sidebars', () => {
		const pane = renderPane({ ...OPTIONS, mainMinSize: undefined });
		resizeTo(240);
		expect(pane.painted()).toBe('160px');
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
