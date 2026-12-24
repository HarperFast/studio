/**
 * @vitest-environment jsdom
 */
import { columnClass, ReadableTable, WrappedText } from '@/components/ui/readableTable';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const rows = (
	<>
		<TableHeader>
			<TableRow>
				<TableHead>Cluster</TableHead>
			</TableRow>
		</TableHeader>
		<TableBody>
			<TableRow>
				<TableCell>Staging</TableCell>
			</TableRow>
		</TableBody>
	</>
);

const classes = (value: string) => value.split(' ').sort();

describe('columnClass', () => {
	it('keeps a column on one line unless it wraps', () => {
		expect(classes(columnClass({}))).toEqual(['whitespace-nowrap']);
		expect(classes(columnClass({ wrap: 'none' }))).toEqual(['whitespace-nowrap']);
		expect(classes(columnClass({ wrap: 'words' }))).toEqual(['whitespace-normal']);
		expect(classes(columnClass({ wrap: 'name' }))).toEqual(['whitespace-normal']);
	});

	it('sets an ID on one line in a monospace face', () => {
		expect(classes(columnClass({ wrap: 'id' }))).toEqual(['font-mono', 'text-xs', 'whitespace-nowrap']);
	});

	it('aligns a column to the end', () => {
		expect(classes(columnClass({ align: 'end' }))).toEqual(['text-right', 'whitespace-nowrap']);
		expect(classes(columnClass({ align: 'start', wrap: 'words' }))).toEqual(['whitespace-normal']);
	});
});

describe('WrappedText', () => {
	it('bounds wrapping text, a name to a narrower width', () => {
		const { container } = render(
			<>
				<WrappedText>A long reason</WrappedText>
				<WrappedText narrow>A long name</WrappedText>
			</>,
		);
		const [prose, name] = [...container.children];
		expect(classes(prose.className)).toEqual(['break-words', 'max-w-md', 'min-w-48', 'whitespace-normal']);
		expect(classes(name.className)).toEqual(['break-words', 'max-w-64', 'min-w-32', 'whitespace-normal']);
	});
});

describe('ReadableTable', () => {
	it('names the region and the table by a caption from `label`', () => {
		render(<ReadableTable label="Clusters in this upgrade">{rows}</ReadableTable>);

		expect(screen.getByRole('region', { name: 'Clusters in this upgrade' })).toBeTruthy();
		expect(screen.getByRole('table', { name: 'Clusters in this upgrade' })).toBeTruthy();
	});

	it('names the region and the table by an element on the page, with no caption of its own', () => {
		render(
			<>
				<h2 id="heading">Organizations</h2>
				<ReadableTable aria-labelledby="heading">{rows}</ReadableTable>
			</>,
		);

		expect(screen.getByRole('region', { name: 'Organizations' })).toBeTruthy();
		expect(screen.getByRole('table', { name: 'Organizations' })).toBeTruthy();
		expect(document.querySelector('caption')).toBeNull();
	});

	it('pads header cells and body cells', () => {
		render(<ReadableTable label="Clusters">{rows}</ReadableTable>);

		expect(classes(screen.getByRole('table').className)).toEqual(classes(
			'w-full caption-bottom text-sm [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:px-3 [&_th]:py-2',
		));
	});

	it('is a keyboard stop only while it scrolls sideways', () => {
		const observed: Array<() => void> = [];
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					observed.push(callback);
				}
				observe() {}
				disconnect() {}
			},
		);
		render(<ReadableTable label="Clusters">{rows}</ReadableTable>);
		const region = screen.getByRole('region', { name: 'Clusters' });
		// Until a size is read, it may overflow.
		expect(region.tabIndex).toBe(0);

		const measure = (scrollWidth: number, clientWidth: number) => {
			Object.defineProperty(region, 'scrollWidth', { configurable: true, value: scrollWidth });
			Object.defineProperty(region, 'clientWidth', { configurable: true, value: clientWidth });
			act(() => observed.forEach((callback) => callback()));
		};
		measure(600, 600);
		expect(region.hasAttribute('tabindex')).toBe(false);
		measure(900, 600);
		expect(region.tabIndex).toBe(0);
	});
});
