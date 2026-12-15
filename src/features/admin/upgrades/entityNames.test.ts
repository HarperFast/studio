import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { get } }));

import { organizationNamesQueryOptions, toNamedOrganization } from './entityNames';

beforeEach(() => {
	get.mockReset();
});

describe('organization names', () => {
	it('reads the organization asked for, its clusters, and whether it was deleted', () => {
		const named = toNamedOrganization([
			{ id: 'org-2', name: 'Other' },
			{ id: 'org-1', name: 'Acme', status: 'DELETED', clusters: [{ id: 'clu-1', name: 'db' }, { name: 'no id' }] },
		], 'org-1');
		expect(named?.name).toBe('Acme');
		expect(named?.deleted).toBe(true);
		expect([...named?.clusters?.keys() ?? []]).toEqual(['clu-1']);
		expect(toNamedOrganization([{ id: 'org-1', name: 'Acme' }], 'org-1')?.clusters).toBeNull();
		expect(toNamedOrganization([], 'org-1')).toBeNull();
	});

	it('reads each cluster’s status with its name, so one that is gone is not linked', async () => {
		get.mockResolvedValue({
			data: [{ id: 'org-1', clusters: [{ id: 'clu-1', status: 'FAILED', terminatedAt: '2026-12-01T00:00:00.000Z' }] }],
		});
		const named = await new QueryClient().fetchQuery(organizationNamesQueryOptions('org-1'));
		expect(get.mock.calls[0][0]).toContain('clusters{id,name,status,terminatedAt,');
		expect(named?.clusters?.get('clu-1')).toMatchObject({ status: 'FAILED', terminatedAt: '2026-12-01T00:00:00.000Z' });
	});

	it('reads at most six organizations at once, however many are asked for together', async () => {
		let inFlight = 0;
		let most = 0;
		const answers: Array<() => void> = [];
		get.mockImplementation((url: string) => {
			inFlight++;
			most = Math.max(most, inFlight);
			const id = /id=([^&]+)/.exec(url)?.[1];
			return new Promise((resolve) =>
				answers.push(() => {
					inFlight--;
					resolve({ data: [{ id, name: id }] });
				})
			);
		});
		const queryClient = new QueryClient();
		const reads = Array.from(
			{ length: 9 },
			(_, index) => queryClient.fetchQuery(organizationNamesQueryOptions(`org-${index}`)),
		);
		await vi.waitFor(() => expect(answers).toHaveLength(6));
		answers.shift()?.();
		reads.push(queryClient.fetchQuery(organizationNamesQueryOptions('org-late')));
		await vi.waitFor(() => expect(answers).toHaveLength(6));
		while (answers.length) {
			answers.shift()?.();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		const named = await Promise.all(reads);
		expect(named.map((organization) => organization?.name)).toContain('org-late');
		expect(most).toBe(6);
	});
});
