import { reportedReplicationNodes } from '@/integrations/api/replication';
import { describe, expect, it } from 'vitest';
import {
	describePendingConfiguration,
	MAY_BE_PENDING,
	MAY_BE_PENDING_BESIDE_REFUSAL,
	type PendingConfigurationParams,
} from './describePendingConfiguration';

const member = (id: string, status = 'RUNNING') => ({ id, status, replicationFqdn: `${id}-repl.example.com` });
const node = (id: string) => `${id}-repl.example.com`;

// ins-a was restarted; ins-b and ins-c were not.
function pending(overrides: Partial<PendingConfigurationParams> = {}) {
	return describePendingConfiguration({
		allInstances: [member('ins-a'), member('ins-b'), member('ins-c')],
		restartedIds: new Set(['ins-a']),
		ownWriteRefused: new Map(),
		refusingNodes: new Set(),
		fanOutNodes: new Set([node('ins-b'), node('ins-c')]),
		...overrides,
	});
}

describe('describePendingConfiguration', () => {
	it('keeps the plain note when no member not restarted refused', () => {
		expect(pending()).toBe(MAY_BE_PENDING);
	});

	it('words it to leave out the refusers when some members not restarted refused', () => {
		expect(pending({ refusingNodes: new Set([node('ins-b')]) })).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
		expect(pending({ ownWriteRefused: new Map([['ins-c', true]]) })).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
	});

	describe('leaves it out when every member not restarted refused', () => {
		it.each([
			['each through the fan-out', { refusingNodes: new Set([node('ins-b'), node('ins-c')]) }],
			['each through its own write', { ownWriteRefused: new Map([['ins-b', true], ['ins-c', true]]) }],
			['one each way', { refusingNodes: new Set([node('ins-b')]), ownWriteRefused: new Map([['ins-c', true]]) }],
		])('%s', (_label, overrides) => {
			expect(pending(overrides)).toBeUndefined();
		});

		it('matching a refusing node to its member whatever the case of either', () => {
			expect(pending({
				allInstances: [member('ins-a'), { ...member('ins-b'), replicationFqdn: 'INS-B-REPL.example.com' }],
				refusingNodes: new Set([node('ins-b')]),
				fanOutNodes: new Set([node('ins-b')]),
			})).toBeUndefined();
		});

		it('including a refusing node the cluster does not list', () => {
			expect(pending({
				restartedIds: new Set(['ins-a', 'ins-b', 'ins-c']),
				refusingNodes: new Set(['outside-peer.example.com']),
				fanOutNodes: new Set([node('ins-b'), node('ins-c'), 'outside-peer.example.com']),
			})).toBeUndefined();
		});

		it('or there is none', () => {
			expect(pending({ restartedIds: new Set(['ins-a', 'ins-b', 'ins-c']) })).toBeUndefined();
		});
	});

	it('never counts a member Studio restarted, whatever the fan-out said for it', () => {
		expect(pending({
			restartedIds: new Set(['ins-a', 'ins-b']),
			refusingNodes: new Set([node('ins-c')]),
			fanOutNodes: new Set([node('ins-a'), node('ins-b'), node('ins-c')]),
		})).toBeUndefined();
	});

	it('knows a member it restarted in the fan-out answer whatever the case of its name', () => {
		expect(pending({
			allInstances: [{ ...member('ins-a'), replicationFqdn: 'INS-A-REPL.example.com' }, member('ins-b')],
			refusingNodes: new Set([node('ins-b')]),
			fanOutNodes: new Set([node('ins-a'), node('ins-b')]),
		})).toBeUndefined();
	});

	it.each(['TERMINATING', 'TERMINATED', 'REMOVED'])('leaves out a %s member, even one the fan-out reached', status => {
		expect(pending({
			allInstances: [member('ins-a'), member('ins-b'), member('ins-c', status)],
			refusingNodes: new Set([node('ins-b')]),
		})).toBeUndefined();
	});

	it.each(['STOPPED', 'RUNNING', undefined])('counts a %s member Studio did not restart', status => {
		expect(pending({
			allInstances: [member('ins-a'), member('ins-b'), { ...member('ins-c'), status }],
			refusingNodes: new Set([node('ins-b')]),
		})).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
	});

	it('counts a member with no replication name, which no fan-out refusal can match', () => {
		expect(pending({
			allInstances: [member('ins-a'), member('ins-b'), { id: 'ins-c', status: 'RUNNING' }],
			refusingNodes: new Set([node('ins-b')]),
			fanOutNodes: new Set([node('ins-b')]),
		})).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
	});

	it('counts a node the cluster does not list that the fan-out reached and that did not refuse', () => {
		expect(pending({
			refusingNodes: new Set([node('ins-b'), node('ins-c')]),
			fanOutNodes: new Set([node('ins-b'), node('ins-c'), 'far-peer.example.com']),
		})).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
	});

	describe("when Studio's own write to a member failed", () => {
		it('counts it as holding the change unless that write was refused, whatever the fan-out said', () => {
			expect(pending({
				refusingNodes: new Set([node('ins-b'), node('ins-c')]),
				ownWriteRefused: new Map([['ins-c', false]]),
			})).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
		});

		it('counts its refusal over a fan-out that only failed to reach it', () => {
			expect(pending({
				refusingNodes: new Set([node('ins-b')]),
				ownWriteRefused: new Map([['ins-c', true]]),
			})).toBeUndefined();
		});
	});

	describe('keeps it when the fan-out may have reached nodes it did not name', () => {
		const everyMemberRefused = {
			refusingNodes: new Set([node('ins-b')]),
			ownWriteRefused: new Map([['ins-c', true]]),
		};

		it('because it got no answer', () => {
			expect(pending({ ...everyMemberRefused, fanOutNodes: undefined })).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
		});

		it('because an entry in its answer has no node name', () => {
			const fanOutNodes = reportedReplicationNodes({
				message: 'ok',
				replicated: [
					{ node: node('ins-b'), status: 'failed', reason: 'Error: ClientError: Cannot set x', statusCode: 409 },
					{ status: 'failed', reason: 'Error: connect ECONNREFUSED 10.0.3.7:9933' },
				],
			});

			expect(pending({ ...everyMemberRefused, fanOutNodes })).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
		});

		it('and still names a refusing node it did report that the cluster does not list', () => {
			expect(pending({
				restartedIds: new Set(['ins-a', 'ins-b', 'ins-c']),
				refusingNodes: new Set(['outside-peer.example.com']),
				fanOutNodes: undefined,
			})).toBe(MAY_BE_PENDING_BESIDE_REFUSAL);
		});
	});
});
