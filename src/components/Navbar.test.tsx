/** @vitest-environment jsdom */
import type { User } from '@/integrations/api/api.patch';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Navbar } from './Navbar';
import navbarSource from './Navbar.tsx?raw';

const auth = vi.hoisted(() => ({ user: null as User | null }));

vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-a' }),
	useNavigate: () => vi.fn(),
	useRouter: () => ({ invalidate: vi.fn() }),
	Link: (
		{ to, children, activeProps: _activeProps, preload, ...props }: {
			to: string;
			children: ReactNode;
			activeProps?: unknown;
			preload?: false;
		},
	) => <a href={to} data-preload={preload === undefined ? undefined : String(preload)} {...props}>{children}</a>,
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

const mobileNav = () => document.getElementById('mobile-menu')!;
const desktopNav = () => document.getElementById('desktop-menu')!;
const openAccountMenu = (layout: HTMLElement) =>
	fireEvent.pointerDown(within(layout).getByRole('button', { name: 'Account menu' }), { button: 0, ctrlKey: false });

describe('Navbar Admin placement', () => {
	it('puts Admin in the desktop bar and leaves it out of that layout’s account menu', () => {
		auth.user = staff;
		render(<Navbar />);
		const admin = within(desktopNav()).getByRole('link', { name: 'Admin' });
		expect(admin.getAttribute('href')).toBe('/admin');
		expect(admin.getAttribute('data-preload')).toBe('false');
		expect(within(desktopNav()).getByRole('link', { name: 'Docs' }).hasAttribute('data-preload')).toBe(false);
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

describe('Navbar labels', () => {
	it('shows each desktop label from xl, with every breakpoint class spelled out where Tailwind can find it', () => {
		auth.user = staff;
		render(<Navbar />);
		const links = within(desktopNav()).getAllByRole('link').filter(link => link.hasAttribute('aria-label'));
		expect(links.map(link => link.getAttribute('aria-label'))).toEqual([
			'Docs',
			'Report an Issue',
			'Discord',
			'Admin',
		]);
		for (const link of links) {
			const [label, spacer] = link.querySelectorAll('span');
			expect(label.textContent).toBe(link.getAttribute('aria-label'));
			expect(label.className).toBe('hidden xl:inline-block');
			expect(spacer.className).toBe('xl:hidden');
			// Quoted, because the same token can sit inside a longer class string elsewhere in the file.
			expect(navbarSource).toContain(`'${label.className}'`);
			expect(navbarSource).toContain(`'${spacer.className}'`);
		}
	});
	it('hides the tooltip from xl, where the label takes over', () => {
		auth.user = staff;
		render(<Navbar />);
		fireEvent.focus(within(desktopNav()).getByRole('link', { name: 'Admin' }));
		const tooltip = document.querySelector('[data-slot="tooltip-content"]');
		expect(tooltip?.className.split(' ')).toContain('xl:hidden');
	});
});
