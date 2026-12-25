import { onlineManager } from '@tanstack/react-query';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig, isAxiosError } from 'axios';

declare module 'axios' {
	interface AxiosRequestConfig {
		sentOffline?: boolean;
	}
}

export const OFFLINE_TITLE = "You're offline";
export const OFFLINE_ADVICE = "We can't reach the server. Check your connection, then try again.";
export const OFFLINE_MESSAGE = "You're offline, so we can't reach the server. Check your connection, then try again.";

// The browser's flag describes its network, and an instance on this computer answers without one.
const LOOPBACK_HOST = /^(?:(?:.+\.)?localhost\.?|127(?:\.\d{1,3}){3}|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/i;

/**
 * A request that failed because the browser has no connection. Its message is for the person to read. Not an
 * `AxiosError`, so `isUnansweredWrite` doesn't take it for a write that may have landed.
 */
export class OfflineError extends Error {
	/** Kept for the code that tells "couldn't reach it" from an answer (`isConnectivityFailure`). */
	readonly code = AxiosError.ERR_NETWORK;

	constructor(cause: unknown) {
		super(OFFLINE_MESSAGE, { cause });
		this.name = 'OfflineError';
	}
}

export function isLoopbackHost(hostname: string): boolean {
	return LOOPBACK_HOST.test(hostname);
}

/**
 * Explains a request that got no answer. Only one sent while the browser reported no connection, which it still
 * reports, was stopped by that: one that left before the connection dropped may have arrived. The request is always
 * tried, since the browser's report can be wrong.
 */
function explainNoAnswer(error: unknown, { sentOffline, url }: { sentOffline?: boolean; url: () => URL }): unknown {
	return sentOffline && !onlineManager.isOnline() && !targetsLoopback(url) ? new OfflineError(error) : error;
}

function targetsLoopback(url: () => URL): boolean {
	try {
		return isLoopbackHost(url().hostname);
	} catch {
		return false;
	}
}

function urlOf({ baseURL, url }: InternalAxiosRequestConfig): URL {
	// Local Studio's build sets `baseURL` to a relative `/` (`.github/deploy-public-env/.env.localstudio`), and
	// `new URL` throws on a relative base.
	return new URL(url ?? '', new URL(baseURL ?? '', window.location.href));
}

/**
 * Rejects with an {@link OfflineError} when a request of `client` fails for want of a connection. Install it before any
 * other interceptor: axios runs the last-registered request interceptor first, so this one then stamps the real send.
 */
export function installOfflineErrors(client: Pick<AxiosInstance, 'interceptors'>) {
	client.interceptors.request.use(
		(config) => {
			config.sentOffline = !onlineManager.isOnline();
			return config;
		},
		undefined,
		{ synchronous: true },
	);
	client.interceptors.response.use(undefined, (error: unknown) => {
		const config = isAxiosError(error) && !error.response ? error.config : undefined;
		// Only `ERR_NETWORK`: a browser without a connection fails a request at once, so a timeout means it went out.
		if (config && (error as AxiosError).code === AxiosError.ERR_NETWORK) {
			throw explainNoAnswer(error, { sentOffline: config.sentOffline, url: () => urlOf(config) });
		}
		throw error;
	});
}

export async function fetchOrOfflineError(url: string, init: RequestInit): Promise<Response> {
	const sentOffline = !onlineManager.isOnline();
	try {
		return await fetch(url, init);
	} catch (error) {
		// `fetch` rejects with a TypeError when it gets no answer, and with the abort reason when it is cancelled.
		throw error instanceof TypeError
			? explainNoAnswer(error, { sentOffline, url: () => new URL(url, window.location.href) })
			: error;
	}
}

function offlineCause(error: unknown): OfflineError | undefined {
	const seen = new Set<unknown>();
	for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
		if (cause instanceof OfflineError) {
			return cause;
		}
		seen.add(cause);
	}
	return undefined;
}

/**
 * `console.error`, which RUM collects, unless the browser had no connection: that is no failure of Studio's. For a
 * failure Studio already shows. Only the message of an offline one, since the request behind it can hold a password.
 */
export function reportUnlessOffline(error: unknown, ...context: unknown[]) {
	const offline = offlineCause(error);
	if (offline) {
		console.debug('Failed while offline', ...context, offline.message);
	} else {
		console.error(...context, error);
	}
}
