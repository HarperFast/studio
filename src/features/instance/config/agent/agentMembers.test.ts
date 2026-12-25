/** @vitest-environment jsdom */
import {
	agentMembers,
	anyMemberSupportsAgent,
	instanceLabel,
	isOutOfReach,
} from '@/features/instance/config/agent/agentMembers';
import type { Instance } from '@/integrations/api/api.patch';
import { describe, expect, it } from 'vitest';

const instance = (id: string, fields: Partial<Instance> = {}) =>
	({
		id,
		name: id,
		status: 'RUNNING',
		version: '5.4.6',
		instanceFqdn: `${id}.example.test`,
		operationsApiPort: 9925,
		operationsApiSecure: true,
		...fields,
	}) as Instance;

describe('agentMembers', () => {
	it('gives each instance its own target, in name order, without the ones that are gone', () => {
		const members = agentMembers([
			instance('ins-1', { name: 'zeta' }),
			instance('ins-2', { name: 'alpha' }),
			instance('ins-3', { status: 'TERMINATED' }),
		]);
		expect(members.map(({ target }) => [target.entityId, target.label])).toEqual([['ins-2', 'alpha'], [
			'ins-1',
			'zeta',
		]]);
	});

	it.each([
		['stopped', { status: 'STOPPED' }, /isn't running/],
		['too old', { version: '5.1.9' }, /runs Harper 5\.1\.9/],
		['without an address', { instanceFqdn: undefined }, /doesn't have an address/],
	])('says why one that is %s has no agent', (_, fields, reason) => {
		expect(agentMembers([instance('ins-1', fields as Partial<Instance>)])[0].unavailable).toMatch(reason);
	});

	it('leaves an instance whose version is not reported to Harper', () => {
		expect(agentMembers([instance('ins-1', { version: undefined })])[0].unavailable).toBeUndefined();
	});
});

it.each([
	['running', [instance('ins-1')], false],
	['stopped', [instance('ins-1', { status: 'STOPPED' })], true],
	['no longer listed', [instance('ins-2')], true],
	['in a list Studio has not got', [], false],
])('tells whether an instance that is %s is out of reach: %s', (_, instances, expected) => {
	expect(isOutOfReach(agentMembers(instances), 'ins-1')).toBe(expected);
});

it('looks at every live member for the menu', () => {
	const old = instance('ins-1', { version: '5.1.0' });
	expect(anyMemberSupportsAgent([old, instance('ins-2')])).toBe(true);
	expect(anyMemberSupportsAgent([old, instance('ins-2', { status: 'REMOVED' })])).toBe(false);
	expect(anyMemberSupportsAgent(undefined)).toBe(false);
});

it('names an instance by what it has', () => {
	expect(instanceLabel({ id: 'ins-1', name: '', instanceFqdn: 'a.example.test' })).toBe('a.example.test');
	expect(instanceLabel({ id: 'ins-1', name: '', instanceFqdn: '' })).toBe('ins-1');
});
