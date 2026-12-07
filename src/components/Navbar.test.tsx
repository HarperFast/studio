/** @vitest-environment jsdom */
import type { User } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Navbar } from './Navbar';

const auth = vi.hoisted(() => ({ user: null as User | null }));

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-a' }),
	useNavigate: () => vi.fn(),
	useRouter: () => ({ invalidate: vi.fn() }),
	Link: (
		{ to, children, activeProps: _activeProps, ...props }: { to: string; children: ReactNode; activeProps?: unknown },
	) => <a href={to} {...props}>{children}</a>,
}));
vi.mock('@/hooks/useAuth', async importOriginal => ({
	...await importOriginal<typeof import('@/hooks/useAuth')>(),
	useOverallAuth: () => ({ user: auth.user }),
}));
vi.mock(
	'@/features/auth/hooks/useLogout',
	() => ({ useLogoutMutation: () => ({ mutate: vi.fn(), isPending: false }) }),
);
vi.mock('@/features/search/GlobalSearch', () => ({ GlobalSearchTrigger: () => null }));
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => null }));

beforeAll(() => {
	window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => {},
		releasePointerCapture: () => {},
		scrollIntoView: () => {},
	});
});
afterEach(cleanup);

const member = {
	id: 'u-a',
	firstname: 'Alex',
	lastname: 'User',
	email: 'alex@example.test',
	fabricRole: 'least_privileged',
	oauthConfigId: null,
	roles: {},
} as User;
const staff = { ...member, fabricRole: 'fabric_admin', staffPermissions: ['host:read'] } as User;

// Both layouts are in the DOM; CSS picks one by width.
const mobileNav = () => document.getElementById('mobile-menu')!;
const desktopNav = () => document.getElementById('desktop-menu')!;
const openAccountMenu = (layout: HTMLElement) =>
	fireEvent.pointerDown(within(layout).getByRole('button', { name: 'Account menu' }), { button: 0, ctrlKey: false });

describe('Navbar Admin placement', () => {
	it('puts Admin in the desktop bar and leaves it out of that layout’s account menu', () => {
		auth.user = staff;
		render(<Navbar />);
		expect(within(desktopNav()).getByRole('link', { name: 'Admin' }).getAttribute('href')).toBe('/admin');
		openAccountMenu(desktopNav());
		expect(screen.getByRole('menuitem', { name: 'Sign Out' })).toBeTruthy();
		expect(screen.queryByRole('menuitem', { name: 'Admin' })).toBeNull();
	});
	it('keeps Admin in the account menu of the narrow layout, which has no room for it', () => {
		auth.user = staff;
		render(<Navbar />);
		expect(within(mobileNav()).queryByRole('link', { name: 'Admin' })).toBeNull();
		openAccountMenu(mobileNav());
		expect(screen.getByRole('menuitem', { name: 'Admin' }).getAttribute('href')).toBe('/admin');
	});
	it('shows no Admin link to an account without staff permissions', () => {
		auth.user = member;
		render(<Navbar />);
		expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
	});
});
