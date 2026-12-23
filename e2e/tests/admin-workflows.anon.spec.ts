import { expect, test } from '@playwright/test';
import { mockAccount, staff } from './mockCentralManager';

const asked = { by: 'usr-fixture', at: '2026-01-15T10:01:00.000Z' };
/** One region's part of a cluster update, before its first step. */
const part = {
	id: 'wf-scale/plans/us-ne-1/roll',
	type: 'UPDATE_MEMBER_PLANS',
	scope: 'cluster:clu-shop',
	clusterId: 'clu-shop',
	clusterIds: ['clu-shop'],
	status: 'PENDING',
	phase: 'run',
	parentId: 'wf-scale',
	createdByUserId: 'usr-owner',
	createdAt: '2026-01-15T10:00:00.000Z',
	updatedAt: '2026-01-15T10:00:00.000Z',
};

test('a workflow that staff pause shows by itself when it has stopped', async ({ page }) => {
	let row: object = { ...part, acceptedCommands: ['pause'] };
	const writes = await mockAccount(page, {
		[`GET /Admin/Workflow/${part.id}`]: () => ({
			json: { ...row, definitionRegistered: true, plan: [], items: [], children: [], events: [] },
		}),
		[`POST /Admin/Workflow/${part.id}/pause`]: () => {
			row = { ...row, command: { action: 'pause', ...asked } };
			return { json: { id: part.id, command: 'pause' } };
		},
	}, staff('fabric_support', 'workflow:read', 'workflow:manage'));

	await page.clock.install();
	await page.goto(`/#/admin/workflows/${encodeURIComponent(part.id)}`);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(page.getByText('waiting for the next step boundary')).toBeVisible();
	expect(writes).toEqual([{ request: `POST /Admin/Workflow/${part.id}/pause`, body: {} }]);

	row = {
		...part,
		status: 'PAUSED',
		pause: { reason: 'command', ...asked },
		command: null,
		acceptedCommands: ['resume'],
	};
	await expect(async () => {
		await page.clock.fastForward('00:05');
		await expect(page.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 1000 });
	}).toPass();
});
