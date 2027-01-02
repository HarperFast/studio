import { describe, expect, it } from 'vitest';
import { terminateRefusal } from './terminateRefusal';

describe(terminateRefusal, () => {
	it.each(['PROVISIONING', 'UPDATING', 'STARTING', 'STOPPING', 'RESTARTING'])(
		'refuses %s, as central manager does',
		(status) => {
			expect(terminateRefusal(status)).toMatch(/^Available once /);
		},
	);

	it.each(['RUNNING', 'STOPPED', 'PARTIAL', 'FAILED', 'TERMINATING', undefined, '', 'constructor'])(
		'offers it in %s',
		(status) => {
			expect(terminateRefusal(status)).toBeUndefined();
		},
	);
});
