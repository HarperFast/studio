/**
 * A stand-in for `apiClient` in component tests: routes by path, answers what a handler returns, and rejects the way
 * axios does (`error.response.status`) for a `refuse(...)` answer or a path no handler serves, which is a 404 as on a
 * central manager that predates the route.
 */
interface FakeRequest {
	method: 'get' | 'put' | 'patch' | 'post' | 'delete';
	path: string;
	params: Record<string, string>;
	body: unknown;
}

type FakeHandler = (request: FakeRequest) => unknown;

class Refusal {
	readonly status: number;
	readonly message: string;
	constructor(status: number, message: string) {
		this.status = status;
		this.message = message;
	}
}

export function refuse(status: number, message = `Request failed with status code ${status}`): Refusal {
	return new Refusal(status, message);
}

function axiosError(status: number, message: string) {
	return Object.assign(new Error(message), {
		isAxiosError: true,
		response: { status, data: { error: message } },
	});
}

export function fakeCentralManager() {
	const handlers = new Map<string, FakeHandler>();
	const requests: FakeRequest[] = [];

	async function send(method: FakeRequest['method'], url: string, body: unknown, config?: { params?: object }) {
		const path = url.split('?')[0];
		const request: FakeRequest = {
			method,
			path,
			params: { ...(config?.params as Record<string, string> | undefined) },
			body,
		};
		requests.push(request);
		const handler = handlers.get(`${method.toUpperCase()} ${path}`);
		// A handler may answer later (a promise), to hold a read in flight.
		const answer = handler ? await handler(request) : refuse(404, 'Not found');
		if (answer instanceof Refusal) { throw axiosError(answer.status, answer.message); }
		return { status: 200, data: answer };
	}

	return {
		requests,
		on(method: string, path: string, handler: FakeHandler) {
			handlers.set(`${method.toUpperCase()} ${path}`, handler);
		},
		reset() {
			handlers.clear();
			requests.length = 0;
		},
		apiClient: {
			get: (url: string, config?: { params?: object }) => send('get', url, undefined, config),
			put: (url: string, body?: unknown, config?: { params?: object }) => send('put', url, body, config),
			patch: (url: string, body?: unknown, config?: { params?: object }) => send('patch', url, body, config),
			post: (url: string, body?: unknown, config?: { params?: object }) => send('post', url, body, config),
			delete: (url: string, config?: { params?: object }) => send('delete', url, undefined, config),
		},
	};
}

/**
 * One fake per test file (Vitest isolates modules per file), shared by the `vi.mock` factory and the test body:
 * `vi.mock('@/config/apiClient', async () => ({ apiClient: (await import('@/test/fakeCentralManager')).centralManager.apiClient }))`.
 */
export const centralManager = fakeCentralManager();
