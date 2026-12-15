import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('@/config/apiClient', () => ({ apiClient: { post: (...args: unknown[]) => post(...args) } }));

const { moveGrantPlan } = await import('@/features/admin/grants/mutations/useMovePlan');

describe('moveGrantPlan', () => {
	beforeEach(() => post.mockReset());

	const input = {
		clusterId: 'clu-a',
		replaceGrantId: 'cgr-a',
		shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }],
		reason: 'upgrade under the comp',
	};

	it('posts a comp with movePlan to the grant collection, leaving endsAt out so the old end is kept', async () => {
		post.mockResolvedValue({ data: { id: 'cgr-new', replacedGrantId: 'cgr-a' } });
		await expect(moveGrantPlan(input)).resolves.toEqual({ id: 'cgr-new', replacedGrantId: 'cgr-a' });
		expect(post).toHaveBeenCalledWith('/Admin/ClusterGrant', {
			clusterId: 'clu-a',
			source: 'comped',
			replaceGrantId: 'cgr-a',
			movePlan: true,
			shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }],
			reason: 'upgrade under the comp',
		});
	});

	it('sends an end staff set, and null for an open-ended comp', async () => {
		post.mockResolvedValue({ data: {} });
		await moveGrantPlan({ ...input, endsAt: '2027-06-01T00:00:00.000Z' });
		expect(post.mock.calls[0][1]).toMatchObject({ endsAt: '2027-06-01T00:00:00.000Z' });
		await moveGrantPlan({ ...input, endsAt: null });
		expect(post.mock.calls[1][1]).toMatchObject({ endsAt: null });
	});
});
