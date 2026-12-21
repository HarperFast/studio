import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
const del = vi.fn();
vi.mock('@/config/apiClient', () => ({
	apiClient: { post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args) },
}));

const { offerGrant, withdrawGrantOffer } = await import('@/features/admin/grants/mutations/useGrantOffer');

describe('comp offers', () => {
	beforeEach(() => {
		post.mockReset();
		del.mockReset();
	});

	const input = {
		clusterId: 'clu-a',
		replaceGrantId: 'cgr-a',
		shape: [{ planId: 'fabric-block-level-2', regionId: 'us-1' }],
		endsAt: null,
		reason: 'upgrade under the comp',
	};

	it('posts the offer, its end always stated', async () => {
		post.mockResolvedValue({ data: { id: 'cgr-offer', clusterId: 'clu-a' } });
		await expect(offerGrant(input)).resolves.toEqual({ id: 'cgr-offer', clusterId: 'clu-a' });
		expect(post).toHaveBeenCalledWith('/Admin/ClusterGrantOffer', input);
	});

	it("withdraws by the cluster's id", async () => {
		del.mockResolvedValue({ data: { clusterId: 'clu-a', withdrawnOfferId: 'cgr-offer' } });
		await expect(withdrawGrantOffer('clu-a')).resolves.toEqual({ clusterId: 'clu-a', withdrawnOfferId: 'cgr-offer' });
		expect(del).toHaveBeenCalledWith('/Admin/ClusterGrantOffer/clu-a');
	});
});
