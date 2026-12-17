import { ClusterCreated } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { readyOnCreate } from './readyOnCreate';

const ready = {
	id: 'clu-1',
	fqdn: 'brave-otter.harperfabric.com',
	status: 'RUNNING',
	resetPassword: true,
	workflowId: null,
} as ClusterCreated;

describe('readyOnCreate', () => {
	it('matches a cluster handed over running, waiting for its first admin, with no build to follow', () => {
		expect(readyOnCreate(ready)).toBe(true);
	});

	it('matches a claimed cluster answered without its status', () => {
		expect(readyOnCreate({ id: 'clu-1', fqdn: 'brave-otter.harperfabric.com', claimed: true })).toBe(true);
	});

	it.each([
		['claimed but answered as still building', { claimed: true, status: 'PROVISIONING' }],
		['claimed but with a workflow still held', { claimed: true, status: undefined, workflowId: 'wf-1' }],
		['still building', { status: 'PROVISIONING' }],
		['running but with a workflow still held', { workflowId: 'wf-1' }],
		['already set up', { resetPassword: false }],
		['without a host name', { fqdn: undefined }],
		['in the older answer, which carries no status', { status: undefined, resetPassword: undefined }],
	])('does not match a cluster %s', (_, change) => {
		expect(readyOnCreate({ ...ready, ...change } as ClusterCreated)).toBe(false);
	});

	it('does not match without an answer', () => {
		expect(readyOnCreate(undefined)).toBe(false);
	});
});
