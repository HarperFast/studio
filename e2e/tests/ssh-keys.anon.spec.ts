import { expect, test } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { clusterPath, connectToCluster, mockSignedInStudio } from './mockStudio';

const privateKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const knownHost = 'git.example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixture';

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('a pasted SSH key goes to every node, and a node that did not take one is named', async ({ page }) => {
	const keys: object[] = [];
	const node = 'node-b.example.test';
	let nodeAnswers = true;
	const operations = await connectToCluster(page, {
		list_ssh_keys: () => keys,
		get_ssh_known_hosts: { known_hosts: null },
		add_ssh_key: ({ name, host, hostname }) => {
			keys.push({ name, host, hostname });
			const message = `Added ssh key: ${name}`;
			return {
				message,
				replicated: [
					nodeAnswers
						? { message, requestId: 1, node }
						: { status: 'failed', reason: 'Error: connect ECONNREFUSED 192.0.2.2:9933', node },
				],
			};
		},
	});
	await page.goto(`${clusterPath}/config/ssh-keys`);
	const dialog = page.getByRole('dialog', { name: 'Add New SSH Key' });
	const addKey = async (name: string) => {
		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await dialog.getByLabel('Name', { exact: true }).fill(name);
		await dialog.getByLabel('Key', { exact: true }).fill(privateKey.trim());
		await dialog.getByLabel('Host', { exact: true }).fill(`${name}.git.example.test`);
		await dialog.getByLabel('Hostname', { exact: true }).fill('git.example.test');
		await dialog.getByLabel('Known Hosts').fill(knownHost);
		await dialog.getByRole('button', { name: 'Add SSH Key' }).click();
	};

	await addKey('shop-api');
	await expect(page.getByText('SSH Key added successfully!')).toBeVisible();
	await expect(page.getByRole('row', { name: 'shop-api' })).toBeVisible();
	expect(operations.filter(({ operation }) => operation === 'add_ssh_key')).toEqual([{
		operation: 'add_ssh_key',
		replicated: true,
		name: 'shop-api',
		key: privateKey,
		host: 'shop-api.git.example.test',
		hostname: 'git.example.test',
		// Harper appends this to a file, so it has to end its own line.
		known_hosts: `${knownHost}\n`,
	}]);

	nodeAnswers = false;
	await addKey('billing');
	await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Failed to replicate to the peer node' }))
		.toContainText('node-b.example.test: Error: connect ECONNREFUSED');
});
