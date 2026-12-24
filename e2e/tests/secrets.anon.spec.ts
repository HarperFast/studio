import { expect, type Page, test } from '@playwright/test';
import { constants, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { cluster, clusterPath, connectToCluster, mockSignedInStudio, type Operation, Refusal } from './mockStudio';

type ClusterKey = ReturnType<typeof clusterKey>;

function clusterKey() {
	const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
	return {
		fingerprint,
		answer: { publicKey: publicKey.export({ type: 'spki', format: 'pem' }), fingerprint },
		open(envelope: unknown) {
			const { k, iv, ct, tag } = readEnvelope(envelope);
			const key = privateDecrypt(
				{ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
				Buffer.from(k, 'base64'),
			);
			const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
			decipher.setAuthTag(Buffer.from(tag, 'base64'));
			return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString();
		},
	};
}

function readEnvelope(envelope: unknown): Record<'kid' | 'k' | 'iv' | 'ct' | 'tag', string> {
	return JSON.parse(Buffer.from(String(envelope).slice('enc:v1:'.length), 'base64url').toString());
}

type StoredSecret = { name: string; grants: string[]; kid: string; processEnv?: boolean };

function secretStore(key: ClusterKey, stored: StoredSecret[] = []) {
	const find = (name: unknown) => stored.find((secret) => secret.name === name)!;
	return {
		get_components: {
			name: 'components',
			entries: ['billing', 'web'].map((name) => ({ name, entries: [{ name: 'config.yaml', size: 120 }] })),
		},
		list_secrets: () => ({
			custody_fingerprint: key.fingerprint,
			secrets: stored.map((secret) => ({
				processEnv: false,
				metadata: {},
				unverified: false,
				updated_by: 'admin',
				__createdtime__: Date.now(),
				__updatedtime__: Date.now(),
				kid_matches_custody: true,
				...secret,
			})),
		}),
		set_secret: ({ name, envelope, grants, processEnv }: Operation) => {
			if (!String(envelope).startsWith('enc:v1:')) {
				return new Refusal(400, "'envelope' must be an 'enc:v1:' base64url envelope");
			}
			const { kid } = readEnvelope(envelope);
			if (kid !== key.fingerprint) {
				return new Refusal(
					400,
					`Secret envelope kid '${kid}' does not match this cluster's secrets key (expected '${key.fingerprint}'; fetch it via get_secrets_public_key)`,
				);
			}
			const replaced = find(name);
			if (replaced) {
				Object.assign(replaced, { kid, processEnv: processEnv ?? replaced.processEnv });
			} else {
				stored.push({ name: String(name), grants: grants as string[] ?? [], kid, processEnv: Boolean(processEnv) });
			}
			return { name, kid, created: !replaced };
		},
		grant_secret: ({ name, component }: Operation) => {
			find(name).grants.push(String(component));
			return { name, grants: find(name).grants, changed: true };
		},
		revoke_secret: ({ name, component }: Operation) => {
			find(name).grants = find(name).grants.filter((granted) => granted !== component);
			return { name, grants: find(name).grants, changed: true };
		},
		delete_secret: ({ name }: Operation) => {
			stored.splice(stored.indexOf(find(name)), 1);
			return { message: `Successfully deleted secret '${name}'` };
		},
	};
}

async function answerKeyReads(page: Page, answer: () => { status?: number; json: unknown }) {
	await page.route('**/ClusterSecrets', route => route.fulfill(answer()));
}

const sent = (operations: Operation[], name: string) => operations.filter(({ operation }) => operation === name);
const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });

async function addSecret(page: Page, key: string, value: string) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Add Secret' });
	await dialog.getByLabel('Key').fill(key);
	await dialog.getByLabel('Value').fill(value);
	return dialog;
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a new secret leaves the browser only as an envelope the cluster can open', async ({ page }) => {
	const key = clusterKey();
	const bodies: string[] = [];
	page.on('request', request => bodies.push(request.postDataBuffer()?.toString('latin1') ?? ''));
	await answerKeyReads(page, () => ({ json: key.answer }));
	const operations = await connectToCluster(page, secretStore(key));
	await page.goto(`${clusterPath}/config/secrets`);
	const dialog = await addSecret(page, 'PAYMENTS_TOKEN', 'fixture value with = and "quotes"');
	await dialog.getByRole('combobox').click();
	await page.getByRole('option', { name: 'billing' }).click();
	await dialog.getByRole('button', { name: 'Add Secret' }).click();

	await expect(cell(page, 'PAYMENTS_TOKEN')).toBeVisible();
	await expect(dialog).toBeHidden();
	const [{ envelope, ...request }] = sent(operations, 'set_secret');
	expect(request).toEqual({ operation: 'set_secret', name: 'PAYMENTS_TOKEN', processEnv: false, grants: ['billing'] });
	expect(key.open(envelope)).toBe('fixture value with = and "quotes"');
	expect(bodies.filter((body) => body.includes('fixture value'))).toEqual([]);
});

test('a value sealed for a key that has rotated is sealed again for the new one', async ({ page }) => {
	const [oldKey, newKey] = [clusterKey(), clusterKey()];
	const store = secretStore(newKey);
	let handedOut = oldKey;
	await answerKeyReads(page, () => ({ json: handedOut.answer }));
	const operations = await connectToCluster(page, {
		...store,
		set_secret: (operation: Operation) => {
			handedOut = newKey;
			return store.set_secret(operation);
		},
	});
	await page.goto(`${clusterPath}/config/secrets`);
	const dialog = await addSecret(page, 'PAYMENTS_TOKEN', 'fixture-value');
	await dialog.getByRole('button', { name: 'Add Secret' }).click();

	await expect(cell(page, 'PAYMENTS_TOKEN')).toBeVisible();
	const envelopes = sent(operations, 'set_secret').map(({ envelope }) => envelope);
	expect(envelopes).toHaveLength(2);
	expect(oldKey.open(envelopes[0])).toBe('fixture-value');
	expect(newKey.open(envelopes[1])).toBe('fixture-value');
});

test('a refused secret keeps the dialog and what was typed', async ({ page }) => {
	const key = clusterKey();
	await answerKeyReads(page, () => ({ json: key.answer }));
	await connectToCluster(page, {
		...secretStore(key),
		set_secret: new Refusal(
			403,
			'This operation is not authorized due to role restrictions and/or invalid database items',
		),
	});
	await page.goto(`${clusterPath}/config/secrets`);
	const dialog = await addSecret(page, 'PAYMENTS_TOKEN', 'fixture-value');
	await dialog.getByRole('button', { name: 'Add Secret' }).click();

	await expect(page.getByText('not authorized').first()).toBeVisible();
	await expect(dialog.getByLabel('Key')).toHaveValue('PAYMENTS_TOKEN');
	await expect(dialog.getByLabel('Value')).toHaveValue('fixture-value');
});

test("replacing a secret's value keeps how applications read it", async ({ page }) => {
	const key = clusterKey();
	await answerKeyReads(page, () => ({ json: key.answer }));
	const operations = await connectToCluster(
		page,
		secretStore(key, [{ name: 'PAYMENTS_TOKEN', grants: [], kid: key.fingerprint, processEnv: true }]),
	);
	await page.goto(`${clusterPath}/config/secrets`);
	await cell(page, 'PAYMENTS_TOKEN').click();
	const dialog = page.getByRole('dialog', { name: 'PAYMENTS_TOKEN' });
	await dialog.getByLabel('New value').fill('another fixture value');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();

	await expect(dialog).toBeHidden();
	const [{ envelope, ...request }] = sent(operations, 'set_secret');
	expect(request).toEqual({ operation: 'set_secret', name: 'PAYMENTS_TOKEN', processEnv: true });
	expect(key.open(envelope)).toBe('another fixture value');
});

test('granting and revoking an application apply at once, without a new value', async ({ page }) => {
	const key = clusterKey();
	await answerKeyReads(page, () => ({ json: key.answer }));
	const operations = await connectToCluster(
		page,
		secretStore(key, [{ name: 'PAYMENTS_TOKEN', grants: ['web'], kid: key.fingerprint }]),
	);
	await page.goto(`${clusterPath}/config/secrets`);
	await cell(page, 'PAYMENTS_TOKEN').click();
	const dialog = page.getByRole('dialog', { name: 'PAYMENTS_TOKEN' });
	const granted = dialog.getByRole('list', { name: 'Granted applications' }).getByRole('listitem');
	await expect(granted).toHaveText([/^web/]);

	await dialog.getByRole('combobox').click();
	await page.getByRole('option', { name: 'billing' }).click();
	await expect(granted).toHaveText([/^web/, /^billing/]);
	await dialog.getByRole('button', { name: 'Revoke web' }).click();
	await expect(granted).toHaveText([/^billing/]);

	const writes = operations.filter(({ operation }) => operation.endsWith('_secret'));
	expect(writes).toEqual([
		{ operation: 'grant_secret', name: 'PAYMENTS_TOKEN', component: 'billing' },
		{ operation: 'revoke_secret', name: 'PAYMENTS_TOKEN', component: 'web' },
	]);
});

test('deleting a secret asks for confirmation first', async ({ page }) => {
	const key = clusterKey();
	await answerKeyReads(page, () => ({ json: key.answer }));
	const operations = await connectToCluster(
		page,
		secretStore(key, [
			{ name: 'PAYMENTS_TOKEN', grants: [], kid: key.fingerprint },
			{ name: 'WEB_TOKEN', grants: [], kid: key.fingerprint },
		]),
	);
	await page.goto(`${clusterPath}/config/secrets`);
	await cell(page, 'PAYMENTS_TOKEN').click();
	const dialog = page.getByRole('dialog', { name: 'PAYMENTS_TOKEN' });
	await dialog.getByRole('button', { name: 'Delete', exact: true }).press('Enter');
	const confirm = dialog.getByRole('button', { name: 'Confirm delete' });
	await expect(confirm).toBeVisible();
	expect(sent(operations, 'delete_secret')).toEqual([]);

	await confirm.press('Enter');
	await expect(cell(page, 'WEB_TOKEN')).toBeVisible();
	await expect(cell(page, 'PAYMENTS_TOKEN')).toBeHidden();
	expect(sent(operations, 'delete_secret')).toEqual([{ operation: 'delete_secret', name: 'PAYMENTS_TOKEN' }]);
});

test('a cluster with no secrets key gets one, and the page waits for it to arrive', async ({ page }) => {
	const key = clusterKey();
	const refusal = (status: number, title: string) => ({
		status,
		json: { type: 'error:ClientError', code: 'ClientError', title, status },
	});
	let delivery: 'none' | 'started' | 'done' = 'none';
	const created: unknown[] = [];
	await page.clock.install();
	await page.route('**/ClusterSecrets', route => {
		const request = route.request().postDataJSON();
		if (request.operation === 'create_secrets_key') {
			created.push(request);
			delivery = 'started';
			const workflowId = 'wfl-fixture';
			return route.fulfill({
				json: { clusterId: cluster.id, fingerprint: key.fingerprint, status: 'DELIVERING', workflowId },
			});
		}
		const answers = {
			none: refusal(404, `No secrets key exists for cluster: ${cluster.id}`),
			started: refusal(409, `The secrets key for cluster ${cluster.id} has not reached every instance yet`),
			done: { json: key.answer },
		};
		return route.fulfill(answers[delivery]);
	});
	await connectToCluster(page, secretStore(key));
	await page.goto(`${clusterPath}/config/secrets`);
	await page.getByRole('button', { name: 'Create secrets key' }).click();
	const confirm = page.getByRole('alertdialog', { name: "Create this cluster's secrets key?" });
	await expect(confirm).toContainText('Every instance in the cluster restarts');
	expect(created).toEqual([]);
	const undelivered = page.waitForResponse(response =>
		response.url().endsWith('/ClusterSecrets') && response.status() === 409
	);
	await confirm.getByRole('button', { name: 'Create key' }).click();
	await undelivered;

	const waiting = page.getByRole('status').filter({ hasText: "Setting up this cluster's secrets key" });
	await expect(waiting).toBeVisible();
	expect(created).toEqual([{ operation: 'create_secrets_key', clusterId: cluster.id }]);
	const add = page.getByRole('button', { name: 'Add', exact: true });
	await expect(add).toBeHidden();

	delivery = 'done';
	await expect(async () => {
		await page.clock.fastForward('00:10');
		await expect(add).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await expect(waiting).toBeHidden();
});
