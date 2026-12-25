/** @vitest-environment jsdom */
import { ActivityAnnouncer } from '@/components/activity/ActivityAnnouncer';
import { ActivityBell } from '@/components/activity/ActivityBell';
import { ActivitySection } from '@/components/activity/ActivitySection';
import { ActivityStrip } from '@/components/activity/ActivityStrip';
import { forgetActivities, getActivities, restoreActivities, startActivity } from '@/lib/activity/activityStore';
import { createHashHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const CONFIG = '/org/clu/ins/config';

async function renderAt(page: string, ui: ReactNode) {
	window.location.hash = `#${page}`;
	const router = createRouter({
		routeTree: createRootRoute({ component: () => ui, notFoundComponent: () => ui }),
		history: createHashHistory(),
	});
	await act(async () => {
		render(<RouterProvider router={router} />);
		await router.load();
	});
	return { goTo: (to: string) => act(() => router.navigate({ to: to as never })) };
}

function shown() {
	return screen.queryAllByRole('listitem').map((row) => row.querySelector('p')?.textContent);
}

/** Radix's menu relies on DOM APIs jsdom doesn't implement. */
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	sessionStorage.clear();
});

afterEach(() => {
	cleanup();
	act(() => forgetActivities());
	sessionStorage.clear();
	vi.useRealTimers();
});

describe('ActivityStrip', () => {
	it('shows how work started on this page is going, and how it ended', async () => {
		await renderAt(CONFIG, <ActivityStrip />);
		expect(shown()).toEqual([]);

		let restart: ReturnType<typeof startActivity>;
		act(() => {
			restart = startActivity({ title: 'Restarting Production' });
			restart.update({ detail: 'Restarting instance 2 of 4.', progress: { done: 1, total: 4 } });
		});
		expect(shown()).toEqual(['Restarting Production · In progress']);
		expect(screen.getByText('Restarting instance 2 of 4.')).toBeTruthy();
		const bar = screen.getByRole('progressbar', { name: 'Restarting Production' });
		expect(bar.getAttribute('aria-valuenow')).toBe('25');

		act(() => restart.fail({ serverMessage: 'Not allowed' }));
		expect(shown()).toEqual(['Restarting Production · Failed']);
		expect(screen.getByText('Not allowed')).toBeTruthy();
		expect(screen.queryByRole('progressbar')).toBeNull();
	});

	it('follows the person to another page only with an unknown outcome', async () => {
		const { goTo } = await renderAt(CONFIG, <ActivityStrip />);
		act(() => {
			startActivity({ title: 'running' });
			startActivity({ title: 'failed' }).fail();
			startActivity({ title: 'unknown' }).unknown();
		});
		expect(shown()).toHaveLength(3);

		await goTo('/org/clu/ins/logs');
		expect(shown()).toEqual(['unknown · Outcome unknown']);
		expect(screen.getByRole('link', { name: 'Go to page: unknown' }).getAttribute('href')).toBe(
			`#${CONFIG}`,
		);

		await goTo(CONFIG);
		expect(shown()).toHaveLength(3);
		expect(screen.queryByRole('link')).toBeNull();
	});

	it('shows only the latest success, and not one from long before this visit', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { goTo } = await renderAt(CONFIG, <ActivityStrip />);
		act(() => startActivity({ title: 'first' }).succeed());
		vi.setSystemTime(Date.now() + 1_000);
		act(() => startActivity({ title: 'second' }).succeed());
		expect(shown()).toEqual(['second · Done']);

		await goTo('/org/clu/ins/logs');
		vi.setSystemTime(Date.now() + 120_000);
		await goTo(CONFIG);
		expect(shown()).toEqual([]);
		expect(getActivities()).toHaveLength(2);
	});

	it('shows the newer of two successes that ended together', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		await renderAt(CONFIG, <ActivityStrip />);
		act(() => {
			startActivity({ title: 'first' }).succeed();
			startActivity({ title: 'second' }).succeed();
		});
		expect(shown()).toEqual(['second · Done']);
	});

	it('shows a success on the page it led to, however long the list of tables took', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const table = '/org/clu/ins/databases/dev/Dog%20breeds';
		const { goTo } = await renderAt('/org/clu/ins/databases', <ActivityStrip />);
		act(() => startActivity({ title: 'Importing into dev.Dog breeds' }).succeed({ page: table }));
		expect(shown()).toEqual([]);
		vi.setSystemTime(Date.now() + 60_000);

		await goTo('/org/clu/ins/databases/dev/Dog breeds');

		expect(window.location.hash).toBe(`#${table}`);
		expect(shown()).toEqual(['Importing into dev.Dog breeds · Done']);
	});
});

describe('the buttons on a row', () => {
	it('keeps focus in the list when a row is dismissed, even the last one', async () => {
		await renderAt(CONFIG, <ActivityStrip />);
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		const dismiss = screen.getByRole('button', { name: 'Dismiss: Restarting Production' });
		dismiss.focus();

		fireEvent.click(dismiss);

		expect(shown()).toEqual([]);
		expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Activity on this page' }));
	});

	it('moves focus from Cancel to the row, not to Dismiss, when the work ends', async () => {
		await renderAt(CONFIG, <ActivityStrip />);
		const onCancel = vi.fn();
		let restart: ReturnType<typeof startActivity>;
		act(() => {
			restart = startActivity({ title: 'Restarting Production', onCancel });
		});
		const cancel = screen.getByRole('button', { name: 'Cancel: Restarting Production' });
		cancel.focus();
		fireEvent.click(cancel);

		const cancelling = screen.getByRole('button', { name: 'Cancelling: Restarting Production' });
		expect(cancelling.getAttribute('aria-disabled')).toBe('true');
		expect(document.activeElement).toBe(cancelling);
		fireEvent.click(cancelling);
		expect(onCancel).toHaveBeenCalledTimes(1);

		act(() => restart.cancelled());
		expect(document.activeElement).toBe(screen.getByRole('listitem'));
	});

	it('leaves focus alone when the work ends while focus is elsewhere', async () => {
		await renderAt(
			CONFIG,
			<>
				<ActivityStrip />
				<input aria-label="Name" />
			</>,
		);
		let restart: ReturnType<typeof startActivity>;
		act(() => {
			restart = startActivity({ title: 'Restarting Production', onCancel: () => {} });
		});
		screen.getByLabelText('Name').focus();

		act(() => restart.succeed());

		expect(document.activeElement).toBe(screen.getByLabelText('Name'));
	});
});

describe('ActivitySection', () => {
	it('is not there until something was started, then links each row to its page', async () => {
		await renderAt('/notifications', <ActivitySection />);
		expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull();

		window.location.hash = `#${CONFIG}`;
		act(() => startActivity({ title: 'Restarting Production' }).fail());

		expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy();
		const link = screen.getByRole('link', { name: 'Go to page: Restarting Production' });
		expect(link.getAttribute('href')).toBe(`#${CONFIG}`);
	});

	it('clears what is finished but keeps unknown outcomes, and keeps focus in the section', async () => {
		await renderAt('/notifications', <ActivitySection />);
		act(() => {
			startActivity({ title: 'failed' }).fail();
			startActivity({ title: 'unknown' }).unknown();
		});
		const clear = screen.getByRole('button', { name: 'Clear finished' });
		clear.focus();

		fireEvent.click(clear);

		expect(shown()).toEqual(['unknown · Outcome unknown']);
		expect(screen.queryByRole('button', { name: 'Clear finished' })).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Activity' }));
	});
});

describe('ActivityBell', () => {
	async function openBell(name: string) {
		await act(async () => {
			fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
		});
		return screen.getByRole('dialog', { name: 'Activity' });
	}

	it('names what is running and what needs attention, and lists everything', async () => {
		await renderAt(CONFIG, <ActivityBell />);
		expect(screen.getByRole('button', { name: 'Activity' })).toBeTruthy();
		act(() => {
			startActivity({ title: 'Restarting Harper' });
			startActivity({ title: 'Importing into dev.Dog' }).fail();
		});

		const panel = await openBell('Activity (1 not dismissed, 1 in progress)');

		expect(within(panel).getAllByRole('listitem')).toHaveLength(2);
	});

	it('lets Tab through, which a menu keeps for itself', async () => {
		await renderAt(CONFIG, <ActivityBell />);
		act(() => startActivity({ title: 'Importing into dev.Dog' }).fail());
		const panel = await openBell('Activity (1 not dismissed)');
		const dismiss = within(panel).getByRole('button', { name: 'Dismiss: Importing into dev.Dog' });

		expect(fireEvent.keyDown(dismiss, { key: 'Tab' })).toBe(true);
	});
});

describe('ActivityAnnouncer', () => {
	function regions() {
		const [polite, assertive] = ['polite', 'assertive'].map((live) =>
			Array.from(document.querySelectorAll(`[aria-live="${live}"] p`), (line) => line.textContent)
		);
		return { polite, assertive };
	}

	beforeEach(() => {
		vi.useFakeTimers();
	});

	function mount() {
		render(<ActivityAnnouncer owner="user-1" />);
		act(() => void vi.advanceTimersByTime(1_000));
	}

	it('says progress politely and a failure at once, then takes both away', () => {
		mount();
		act(() => {
			const restart = startActivity({ title: 'Restarting Production' });
			restart.update({ detail: 'Restarting instance 1 of 3.' });
			restart.fail({ detail: 'Only 1 of 3 restarted.' });
		});

		expect(regions()).toEqual({
			polite: ['Restarting Production: In progress.', 'Restarting Production: Restarting instance 1 of 3.'],
			assertive: ['Restarting Production: Failed. Only 1 of 3 restarted.'],
		});
		act(() => void vi.advanceTimersByTime(10_000));
		expect(regions()).toEqual({ polite: [], assertive: [] });
	});

	it('keeps only the newest step of a burst', () => {
		mount();
		act(() => {
			const restart = startActivity({ title: 'Restarting Production' });
			for (let i = 1; i <= 500; i++) {
				restart.update({ detail: `Step ${i}` });
			}
		});
		expect(regions().polite).toEqual(['Restarting Production: In progress.', 'Restarting Production: Step 500.']);
		expect(vi.getTimerCount()).toBe(2);
	});

	it('waits for the page to settle before it says what a reload left unknown', () => {
		sessionStorage.setItem(
			'Activity',
			JSON.stringify({
				owner: 'user-1',
				entries: [{ id: 'a', title: 'Restarting Production', state: 'running', startedAt: 1, page: CONFIG }],
			}),
		);
		render(<ActivityAnnouncer owner="user-1" />);
		expect(getActivities()).toHaveLength(1);
		act(() => void vi.advanceTimersByTime(900));
		expect(regions().assertive).toEqual([]);

		act(() => void vi.advanceTimersByTime(100));

		expect(regions().assertive).toEqual([
			expect.stringContaining('Restarting Production: Outcome unknown. Studio stopped following this'),
		]);
	});

	it('falls silent when the person signs out', () => {
		mount();
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		act(() => forgetActivities());
		expect(regions()).toEqual({ polite: [], assertive: [] });
		expect(vi.getTimerCount()).toBe(0);
		act(() => restoreActivities('user-2'));
		expect(regions()).toEqual({ polite: [], assertive: [] });
	});
});
