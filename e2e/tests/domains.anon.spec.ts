import { expect, test } from '@playwright/test';
import { mockAccount } from './mockCentralManager';
import { cluster, clusterPath, organization } from './mockStudio';

const names = { 'dom-blog': 'blog.example.test', 'dom-docs': 'docs.example.test', 'dom-shop': 'shop.example.test' };

test('binding a domain keeps the one already bound, and unbinding that one leaves certificates alone', async ({ page }) => {
	let domainIds = ['dom-shop'];
	const writes = await mockAccount(page, {
		'GET /Domain/': () => ({
			json: Object.entries(names).map(([id, domain]) => ({
				id,
				domain,
				organizationId: organization.id,
				clusterId: domainIds.includes(id) ? cluster.id : null,
				status: 'ACTIVE',
				challengeToken: `fixture-${id}`,
				challengeTxtRecord: `_fabric.${domain}`,
			})),
		}),
		[`GET /Cluster/${cluster.id}`]: () => ({ json: { ...cluster, fqdn: 'production.example.test', domainIds } }),
		[`PUT /Cluster/${cluster.id}`]: (body) => {
			domainIds = body.domainIds as string[];
			return { json: { id: cluster.id, instancesUpdated: ['ins-one'], domains: [], workflowId: 'wfl-fixture' } };
		},
	});
	const row = (domain: string) => page.getByRole('row').filter({ hasText: domain });
	await page.goto(`${clusterPath}/domains`);
	await row('blog.example.test').getByRole('checkbox').check();
	await expect(row('docs.example.test').getByRole('checkbox')).not.toBeChecked();
	await page.getByRole('button', { name: 'Bind 1 Domain' }).click();
	await expect(row('blog.example.test').getByRole('button', { name: 'Unbind Domain' })).toBeVisible();

	await row('shop.example.test').getByRole('button', { name: 'Unbind Domain' }).click();
	await expect(row('shop.example.test').getByRole('checkbox')).toBeVisible();
	await expect(row('blog.example.test').getByRole('button', { name: 'Unbind Domain' })).toBeVisible();
	const request = `PUT /Cluster/${cluster.id}`;
	// Studio reads the instances' certificates through central manager, which takes only a POST for that.
	expect(writes.filter((write) => !write.request.endsWith('/operation/'))).toEqual([
		{ request, body: { domainIds: ['dom-shop', 'dom-blog'], generateDomainCerts: true } },
		{ request, body: { domainIds: ['dom-blog'] } },
	]);
});
