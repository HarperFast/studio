/** @vitest-environment jsdom */
import { ActivityAnnouncer } from '@/components/activity/ActivityAnnouncer';
import { ActivityBell } from '@/components/activity/ActivityBell';
import { ActivitySection } from '@/components/activity/ActivitySection';
import {
	dismissActivity,
	forgetActivities,
	getActivities,
	getActivitySummary,
	restoreActivities,
	startActivity,
} from '@/lib/activity/activityStore';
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
	// jsdom lays nothing out, so it reports no boxes for anything.
	vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function(this: Element) {
		return (this.closest('[data-not-showing]') ? [] : [{}]) as unknown as DOMRectList;
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	cleanup();
	act(() => forgetActivities());
	sessionStorage.clear();
	vi.useRealTimers();
});

describe('the buttons on a row', () => {
	it('keeps focus in the list when a row is dismissed, even the last one', async () => {
		await renderAt(CONFIG, <ActivitySection />);
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		const dismiss = screen.getByRole('button', { name: 'Dismiss: Restarting Production' });
		dismiss.focus();

		fireEvent.click(dismiss);

		expect(shown()).toEqual([]);
		expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Activity list' }));
	});

	it('moves focus from Cancel to the row, not to Dismiss, when the work ends', async () => {
		await renderAt(CONFIG, <ActivitySection />);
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
				<ActivitySection />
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

describe('ActivityCard', () => {
	function card() {
		return screen.queryByRole('group', { name: 'Latest activity' });
	}
	function cardTitle() {
		return card()?.querySelector('p')?.textContent;
	}
	const button = (name: string | RegExp) => screen.getByRole('button', { name });
	const seconds = (count: number) => act(() => void vi.advanceTimersByTime(count * 1_000));

	async function mount(beside?: ReactNode) {
		const rendered = await renderAt(
			CONFIG,
			<>
				<ActivityBell />
				{beside}
			</>,
		);
		vi.useFakeTimers();
		return rendered;
	}

	it('comes out when work starts, and stays out on every page while it runs', async () => {
		const { goTo } = await mount();
		expect(card()).toBeNull();

		act(() => {
			startActivity({ title: 'Restarting Production' }).update({
				detail: 'Restarting instance 2 of 4.',
				progress: { done: 1, total: 4 },
			});
		});
		expect(cardTitle()).toBe('Restarting Production · In progress');
		expect(within(card()!).getByText('Restarting instance 2 of 4.')).toBeTruthy();
		expect(within(card()!).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');

		await goTo('/org/clu/ins/logs');
		seconds(600);
		expect(cardTitle()).toBe('Restarting Production · In progress');
	});

	it('stays away once hidden, until that work ends', async () => {
		await mount();
		let restart: ReturnType<typeof startActivity>;
		act(() => {
			restart = startActivity({ title: 'Restarting Production' });
		});

		fireEvent.click(button('Hide: Restarting Production'));
		expect(card()).toBeNull();
		act(() => restart.update({ detail: 'Restarting instance 2 of 4.' }));
		expect(card()).toBeNull();
		expect(getActivities()).toHaveLength(1);

		act(() => restart.fail({ serverMessage: 'Not allowed' }));
		expect(cardTitle()).toBe('Restarting Production · Failed');
		expect(within(card()!).getByText('Not allowed')).toBeTruthy();
	});

	it.each(['succeed', 'cancelled'] as const)(
		'leaves by itself after work that %s, but keeps the entry',
		async (end) => {
			await mount();
			act(() => startActivity({ title: 'Restarting Production' })[end]());
			seconds(5);
			expect(card()).toBeTruthy();
			seconds(1);
			expect(card()).toBeNull();
			expect(getActivities()).toHaveLength(1);
		},
	);

	it.each(['fail', 'unknown'] as const)(
		'stays after work that ended in %s until hidden, and still counts',
		async (end) => {
			await mount();
			act(() => startActivity({ title: 'Restarting Production' })[end]());
			seconds(600);
			expect(card()).toBeTruthy();

			fireEvent.click(button('Hide: Restarting Production'));

			expect(card()).toBeNull();
			expect(getActivitySummary().needsAttention).toBe(1);
		},
	);

	it('waits while the pointer is on it, then gives the full time again', async () => {
		await mount();
		act(() => startActivity({ title: 'Restarting Production' }).succeed());
		seconds(4);
		fireEvent.pointerEnter(card()!);
		seconds(60);
		expect(card()).toBeTruthy();
		fireEvent.pointerLeave(card()!);
		seconds(5);
		expect(card()).toBeTruthy();
		seconds(1);
		expect(card()).toBeNull();
	});

	it('waits while focus is in it, then gives the full time again', async () => {
		await mount(<input aria-label="Name" />);
		act(() => startActivity({ title: 'Restarting Production' }).succeed());
		seconds(4);
		button('Hide: Restarting Production').focus();
		seconds(60);
		expect(card()).toBeTruthy();
		screen.getByLabelText('Name').focus();
		seconds(5);
		expect(card()).toBeTruthy();
		seconds(1);
		expect(card()).toBeNull();
	});

	it.each([
		['the tab is in the background', () => vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)],
		['a dialog covers it', () => {
			const app = card()!.parentElement!.parentElement!;
			app.setAttribute('aria-hidden', 'true');
			return { mockRestore: () => app.removeAttribute('aria-hidden') };
		}],
		['its navbar is the one not showing', () => {
			const app = card()!.parentElement!.parentElement!;
			app.setAttribute('data-not-showing', '');
			return { mockRestore: () => app.removeAttribute('data-not-showing') };
		}],
	])('does not count time in which %s', async (_, cover) => {
		await mount();
		act(() => startActivity({ title: 'Restarting Production' }).succeed());
		const covered = cover();
		seconds(60);
		covered.mockRestore();
		expect(card()).toBeTruthy();
		seconds(6);
		expect(card()).toBeNull();
	});

	it('is not put away by the navbar that is not showing while the pointer is on it', async () => {
		await mount(
			<div data-not-showing="">
				<ActivityBell />
			</div>,
		);
		act(() => startActivity({ title: 'Restarting Production' }).succeed());
		const [visible, other] = screen.getAllByRole('group', { name: 'Latest activity' });
		expect(other.closest('[data-not-showing]')).toBeTruthy();
		fireEvent.pointerEnter(visible);
		seconds(60);
		expect(visible.isConnected).toBe(true);
		fireEvent.pointerLeave(visible);
		seconds(6);
		expect(screen.queryAllByRole('group', { name: 'Latest activity' })).toEqual([]);
	});

	it('shows one of several, results that need attention first, and says how many more there are', async () => {
		await mount();
		act(() => {
			startActivity({ title: 'unknown' }).unknown();
			startActivity({ title: 'done' }).succeed();
			startActivity({ title: 'running' });
		});
		expect(cardTitle()).toBe('unknown · Outcome unknown');
		expect(button('Details and 2 more')).toBeTruthy();

		fireEvent.click(button('Hide: unknown'));
		expect(cardTitle()).toBe('done · Done');
		expect(button('1 more')).toBeTruthy();

		seconds(6);
		expect(cardTitle()).toBe('running · In progress');
		expect(screen.queryByRole('button', { name: /more/ })).toBeNull();
	});

	it('gives way to the list, which counts as having seen the results but not the work in progress', async () => {
		await mount();
		act(() => {
			startActivity({ title: 'running' });
			startActivity({ title: 'failed' }).fail();
		});

		fireEvent.click(button('Details and 1 more'));
		const list = screen.getByRole('dialog', { name: 'Activity' });
		expect(within(list).getAllByRole('listitem')).toHaveLength(2);
		expect(screen.queryByRole('group', { name: 'Latest activity', hidden: true })).toBeNull();

		act(() => startActivity({ title: 'failed while the list is open' }).fail());
		fireEvent.keyDown(list, { key: 'Escape' });
		await act(async () => void vi.advanceTimersByTime(1_000));
		expect(cardTitle()).toBe('running · In progress');
		expect(getActivitySummary().needsAttention).toBe(2);
	});

	it('shows what a reload left unknown until it is hidden, and not after the next reload', async () => {
		const reload = () =>
			act(() => {
				const stored = sessionStorage.getItem('Activity')!;
				forgetActivities();
				sessionStorage.setItem('Activity', stored);
				restoreActivities('user-1');
			});
		await mount();
		act(() => {
			restoreActivities('user-1');
			startActivity({ title: 'Restarting Production' });
		});
		fireEvent.click(button('Hide: Restarting Production'));

		reload();
		expect(cardTitle()).toBe('Restarting Production · Outcome unknown');
		fireEvent.click(button('Hide: Restarting Production'));

		reload();
		expect(getActivities()).toHaveLength(1);
		expect(card()).toBeNull();
	});

	it('takes no focus when it comes out, comes right after the bell, and is not a live region', async () => {
		await mount(<input aria-label="Name" />);
		screen.getByLabelText('Name').focus();
		act(() => {
			startActivity({ title: 'Restarting Production', onCancel: () => {} });
		});
		expect(document.activeElement).toBe(screen.getByLabelText('Name'));
		expect(screen.getAllByRole('button').map((element) => element.getAttribute('aria-label'))).toEqual([
			'Activity (1 in progress)',
			'Cancel: Restarting Production',
			'Hide: Restarting Production',
		]);
		expect(card()!.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
		expect(card()!.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
	});

	it('is hidden by Escape only from inside, which gives focus back to the bell', async () => {
		await mount(<input aria-label="Name" />);
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		const name = screen.getByLabelText('Name');
		name.focus();
		fireEvent.keyDown(name, { key: 'Escape' });
		expect(card()).toBeTruthy();

		const hide = button('Hide: Restarting Production');
		hide.focus();
		fireEvent.keyDown(hide, { key: 'Escape' });

		expect(card()).toBeNull();
		expect(document.activeElement).toBe(button('Activity (1 not dismissed)'));
	});

	it('leaves focus alone when it is hidden with a pointer from elsewhere', async () => {
		await mount(<input aria-label="Name" />);
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		screen.getByLabelText('Name').focus();
		fireEvent.click(button('Hide: Restarting Production'));
		expect(document.activeElement).toBe(screen.getByLabelText('Name'));
	});

	it.each(['Cancel', 'Hide'])(
		'moves focus from %s to the card, never to the same button of newer work',
		async (name) => {
			await mount();
			const cancelFirst = vi.fn();
			const cancelSecond = vi.fn();
			act(() => {
				startActivity({ title: 'first', onCancel: cancelFirst });
			});
			button(`${name}: first`).focus();

			act(() => {
				startActivity({ title: 'second', onCancel: cancelSecond });
			});
			expect(cardTitle()).toBe('second · In progress');
			expect(document.activeElement).toBe(card());

			button('Cancel: second').focus();
			fireEvent.click(button('Cancel: second'));
			expect(cancelSecond).toHaveBeenCalledTimes(1);
			expect(cancelFirst).not.toHaveBeenCalled();
		},
	);

	it.each(['the same work', 'other work'])('moves focus from Hide to the card when %s fails', async (which) => {
		await mount();
		let other: ReturnType<typeof startActivity>;
		let shown: ReturnType<typeof startActivity>;
		act(() => {
			other = startActivity({ title: 'other' });
			shown = startActivity({ title: 'shown' });
		});
		button('Hide: shown').focus();
		act(() => shown.update({ detail: 'Restarting instance 2 of 4.' }));
		expect(document.activeElement).toBe(button('Hide: shown'));

		act(() => (which === 'other work' ? other : shown).fail());

		expect(cardTitle()).toMatch(/Failed$/);
		expect(document.activeElement).toBe(card());
	});

	it('moves focus from the button for the others to the card when they are gone', async () => {
		await mount();
		let first: ReturnType<typeof startActivity>;
		act(() => {
			first = startActivity({ title: 'first' });
			startActivity({ title: 'second' });
		});
		button('1 more').focus();
		act(() => {
			first.cancelled();
			dismissActivity(getActivities()[1].id);
		});
		expect(cardTitle()).toBe('second · In progress');
		expect(document.activeElement).toBe(card());
	});

	it('goes when the person signs out', async () => {
		await mount();
		act(() => startActivity({ title: 'Restarting Production' }).fail());
		act(() => forgetActivities());
		expect(card()).toBeNull();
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
			expect.stringContaining('Restarting Production: Outcome unknown. Check before you try again.'),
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
