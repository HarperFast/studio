import {
	fromOrganizationNotice,
	fromSystemStatus,
	isUpgradeNotice,
	latestStep,
	noticeSeverityConfig,
	organizationAckKey,
	parseOrganizationAckKey,
	stepOutcome,
} from '@/features/notifications/notices';
import type { OrganizationNotice } from '@/features/notifications/organizationNotices';
import { describe, expect, it } from 'vitest';

const live = (upgradesPath: string | null) => ({ dormant: false, upgradesPath });
const step = (key: string, message = key) => ({ key, at: '2026-12-01T15:00:00.000Z', message });

const cycleNotice: OrganizationNotice = {
	id: 'onot-cycle',
	organizationId: 'org-a',
	clusterId: null,
	type: 'upgrade',
	title: 'Automatic Harper upgrade',
	message: 'Stage clusters upgrade on 2026-12-08 15:00 UTC.',
	url: null,
	startAt: '2026-12-01T15:00:00.000Z',
	endAt: null,
	source: 'upgrade-cycle',
	timeline: [step('created', 'Upgrade scheduled'), step('stage-started', 'Stage upgrade started')],
	updatedAt: '2026-12-08T15:00:00.000Z',
};

describe('organization notice ack keys', () => {
	it('names the notice and its step count, so a new step changes the key', () => {
		expect(organizationAckKey(cycleNotice)).toBe('organization:onot-cycle:2');
		expect(organizationAckKey({ ...cycleNotice, timeline: [...cycleNotice.timeline, step('failed')] }))
			.toBe('organization:onot-cycle:3');
	});

	it('parses the notice part and step count, and nothing from a global notice id', () => {
		expect(parseOrganizationAckKey('organization:onot-cycle:2')).toEqual({
			notice: 'organization:onot-cycle:',
			steps: 2,
		});
		expect(parseOrganizationAckKey('sta-1')).toBeNull();
		expect(parseOrganizationAckKey('organization:onot-cycle:x')).toBeNull();
	});
});

describe('notice view model', () => {
	it('keeps a global notice acked by its bare id, as before organization notices', () => {
		const notice = fromSystemStatus({ id: 'sta-1', type: 'info', message: 'Hello', startAt: null, endAt: null });
		expect(notice).toMatchObject({ key: 'system:sta-1', ackKey: 'sta-1', source: 'system', title: null, timeline: [] });
	});

	it('links an upgrade notice without a url to the Upgrades page only when one is given', () => {
		expect(fromOrganizationNotice(cycleNotice, 'Acme', live('/org-a/upgrades')).url).toBe('/org-a/upgrades');
		expect(fromOrganizationNotice(cycleNotice, 'Acme', live(null)).url).toBeNull();
	});

	it("keeps a notice's own url, and gives other notice types no Upgrades link", () => {
		expect(
			fromOrganizationNotice({ ...cycleNotice, url: 'https://status.harper.fast' }, 'Acme', live('/org-a/upgrades'))
				.url,
		)
			.toBe('https://status.harper.fast');
		expect(fromOrganizationNotice({ ...cycleNotice, type: 'maintenance' }, 'Acme', live('/org-a/upgrades')).url)
			.toBeNull();
	});

	it('carries the organization, the title and the timeline, latest step last', () => {
		const notice = fromOrganizationNotice(cycleNotice, 'Acme', { dormant: true, upgradesPath: null });
		expect(notice).toMatchObject({
			source: 'organization',
			organization: { id: 'org-a', name: 'Acme' },
			title: 'Automatic Harper upgrade',
			ackKey: 'organization:onot-cycle:2',
			dormant: true,
		});
		expect(latestStep(notice)?.message).toBe('Stage upgrade started');
		expect(isUpgradeNotice(notice)).toBe(true);
		expect(isUpgradeNotice({ type: ' Upgrade ' })).toBe(true);
		expect(isUpgradeNotice({ type: 'info' })).toBe(false);
	});
});

describe('step outcomes', () => {
	it("reads a failed, stuck, missed or skipped upgrade from central manager's step keys", () => {
		expect(stepOutcome(step('cluster-failed:clu-1'))).toEqual({ label: 'Upgrade failed', severity: 'critical' });
		expect(stepOutcome(step('stuck:clu-1'))).toEqual({ label: 'Upgrade stuck', severity: 'critical' });
		expect(stepOutcome(step('missed'))?.label).toBe('Upgrade missed');
		expect(stepOutcome(step('cluster-missed:clu-1'))?.label).toBe('Upgrade missed');
		expect(stepOutcome(step('skipped:clu-1'))?.label).toBe('Upgrade skipped');
		expect(stepOutcome(step('production-held'))?.label).toBe('Upgrade skipped');
		expect(stepOutcome(step('cluster-done:clu-1'))).toBeNull();
		expect(stepOutcome(step('created'))).toBeNull();
	});

	it("raises a notice's severity to its latest step's failure, never lowers it", () => {
		const failed = { type: 'upgrade', timeline: [step('created'), step('cluster-failed:clu-1')] };
		expect(noticeSeverityConfig(failed).severity).toBe('critical');
		// An earlier failure followed by routine progress reads as the notice's own type.
		expect(noticeSeverityConfig({ ...failed, timeline: [...failed.timeline, step('production')] }).severity).toBe(
			'warning',
		);
		expect(noticeSeverityConfig({ type: 'critical', timeline: [step('skipped')] }).severity).toBe('critical');
		expect(noticeSeverityConfig({ type: 'info', timeline: [] }).severity).toBe('info');
	});
});

describe('a notice about one cluster', () => {
	const aboutCluster = { ...cycleNotice, clusterId: 'clu-1' };

	it("links to the cluster's upgrade history while upgrades are on, else to the cluster", () => {
		expect(fromOrganizationNotice(aboutCluster, 'Acme', live('/org-a/upgrades')).url).toBe('/org-a/clu-1/upgrades');
		expect(fromOrganizationNotice(aboutCluster, 'Acme', live(null)).url).toBeNull();
		expect(fromOrganizationNotice({ ...aboutCluster, type: 'maintenance' }, 'Acme', live(null)).url).toBe(
			'/org-a/clu-1',
		);
	});
});
