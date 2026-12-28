import { describe, expect, it, vi } from 'vitest';
import { sleep } from './sleep';

describe('sleep', () => {
	it('should resolve after the specified time', async () => {
		const startTime = Date.now();
		await sleep(100);
		const endTime = Date.now();
		const elapsed = endTime - startTime;

		expect(elapsed).toBeGreaterThanOrEqual(90);
	});

	it('should use the default time of 1000ms if no time is specified', async () => {
		vi.useFakeTimers();
		const promise = sleep();
		vi.advanceTimersByTime(999);

		const resolved = await Promise.race([
			promise.then(() => true),
			Promise.resolve(false),
		]);
		expect(resolved).toBe(false);

		vi.advanceTimersByTime(1);

		await expect(promise).resolves.toBe(true);

		vi.useRealTimers();
	});

	it('ends at once when its signal aborts, before or during it', async () => {
		vi.useFakeTimers();
		const pause = new AbortController();
		const during = sleep(3_000, pause.signal);

		pause.abort();

		await expect(during).resolves.toBe(false);
		await expect(sleep(3_000, pause.signal)).resolves.toBe(false);
		expect(vi.getTimerCount()).toBe(0);
		vi.useRealTimers();
	});
});
