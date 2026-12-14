import {
	fromOrganizationNotice,
	fromSystemStatus,
	isUpgradeNotice,
	latestStep,
	organizationAckKey,
	parseOrganizationAckKey,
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
