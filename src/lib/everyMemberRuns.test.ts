import type { Instance } from '@/integrations/api/api.patch';
import { supportsStreamedPackage } from '@/integrations/api/instance/applications/packageComponent';
import { describe, expect, it } from 'vitest';
import { everyMemberRuns } from './everyMemberRuns';

const member = (version: string | undefined, rest: Partial<Instance> = {}) =>
	({ status: 'RUNNING', version, reportedVersion: version, ...rest }) as Instance;

describe('everyMemberRuns', () => {
	it.each<[string, Instance[], boolean]>([
		['every member new enough', [member('5.2.3'), member('5.4.0')], true],
		['one too old', [member('5.4.0'), member('5.2.2')], false],
		['no members', [], false],
		// Central manager writes the target version when it asks for the update, before Harper is replaced.
		['one still being upgraded', [member('5.4.0'), member('5.4.0', { reportedVersion: null })], false],
		['one that has reported no version', [member('5.4.0'), member('5.4.0', { reportedVersion: undefined })], false],
		['one with no version at all', [member('5.4.0'), member(undefined)], false],
		['a stopped old one, which can start and answer', [member('5.4.0'), member('5.2.2', { status: 'STOPPED' })], false],
		['an old one that was removed', [member('5.4.0'), member('5.2.2', { status: 'REMOVED' })], true],
		['an old one not yet known to be gone', [member('5.4.0'), member('5.2.2', { status: 'TERMINATED' })], false],
		[
			'an old one confirmed gone',
			[
				member('5.4.0'),
				member('5.2.2', { status: 'TERMINATED', terminationConfirmedAt: '2026-12-01T00:00:00Z' } as Partial<Instance>),
			],
			true,
		],
	])('%s', (_what, members, expected) => {
		expect(everyMemberRuns(members, supportsStreamedPackage)).toBe(expected);
	});
});
