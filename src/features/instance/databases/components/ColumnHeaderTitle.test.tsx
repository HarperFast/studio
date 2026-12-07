/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ColumnHeaderTitle } from './ColumnHeaderTitle';

afterEach(cleanup);

describe('ColumnHeaderTitle', () => {
	it('shows the name, and its type and notes once it has focus', () => {
		render(<ColumnHeaderTitle info={{ name: 'tags', type: '[String]', notes: ['Not indexed: no sort'] }} />);
		const title = screen.getByText('tags');
		expect(screen.queryByText('Not indexed: no sort')).toBeNull();
		fireEvent.focus(title);
		expect(screen.getAllByText(': [String]').length).toBeGreaterThan(0);
		expect(screen.getAllByText('Not indexed: no sort').length).toBeGreaterThan(0);
	});
});
