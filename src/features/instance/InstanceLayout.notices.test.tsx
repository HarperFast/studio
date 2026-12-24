/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useAuth', () => ({ useInstanceAuth: () => ({ isLoading: false, user: { username: 'admin' } }) }));
vi.mock('@/hooks/usePermissions', () => ({ useChatPermission: () => false }));
vi.mock('@/features/instance/InstanceNavBar', () => ({ InstanceNavBar: () => null }));
vi.mock('@/features/restart/RestartingNotice', () => ({ RestartingNotice: () => null }));
vi.mock('./extensions/prototype/PrototypePanel', () => ({ PrototypePanel: () => null }));
vi.mock('@/features/cluster/components/ClusterExpiryStrip', () => ({
	ClusterExpiryStrip: () => <div role="status">Complimentary plan ends in 2 days</div>,
}));
vi.mock('@tanstack/react-router', () => ({
	Outlet: () => <main>page</main>,
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
}));

import { InstanceLayout, NOTICES_HEIGHT_VAR } from './InstanceLayout';

// jsdom does no layout, and the global ResizeObserver stub never calls back; drive both by hand.
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
let height = 0;
const callbacks: Array<() => void> = [];

beforeEach(() => {
	callbacks.length = 0;
	Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => height });
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(callback: () => void) {
				callbacks.push(callback);
			}
			observe() {}
			disconnect() {}
		},
	);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	if (offsetHeight) { Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight); }
});

const published = () => document.documentElement.style.getPropertyValue(NOTICES_HEIGHT_VAR);

// The Applications editor is fixed under the sub-nav, so it clears the expiry strip only by this height.
describe('InstanceLayout notices', () => {
	it('publishes their height for the fixed pages below, follows it, and withdraws it on leaving', () => {
		height = 37;
		const { unmount } = render(<InstanceLayout />);
		expect(published()).toBe('37px');

		height = 0;
		act(() => callbacks.forEach((callback) => callback()));
		expect(published()).toBe('0px');

		unmount();
		expect(published()).toBe('');
	});
});
