/**
 * @vitest-environment jsdom
 */
import { NotificationBell } from '@/components/NotificationBell';
import { forgetActivities, startActivity } from '@/lib/activity/activityStore';
import { queryClient } from '@/react-query/queryClient';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Fixtures the mocked query serves. `vi.hoisted` so they exist when the hoisted vi.mock factory runs.
const { NOTIFICATIONS } = vi.hoisted(() => {
	const now = Date.now();
	return {
		NOTIFICATIONS: [
			{
				id: 'sta-critical',
				type: 'error',
				message: 'Investigating an outage',
				url: 'https://status.harper.io',
				startAt: null,
				endAt: null,
			},
			{ id: 'sta-info', type: 'info', message: 'New feature shipped', startAt: null, endAt: null },
			// Ended yesterday — the real active-window filter must exclude it.
			{
				id: 'sta-expired',
				type: 'warning',
				message: 'Old maintenance',
				startAt: new Date(now - 2 * 86_400_000).toISOString(),
				endAt: new Date(now - 86_400_000).toISOString(),
			},
		],
	};
});

// Mock ONLY the query (per review) — everything the bell actually computes (active-window filter,
// unread count, acked-first + severity sort, ack store) runs for real against a seeded cache.
vi.mock('@/features/notifications/queries', () => ({
	systemStatusQueryKey: ['system-status'],
	getSystemStatusQueryOptions: () => ({
		queryKey: ['system-status'],
		queryFn: () => Promise.resolve(NOTIFICATIONS),
		initialData: NOTIFICATIONS,
		staleTime: Infinity,
	}),
}));

// Only routing is stubbed (no RouterProvider in this unit test).
vi.mock('@tanstack/react-router', () => ({
	Link: ({ children, to }: { children?: ReactNode; to?: string }) => <a href={to}>{children}</a>,
}));

function renderBell() {
	return render(
		<QueryClientProvider client={queryClient}>
			<NotificationBell />
		</QueryClientProvider>,
	);
}

// Radix's menu relies on DOM APIs jsdom doesn't implement.
beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

beforeEach(() => {
	localStorage.clear();
	queryClient.clear();
});
afterEach(() => {
	cleanup();
	forgetActivities();
	queryClient.clear();
	localStorage.clear();
});

function openMenu() {
	fireEvent.pointerDown(screen.getByRole('button', { name: /notifications/i }), { button: 0, ctrlKey: false });
}

describe('NotificationBell', () => {
	it('counts failed and unknown work with the notices, and lists all of it', () => {
		startActivity({ title: 'Importing into dev.Dog' }).fail();
		startActivity({ title: 'Exporting dev.Dog' }).succeed();
		startActivity({ title: 'Restarting Production' });
		renderBell();

		expect(screen.getByRole('button', { name: 'Notifications (3 not dismissed, 1 in progress)' })).toBeTruthy();
		openMenu();
		expect(screen.getAllByRole('listitem')).toHaveLength(5);
	});

	it('shows work in the card until the list is open, and not again once its result was in the list', () => {
		startActivity({ title: 'Importing into dev.Dog' }).fail();
		renderBell();
		const hide = screen.getByRole('button', { name: 'Hide: Importing into dev.Dog' });
		hide.focus();
		fireEvent.keyDown(hide, { key: 'Escape' });
		expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Notifications/ }));

		act(() => startActivity({ title: 'Exporting dev.Dog' }).fail());
		fireEvent.click(screen.getByRole('button', { name: 'Details' }));
		expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeTruthy();
		expect(screen.queryByRole('group', { name: 'Latest activity', hidden: true })).toBeNull();
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.queryByRole('group', { name: 'Latest activity', hidden: true })).toBeNull();
	});

	it('lists every failure, however many there are and however much is newer, but not all that went well', () => {
		for (let i = 1; i <= 6; i++) {
			startActivity({ title: `failed ${i}` }).fail();
		}
		for (let i = 1; i <= 6; i++) {
			startActivity({ title: `done ${i}` }).succeed();
		}
		renderBell();
		fireEvent.click(screen.getByRole('button', { name: 'Details and 11 more' }));
		const list = screen.getByRole('group', { name: 'Activity' });
		expect(within(list).getAllByRole('listitem').map((row) => row.querySelector('p')?.textContent)).toEqual(
			[6, 5, 4, 3, 2, 1].map((i) => `failed ${i} · Failed`),
		);

		expect(screen.getByRole('link', { name: 'See all 12 in Activity' })).toBeTruthy();

		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(screen.getByRole('button', { name: 'Hide: done 6' })).toBeTruthy();
	});

	it('keeps running work and its Cancel in the list, however much is newer', () => {
		startActivity({ title: 'Restarting Production', onCancel: () => {} });
		for (let i = 1; i <= 6; i++) {
			startActivity({ title: `failed ${i}` }).fail();
			startActivity({ title: `done ${i}` }).succeed();
		}
		renderBell();
		openMenu();
		const rows = within(screen.getByRole('group', { name: 'Activity' })).getAllByRole('listitem');
		expect(rows).toHaveLength(7);
		expect(within(rows[6]).getByRole('button', { name: 'Cancel: Restarting Production' })).toBeTruthy();
	});

	it('counts only active, un-acked notifications (excludes the expired one)', () => {
		renderBell();
		// 3 fixtures, but the expired notice is filtered out by the real active-window check → 2 unread.
		expect(screen.getByRole('button', { name: /notifications \(2 not dismissed\)/i })).toBeTruthy();
	});

	it('drops an acknowledged notification from the unread count', () => {
		localStorage.setItem('AckedNotificationIds', JSON.stringify(['sta-info']));
		renderBell();
		expect(screen.getByRole('button', { name: /notifications \(1 not dismissed\)/i })).toBeTruthy();
	});

	it('lists active notices, excludes expired, and orders un-acked before acked', () => {
		// Ack the critical one so the acked-first branch beats severity ordering.
		localStorage.setItem('AckedNotificationIds', JSON.stringify(['sta-critical']));
		renderBell();
		openMenu();

		expect(screen.getByText('Investigating an outage')).toBeTruthy();
		expect(screen.getByText('New feature shipped')).toBeTruthy();
		expect(screen.queryByText('Old maintenance')).toBeNull();
		expect(screen.getByText(/view all notifications/i)).toBeTruthy();

		const rows = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
		const infoIdx = rows.findIndex((t) => t.includes('New feature shipped'));
		const criticalIdx = rows.findIndex((t) => t.includes('Investigating an outage'));
		// Un-acked info sorts ahead of the acked critical, even though critical is more severe.
		expect(infoIdx).toBeLessThan(criticalIdx);
	});
});
