import type { AxiosInstance } from 'axios';

const generations = new WeakMap<AxiosInstance, () => number>();

/** Lets a caller that waits before posting tell whether the client's connection was replaced meanwhile. */
export function registerConnectionGeneration(client: AxiosInstance, generation: () => number): void {
	generations.set(client, generation);
}

export function connectionGenerationOf(client: AxiosInstance): number | undefined {
	return generations.get(client)?.();
}
