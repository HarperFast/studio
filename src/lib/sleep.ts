/** Resolves early, to `false`, once `signal` aborts. */
export function sleep(msToSleep: number = 1000, signal?: AbortSignal) {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve(false);
			return;
		}
		const timer = setTimeout(() => {
			resolve(true);
		}, msToSleep);
		signal?.addEventListener('abort', () => {
			clearTimeout(timer);
			resolve(false);
		}, { once: true });
	});
}
