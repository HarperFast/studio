import type { Page, Request } from '@playwright/test';
import { cluster, fulfill, type Operation, organization, readOperation, Refusal } from './mockStudio';

const node = (letter: string) => ({
	id: `ins-${letter}`,
	name: `node-${letter}`,
	clusterId: cluster.id,
	status: 'RUNNING',
	version: '5.4.6',
	instanceFqdn: `node-${letter}.example.test`,
	replicationFqdn: `node-${letter}.example.test`,
	operationsApiPort: 9925,
	operationsApiSecure: true,
});
export const nodes = [node('a'), node('b')];

/** The fixture cluster at addresses of its own, so its overview offers to connect and its pages try to reach it. */
const addressedCluster = {
	...cluster,
	fqdn: 'production.example.test',
	resetPassword: false,
	instances: nodes as Array<ReturnType<typeof node> & { tempPassword?: string }>,
};

/** The first label of each address, by the id Studio keeps its sign-in under. */
const hosts = { [cluster.id]: 'production', 'ins-a': 'node-a', 'ins-b': 'node-b' };

const superUser = { id: 'super_user', role: 'super_user', permission: { super_user: true } };

type Answer = object | ((operation: Operation) => unknown);
/** `to` is the first label of the address it went to, or `proxy`. */
type Sent = { to: string; operation: Operation; authorization?: string };

/**
 * The cluster's Harper, at each of its addresses and through central manager's proxy. As on a real one, an address
 * answers only whoever holds its token or its session cookie, while the proxy vouches for the account.
 */
export async function mockClusterHosts(
	page: Page,
	{ reachable = true, signedIn = false, users = { 'cloud-admin': 'fixture-password' }, answers = {} }: {
		reachable?: boolean;
		/** Signed in directly to the cluster and to both nodes, on an earlier visit. */
		signedIn?: boolean;
		/** Passwords by username; every user is a super user. */
		users?: Record<string, string>;
		answers?: Record<string, Answer>;
	} = {},
) {
	/** Who is signed in, by the session that the browser's cookie names: one at each host. */
	const sessions = new Map(signedIn ? Object.values(hosts).map((host) => [host, 'cloud-admin']) : []);
	const server = {
		cluster: addressedCluster,
		token: 'fixture-operation-token',
		sent: [] as Sent[],
		sentFor: (...names: string[]) => server.sent.filter(({ operation }) => names.includes(operation.operation)),
	};
	const known: Record<string, Answer> = {
		registration_info: { version: '5.4.6' },
		get_studio_configuration: { pages: [] },
		get_status: { systemStatus: [], componentStatus: [], restartRequired: false },
		list_roles: [superUser],
		list_users: () => Object.keys(users).map((username) => ({ username, active: true, role: superUser })),
		add_user: ({ username, password }: Operation) => {
			if (String(username) in users) {
				return new Refusal(409, `User ${username} already exists`);
			}
			users[String(username)] = String(password);
			return { message: `${username} successfully added` };
		},
		drop_user: ({ username }: Operation) => {
			if (!(String(username) in users)) {
				return new Refusal(404, `User ${username} does not exist`);
			}
			delete users[String(username)];
			return { message: `${username} successfully deleted` };
		},
		...answers,
	};

	const answerAs = async (username: string, operation: Operation) => {
		if (operation.operation === 'user_info') {
			return { username, active: true, role: superUser };
		}
		const answer = known[operation.operation] ?? new Refusal(400, `Operation '${operation.operation}' not found`);
		return typeof answer === 'function' ? await answer(operation) : answer;
	};
	const answerDirectly = (host: string, operation: Operation, { authorization, cookie }: Record<string, string>) => {
		const session = cookie?.split('hdb-session=')[1] ?? '';
		if (operation.operation === 'login') {
			const username = String(operation.username);
			if (users[username] !== operation.password) {
				return new Refusal(401, 'Login failed');
			}
			sessions.set(host, username);
			return { message: 'Login successful' };
		}
		if (operation.operation === 'logout') {
			sessions.delete(session);
			return { message: 'Logout successful' };
		}
		if (operation.operation === 'refresh_operation_token' && authorization === 'Bearer fixture-refresh-token') {
			return { operation_token: server.token };
		}
		if (authorization) {
			return authorization === `Bearer ${server.token}`
				? answerAs('cloud-admin', operation)
				: new Refusal(401, 'token expired');
		}
		const username = sessions.get(session);
		return username ? answerAs(username, operation) : new Refusal(401, 'Must login');
	};

	if (signedIn) {
		await page.context().addCookies(
			Object.values(hosts).map((host) => ({
				name: 'hdb-session',
				value: host,
				domain: `${host}.example.test`,
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'None' as const,
			})),
		);
		await page.addInitScript((urls) => {
			// Once: seeded again on a reload, they would hide that Studio had forgotten them.
			if (window === window.top && !sessionStorage.getItem('fixture-signed-in')) {
				sessionStorage.setItem('fixture-signed-in', 'true');
				urls.forEach(([id, url]) => localStorage.setItem(`Studio:PotentiallyAuthenticated:${id}`, url));
			}
		}, Object.entries(hosts).map(([id, host]) => [id, `https://${host}.example.test:9925/`]));
	}
	// Central manager lists an organization's clusters without their instances.
	await page.route(
		`**/Organization/${organization.id}`,
		route => route.fulfill({ json: { ...organization, clusters: [{ ...server.cluster, instances: undefined }] } }),
	);
	await page.route(`**/Cluster/${cluster.id}`, route => route.fulfill({ json: server.cluster }));
	await page.route(`**/Cluster/${cluster.id}/usage`, route =>
		route.fulfill({
			json: {
				clusterId: cluster.id,
				selfManaged: false,
				renewsAt: null,
				planUsd: 0,
				overageUsd: 0,
				cycleUsd: 0,
				totals: null,
				mostConstrained: null,
				regions: [],
			},
		}));
	await page.route('https://*.example.test:9925/**', async route => {
		const request = route.request();
		const to = new URL(request.url()).hostname.split('.')[0];
		const operation = request.method() === 'POST' ? receive(request, to) : undefined;
		if (!reachable) {
			return route.abort();
		}
		if (!operation) {
			return route.fulfill({ contentType: 'text/plain', body: 'Harper is running.' });
		}
		const answer = await answerDirectly(to, operation, request.headers());
		const signsIn = operation.operation === 'login' && !(answer instanceof Refusal);
		await fulfill(
			route,
			answer,
			signsIn ? { 'set-cookie': `hdb-session=${to}; Path=/; HttpOnly; SameSite=None; Secure` } : {},
		);
	});
	await page.route(/\/(Cluster\/clu-fixture|HDBInstance\/ins-[ab])\/operation\//, async route => {
		const operation = receive(route.request(), 'proxy');
		await fulfill(
			route,
			operation.operation === 'create_authentication_tokens'
				? { operation_token: server.token, refresh_token: 'fixture-refresh-token' }
				: await answerAs('cloud-admin', operation),
		);
	});
	return server;

	function receive(request: Request, to: string) {
		const operation = readOperation(request);
		server.sent.push({ to, operation, authorization: request.headers().authorization });
		return operation;
	}
}
