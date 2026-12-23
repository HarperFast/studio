import { expect, type Page, test } from '@playwright/test';
import { cluster, clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';
import { monacoEditor, replaceEditorText } from './monaco';

const restAPI = 'https://clu-fixture.example.test/';
const token = 'fixture-operation-token';

/** What Harper writes for one exported table, cut to the endpoints of a single record. */
function apiDocument(server: string) {
	const security = [{ basicAuth: [], bearerAuth: [] }];
	const schema = { $ref: '#/components/schemas/orders' };
	const id = {
		name: 'id',
		in: 'path',
		schema: { type: 'string', format: 'ID' },
		required: true,
		description: 'primary key of record',
	};
	const responses = { 200: { description: 'successful operation', content: { 'application/json': { schema } } } };
	return {
		openapi: '3.0.3',
		info: { title: 'Harper HTTP REST interface', version: '5.4.6' },
		servers: [{ description: 'REST API', url: server }],
		paths: {
			'/orders/{id}': {
				get: { description: 'retrieve a record by its primary key', parameters: [id], security, responses },
				put: {
					description: "create or update the record with the URL path that maps to the record's primary key",
					parameters: [id],
					security,
					requestBody: { content: { 'application/json': { schema } } },
					responses,
				},
			},
		},
		components: {
			schemas: {
				orders: {
					type: 'object',
					properties: { id: { type: 'string', format: 'ID' }, status: { type: 'string' } },
					additionalProperties: true,
				},
			},
			securitySchemes: {
				basicAuth: { type: 'http', scheme: 'basic' },
				bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
			},
		},
	};
}

/** `server` is the address Harper names in its API document. */
async function connect(page: Page, server = restAPI, answers: Parameters<typeof connectToCluster>[1] = {}) {
	const instances = cluster.instances.map(instance => ({ ...instance, instanceFqdn: 'ins-one.example.test' }));
	await page.route(
		`**/Cluster/${cluster.id}`,
		route => route.fulfill({ json: { ...cluster, instances, fqdn: 'clu-fixture.example.test' } }),
	);
	const operations = await connectToCluster(page, {
		create_authentication_tokens: { operation_token: token, refresh_token: 'fixture-refresh-token' },
		...answers,
	});
	await page.route('**/fixture-operations/api/openapi/rest', route => route.fulfill({ json: apiDocument(server) }));
	return operations;
}

async function authorize(page: Page) {
	await page.goto(`${clusterPath}/apis`);
	await page.getByRole('button', { name: 'Auth required — Authorize' }).click();
	await page.getByRole('button', { name: 'Authorize with your current session' }).click();
	await expect(page.getByText('Credential set — "Try it out" requests will send it.')).toBeVisible();
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('an authorized request reaches the REST API with its token, path and body, and its answer shows', async ({ page }) => {
	const requests: unknown[] = [];
	await page.route(`${restAPI}**`, route => {
		const request = route.request();
		const { authorization, 'content-type': contentType } = request.headers();
		requests.push({
			method: request.method(),
			url: request.url(),
			authorization,
			contentType,
			body: request.postData(),
		});
		return route.fulfill({ status: 204 });
	});
	const operations = await connect(page);
	await authorize(page);
	expect(operations.filter(({ operation }) => operation === 'create_authentication_tokens'))
		.toEqual([{ operation: 'create_authentication_tokens' }]);

	await page.getByRole('button', { name: 'put', exact: true }).click();
	await page.getByRole('tab', { name: 'Try it out' }).click();
	await page.getByLabel(/^id/).fill('a/b 1');
	await replaceEditorText(monacoEditor(page.locator('body')), '{"status":"shipped"}');
	await page.getByRole('button', { name: 'Send request' }).click();

	await expect(page.getByText('204 No Content')).toBeVisible();
	expect(requests).toEqual([{
		method: 'PUT',
		url: `${restAPI}orders/a%2Fb%201`,
		authorization: `Bearer ${token}`,
		contentType: 'application/json',
		body: '{"status":"shipped"}',
	}]);
});

test('a token made for this cluster is not sent to another server its API document names', async ({ page }) => {
	// Harper names the host it was asked at, which behind a proxy is not the cluster's address.
	const elsewhere = 'https://proxy.example.test/';
	const reads: unknown[] = [];
	await page.route(`${elsewhere}**`, route => {
		reads.push({ url: route.request().url(), authorization: route.request().headers().authorization });
		return route.fulfill({
			status: 401,
			json: {
				type: 'error:AccessViolation',
				code: 'AccessViolation',
				title: 'Must login',
				status: 401,
				instance: '/orders/1',
			},
		});
	});
	await connect(page, elsewhere);
	await authorize(page);
	await page.getByRole('combobox', { name: 'Server' }).click();
	await page.getByRole('option', { name: /proxy\.example\.test/ }).click();

	await page.getByRole('button', { name: 'get', exact: true }).click();
	await page.getByRole('tab', { name: 'Try it out' }).click();
	await page.getByLabel(/^id/).fill('1');
	await page.getByRole('button', { name: 'Send request' }).click();

	await expect(page.getByText('401 Unauthorized')).toBeVisible();
	expect(reads).toEqual([{ url: `${elsewhere}orders/1`, authorization: undefined }]);
});

test('Enable CORS adds Studio to the origins an instance allows, and keeps the ones already there', async ({ page }) => {
	let allowed: unknown = ['https://shop.example.test'];
	await page.clock.install();
	await page.addInitScript(
		() => localStorage.setItem('Studio:PotentiallyAuthenticated:ins-one', `${location.origin}/fixture-operations`),
	);
	const operations = await connect(page, restAPI, {
		get_configuration: () => ({ http: { cors: true, corsAccessList: allowed } }),
		set_configuration: ({ http_corsAccessList }) => {
			allowed = http_corsAccessList;
			return {
				message: 'Configuration successfully set. You must restart Harper for new config settings to take effect.',
			};
		},
		restart_service: { message: 'Restarting http', job_id: 'job-1' },
	});
	await page.goto(`${clusterPath}/instance/ins-one/apis`);
	const studio = new URL(page.url()).origin;
	const blocked = page.getByText(`${studio} is not allowed`);
	await expect(blocked).toBeVisible();
	await page.getByRole('button', { name: `Enable CORS for ${studio}` }).click();

	// Studio gives the restart ten seconds before it asks whether the instance is back.
	await expect(async () => {
		await page.clock.fastForward(11_000);
		await expect(blocked).toBeHidden({ timeout: 1_000 });
	}).toPass();
	await expect(page.getByRole('heading', { name: 'Harper HTTP REST interface' })).toBeVisible();
	expect(operations.filter(({ operation }) => ['set_configuration', 'restart_service'].includes(operation))).toEqual([
		{ operation: 'set_configuration', http_corsAccessList: ['https://shop.example.test', studio] },
		{ operation: 'restart_service', service: 'http', replicated: false },
	]);
});
