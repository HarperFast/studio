/** @vitest-environment jsdom */
import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const build = vi.hoisted(() => ({ isLocalStudio: true }));
vi.mock('@/config/constants', () => ({
	get isLocalStudio() {
		return build.isLocalStudio;
	},
}));

import { installLocalStudioOnline } from './installLocalStudioOnline';

/** React Query's own listener, which the install replaces; `onlineManager` is shared by the whole file. */
const browserReport = (onOnline: (online: boolean) => void) => {
	const online = () => onOnline(true);
	const offline = () => onOnline(false);
	window.addEventListener('online', online);
	window.addEventListener('offline', offline);
	return () => {
		window.removeEventListener('online', online);
		window.removeEventListener('offline', offline);
	};
};

function openedFrom(hostname: string) {
	vi.stubGlobal(
		'window',
		new Proxy(window, {
			get: (target, key) => {
				const value: unknown = key === 'location' ? { hostname } : Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		}),
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	onlineManager.setEventListener(browserReport);
	onlineManager.setOnline(true);
	build.isLocalStudio = true;
});

describe('installLocalStudioOnline', () => {
	it.each([
		['local Studio on Harper’s own computer never counts as offline', true, 'localhost', true],
		['local Studio opened from another computer needs the network', true, '192.168.1.20', false],
		['Studio on Fabric, whatever its host', false, 'localhost', false],
	])('%s', (_case, isLocalStudio, hostname, staysOnline) => {
		onlineManager.setEventListener(browserReport);
		build.isLocalStudio = isLocalStudio;
		openedFrom(hostname);

		installLocalStudioOnline();
		window.dispatchEvent(new Event('offline'));

		expect(onlineManager.isOnline()).toBe(staysOnline);
	});
});
