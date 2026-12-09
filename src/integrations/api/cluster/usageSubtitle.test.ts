import { ClusterGrant } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';
import { ClusterUsage, usageSubtitle } from './getClusterUsage';

const usage = (regions: number): ClusterUsage =>
	({
		clusterId: 'clu-1',
		selfManaged: false,
		renewsAt: '2026-10-18T00:00:00.000Z',
		totals: null,
		mostConstrained: null,
		regions: Array.from({ length: regions }, () => ({ planName: 'Hobbyist' })),
	}) as unknown as ClusterUsage;

describe('usageSubtitle', () => {
	it('says renews for a paid plan', () => {
		expect(usageSubtitle(usage(1))).toMatch(/^Hobbyist plan · renews /);
	});

	// A trial's block expiry is the trial's end; "renews" would promise a charge and a continuation
	// the server deliberately does not project.
	it('says ends for a trial', () => {
		const trial = grant({ source: 'trial', endsAt: '2026-10-25T00:00:00.000Z' });
		expect(usageSubtitle(usage(1), trial)).toMatch(/^Hobbyist plan · ends Oct 1[78]$/);
		expect(usageSubtitle(usage(2), trial)).toMatch(/ends /);
	});

	it('says ends for a trial in its grace period', () => {
		const lapsed = grant({ source: 'trial', isActive: false, endsAt: '2026-10-25T00:00:00.000Z' });
		expect(usageSubtitle(usage(1), lapsed)).toMatch(/^Hobbyist plan · ends Oct 1[78]$/);
	});

	// "Renews" is right mid-comp: central manager renews a live comp's block at each boundary.
	it('says renews for a comp cycle that ends before the comp does', () => {
		expect(usageSubtitle(usage(1), grant({ endsAt: '2026-12-01T00:00:00.000Z' }))).toMatch(/· renews Oct 1[78]$/);
	});

	// After a switch from paid the block outlives the comp, which stops the cluster at its own end.
	it('says ends, on the comp’s date, for the last cycle', () => {
		expect(usageSubtitle(usage(1), grant({ endsAt: '2026-10-06T12:00:00.000Z' }))).toMatch(/· ends Oct [67]$/);
		expect(usageSubtitle(usage(2), grant({ endsAt: '2026-10-18T00:00:00.000Z' }))).toMatch(/· ends Oct 1[78]$/);
	});

	it('says renews for a comp the customer keeps, or one that has already ended', () => {
		const kept = grant({
			endsAt: '2026-10-06T12:00:00.000Z',
			continueAsPaid: { requestedAt: '2026-10-01T00:00:00.000Z' },
		});
		expect(usageSubtitle(usage(1), kept)).toMatch(/· renews Oct 1[78]$/);
		expect(usageSubtitle(usage(1), grant({ isActive: false, endsAt: '2026-10-06T12:00:00.000Z' }))).toMatch(/renews/);
	});
});

function grant(overrides: Partial<ClusterGrant>): ClusterGrant {
	return { source: 'comped', isActive: true, endsAt: null, continueAsPaid: null, ...overrides } as ClusterGrant;
}
