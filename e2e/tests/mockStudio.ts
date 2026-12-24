import { type Page, type Request, type Route, test } from '@playwright/test';
import { Decoder, Encoder } from 'cbor-x';
import { rememberAppSignIn } from './signInMarkers';

export const cluster = {
	id: 'clu-fixture',
	name: 'Production',
	organizationId: 'org-fixture',
	status: 'RUNNING',
	abbreviatedName: 'production',
	plans: [{ planId: 'free', regionId: 'us-1' }],
	instances: [{ id: 'ins-one', name: 'ins-one', status: 'RUNNING', version: '5.4.6' }],
};

/** Central manager lists an organization's clusters without their instances. */
export const organization = {
	id: 'org-fixture',
	name: 'Fixture',
	subdomain: 'fixture',
	clusters: [{ ...cluster, instances: undefined }],
};

export const clusterPath = `/#/${organization.id}/${cluster.id}`;

export async function mockApi(page: Page) {
	const { origin } = new URL(test.info().project.use.baseURL!);
	await page.route('**/*', route => {
		if (['fetch', 'xhr'].includes(route.request().resourceType())) {
			return route.fulfill({ status: 404, json: {} });
		}
		// A slow font, payment or analytics host would hold up every page load.
		return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
	});
	await page.routeWebSocket('**/*', socket => socket.close());
}

export async function mockSignedInStudio(page: Page) {
	await rememberAppSignIn(page);
	// Only a dev build has the extensions prototype: demo pages in the section bar, and a panel that covers controls.
	await page.addInitScript(() => {
		localStorage.setItem('Studio:ExtensionsPrototype', JSON.stringify({ enabled: false, panelOpen: false }));
	});
	await mockApi(page);
	await page.route(
		'**/extensions/prototype/PrototypePanel.tsx*',
		route => route.fulfill({ contentType: 'text/javascript', body: 'export const PrototypePanel = () => null;' }),
	);
	await page.route('**/User/current', route =>
		route.fulfill({
			json: {
				id: 'usr-fixture',
				email: 'fixture@example.test',
				firstname: 'Taylor',
				lastname: 'River',
				roles: {
					[organization.id]: {
						organizationId: organization.id,
						organizationName: organization.name,
						role: 'owner',
						permission: { super_user: true },
					},
				},
			},
		}));
	await page.route(`**/Organization/${organization.id}`, route => route.fulfill({ json: organization }));
	await page.route(`**/Cluster/${cluster.id}`, route => route.fulfill({ json: cluster }));
	await page.route('**/Region/**', route => route.fulfill({ json: [] }));
	await page.route('**/SystemStatus/**', route => route.fulfill({ json: [] }));
}

export const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });
/** By its text, since an earlier toast can still be up. */
export const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text });

export type Operation = { operation: string } & Record<string, unknown>;
type Answer = object | ((operation: Operation) => unknown);

export class Refusal {
	readonly status: number;
	readonly error: string;
	constructor(status: number, error: string) {
		this.status = status;
		this.error = error;
	}
}

// Harper answers a record read with plain maps, which is what the app's own decoder expects.
const encoder = new Encoder({ useRecords: false });
const decoder = new Decoder({ useRecords: false });

/**
 * Signs in to the fixture cluster over a direct connection and answers its operations API. As on a real one, records
 * travel as CBOR and everything else as JSON. `answers` adds to, or replaces, what a healthy 5.4.6 says. Returns every
 * operation the page sends, in order.
 */
export async function connectToCluster(page: Page, answers: Record<string, Answer> = {}) {
	const operations: Operation[] = [];
	await page.addInitScript((key) => {
		if (window === window.top) {
			localStorage.setItem(key, `${location.origin}/fixture-operations`);
		}
	}, `Studio:PotentiallyAuthenticated:${cluster.id}`);
	const known: Record<string, Answer> = {
		user_info: {
			username: 'admin',
			active: true,
			role: { id: 'super_user', role: 'super_user', permission: { super_user: true } },
		},
		registration_info: { version: '5.4.6' },
		get_studio_configuration: { pages: [] },
		get_status: { systemStatus: [], componentStatus: [], restartRequired: false },
		get_configuration: {},
		get_components: { name: 'components', entries: [] },
		describe_all: {},
		list_roles: [],
		list_users: [],
		...answers,
	};
	await page.route('**/fixture-operations/**', async route => {
		const operation = readOperation(route.request());
		operations.push(operation);
		const answer = known[operation.operation]
			?? new Refusal(400, `Operation '${operation.operation}' not found`);
		await fulfill(route, typeof answer === 'function' ? await answer(operation) : answer);
	});
	return operations;
}

export const sent = (operations: Operation[], ...names: string[]) =>
	operations.filter(({ operation }) => names.includes(operation));

export function readOperation(request: Request): Operation {
	return request.headers()['content-type']?.includes('cbor')
		? decoder.decode(request.postDataBuffer()!)
		: request.postDataJSON();
}

export function fulfill(route: Route, answer: unknown, headers: Record<string, string> = {}) {
	const [status, body] = answer instanceof Refusal ? [answer.status, { error: answer.error }] : [200, answer];
	return route.request().headers().accept?.includes('cbor')
		? route.fulfill({ status, headers, contentType: 'application/cbor', body: encoder.encode(body) })
		: route.fulfill({ status, headers, json: body });
}
