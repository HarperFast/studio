import type { AxiosInstance } from 'axios';

declare module 'axios' {
	interface AxiosRequestConfig {
		/** The connection a request was issued under. The direct-connect Bearer interceptor cancels it if that changed before it was sent. */
		__connectionGeneration?: number;
	}
}

const generations = new WeakMap<AxiosInstance, () => number>();

/** Lets a caller that waits before posting tell whether the client's connection was replaced meanwhile. */
export function registerConnectionGeneration(client: AxiosInstance, generation: () => number): void {
	generations.set(client, generation);
}

export function connectionGenerationOf(client: AxiosInstance): number | undefined {
	return generations.get(client)?.();
}
