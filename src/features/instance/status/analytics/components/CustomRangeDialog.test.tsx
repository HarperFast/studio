// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomRangeDialog } from './CustomRangeDialog';

const NOW = new Date(2026, 11, 24, 12, 0);
const at = (value: string) => Date.parse(value);

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

function open(initialRange = { startTime: at('2026-12-24T11:00:30'), endTime: at('2026-12-24T12:00:30') }) {
	const onApply = vi.fn();
	const onOpenChange = vi.fn();
	render(
		<CustomRangeDialog
			open
			onOpenChange={onOpenChange}
			initialRange={initialRange}
			onApply={onApply}
			returnFocusRef={{ current: null }}
		/>,
	);
	return { onApply, onOpenChange };
}

const start = () => screen.getByLabelText<HTMLInputElement>('Start (local time)');
const end = () => screen.getByLabelText<HTMLInputElement>('End (local time)');

async function submit(values: { start?: string; end?: string }) {
	if (values.start !== undefined) { fireEvent.change(start(), { target: { value: values.start } }); }
	if (values.end !== undefined) { fireEvent.change(end(), { target: { value: values.end } }); }
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Show range' }));
	});
}

describe('CustomRangeDialog', () => {
	it('starts from the range on screen, to the minute, and names the time zone', () => {
		open();
		expect(start().value).toBe('2026-12-24T11:00');
		expect(end().value).toBe('2026-12-24T12:00');
		expect(screen.getByRole('dialog').textContent).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
	});

	it('hands over the picked local times and closes', async () => {
		const { onApply, onOpenChange } = open();
		await submit({ start: '2026-12-22T14:00', end: '2026-12-22T16:00' });
		expect(onApply).toHaveBeenCalledWith({
			startTime: at('2026-12-22T14:00'),
			endTime: at('2026-12-22T16:00'),
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('accepts the last 30 days as it finds them', async () => {
		const { onApply } = open({ startTime: NOW.getTime() - 30 * 24 * 3_600_000, endTime: NOW.getTime() });
		await submit({});
		expect(onApply).toHaveBeenCalled();
	});

	it('accepts a range that is still running', async () => {
		const { onApply } = open();
		await submit({ start: '2026-12-24T09:00', end: '2026-12-24T17:00' });
		expect(onApply).toHaveBeenCalled();
	});

	it.each([
		['an empty start', { start: '' }, start, 'Enter a start date and time.'],
		['an empty end', { end: '' }, end, 'Enter an end date and time.'],
		[
			'a start still to come',
			{ start: '2026-12-25T09:00', end: '2026-12-25T10:00' },
			start,
			'The start has to be in the past.',
		],
		[
			'an end at the start',
			{ start: '2026-12-22T14:00', end: '2026-12-22T14:00' },
			end,
			'The end has to be after the start.',
		],
		[
			'over 30 days',
			{ start: '2026-11-20T00:00', end: '2026-12-22T00:00' },
			end,
			'Pick an end within 30 days of the start.',
		],
		['a year mistyped in both', { start: '0226-12-22T14:00', end: '0226-12-22T16:00' }, start, 'Check the year.'],
	])('refuses %s and says so on the field', async (_name, values, field, message) => {
		const { onApply, onOpenChange } = open();
		await submit(values);
		expect(field().getAttribute('aria-invalid')).toBe('true');
		expect(document.getElementById(field().getAttribute('aria-describedby')!.split(' ').at(-1)!)?.textContent)
			.toBe(message);
		expect(onApply).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});
