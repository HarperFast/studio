import {
	changeColumns,
	changeRows,
	HIDDEN,
	hideCredentials,
	isCredentialName,
	WHOLE_VALUE,
} from '@/features/admin/audit/auditChanges';
import { describe, expect, it } from 'vitest';

describe('isCredentialName', () => {
	it.each([
		'tempPassword',
		'password',
		'cloneToken',
		'accessToken',
		'secret',
		'secretHash',
		'apiKey',
		'api_key',
		'STRIPE_SECRET_KEY',
		'privateKey',
		'credentials',
		'Authorization',
		'cookie',
		'passphrase',
		'token_pat',
		'cookieSid',
		'secretFormat',
		'APIToken',
	])('%s holds a credential', (name) => {
		expect(isCredentialName(name)).toBe(true);
	});

	it.each([
		'apiTokenId',
		'tokenIds',
		'expiresAt',
		'revokedAt',
		'passwordResetAt',
		'apiTokenID',
		'tokenExpiresAt',
		'tokenCount',
		'maxTokens',
		'PASSWORD_MIN_LENGTH',
		'FABRIC_ADMIN_API_TOKEN_TTL_MINUTES',
		'priceUsd',
		'HOST_SSH_KEYS',
		'AGENT_SLACK_CONFIDENCE_FLOOR',
		'role',
		'value',
	])('%s does not', (name) => {
		expect(isCredentialName(name)).toBe(false);
	});
});

describe('hideCredentials', () => {
	it('hides credential values at any depth, inside arrays too', () => {
		expect(hideCredentials({
			name: 'ins-1',
			tempPassword: 'hunter2',
			nested: { cloneToken: 'ct-abc', keep: 'yes' },
			list: [{ apiKey: 'k-1', id: 'a' }, 'plain'],
			secrets: ['s-1', 's-2'],
			credentials: { user: 'u', password: 'p' },
		})).toEqual({
			name: 'ins-1',
			tempPassword: HIDDEN,
			nested: { cloneToken: HIDDEN, keep: 'yes' },
			list: [{ apiKey: HIDDEN, id: 'a' }, 'plain'],
			secrets: HIDDEN,
			credentials: HIDDEN,
		});
	});

	it('keeps counts and nulls readable, which hold no secret', () => {
		expect(hideCredentials({ maxTokens: 4096, token: null })).toEqual({ maxTokens: 4096, token: null });
	});

	it('hides a credential that happens to be a number or a boolean', () => {
		expect(hideCredentials({ apiKey: 123456, port: 9925 })).toEqual({ apiKey: HIDDEN, port: 9925 });
		expect(hideCredentials({ apiKey: true, secret: false, dryRun: true })).toEqual({
			apiKey: HIDDEN,
			secret: HIDDEN,
			dryRun: true,
		});
	});
});

describe('changeColumns', () => {
	it.each([
		['CREATE', null, ['after']],
		['DELETE', { name: 'x' }, ['before']],
		['UPDATE', { name: 'x' }, ['before', 'after']],
		['OPERATION', null, ['after']],
		['OPERATION', {}, ['after']],
		['OPERATION', { role: 'fabric_staff' }, ['before', 'after']],
		['OPERATION', ['clu-1'], ['before', 'after']],
		['OPERATION', [], ['before', 'after']],
		['OPERATION', false, ['before', 'after']],
		['OPERATION', undefined, ['after']],
		['SOMETHING_NEW', null, ['before', 'after']],
	])('%s with from %j shows %j', (action, from, columns) => {
		expect(changeColumns({ action, from })).toEqual(columns);
	});
});

describe('changeRows', () => {
	const owner = { table: 'Plan', recordId: 'pln-1' };

	it('pairs each attribute either side carries, in the order the entry lists them', () => {
		expect(changeRows({ ...owner, from: { priceUsd: 10, status: 'ACTIVE' }, to: { priceUsd: 12, name: 'Pro' } }))
			.toEqual([
				{ attribute: 'priceUsd', before: 10, after: 12 },
				{ attribute: 'status', before: 'ACTIVE' },
				{ attribute: 'name', after: 'Pro' },
			]);
	});

	it('keeps a null that was recorded apart from an attribute that was not', () => {
		expect(changeRows({ ...owner, from: { description: null }, to: { description: 'set' } })).toEqual([
			{ attribute: 'description', before: null, after: 'set' },
		]);
		expect(changeRows({ ...owner, from: null, to: null })).toEqual([]);
	});

	it('shows a value that is not an object of attributes as one row', () => {
		expect(changeRows({ ...owner, from: null, to: 'restart' })).toEqual([{ attribute: WHOLE_VALUE, after: 'restart' }]);
	});

	it('hides credentials before pairing', () => {
		expect(changeRows({ ...owner, from: { tempPassword: 'old' }, to: { tempPassword: 'new' } })).toEqual([
			{ attribute: 'tempPassword', before: HIDDEN, after: HIDDEN },
		]);
	});

	it('hides the value of a Configuration key whose name says it is a credential', () => {
		const secretKey = { table: 'Configuration', recordId: 'STRIPE_SECRET_KEY' };
		expect(changeRows({ ...secretKey, from: { value: 'sk_old' }, to: { value: 'sk_new', description: 'Stripe' } }))
			.toEqual([
				{ attribute: 'value', before: HIDDEN, after: HIDDEN },
				{ attribute: 'description', after: 'Stripe' },
			]);
		expect(
			changeRows({ table: 'Configuration', recordId: 'TRIAL_DURATION_DAYS', from: { value: 14 }, to: { value: 30 } }),
		)
			.toEqual([{ attribute: 'value', before: 14, after: 30 }]);
		expect(changeRows({ ...secretKey, from: null, to: 'sk_raw' })).toEqual([{ attribute: WHOLE_VALUE, after: HIDDEN }]);
		expect(changeRows({ ...secretKey, from: { value: false }, to: { value: true } })).toEqual([
			{ attribute: 'value', before: HIDDEN, after: HIDDEN },
		]);
		expect(changeRows({ ...secretKey, from: { value: null }, to: { value: 'sk_new' } })).toEqual([
			{ attribute: 'value', before: null, after: HIDDEN },
		]);
	});

	it('reads only the attributes an entry carries, never inherited ones', () => {
		expect(changeRows({ ...owner, from: { toString: 'v1' }, to: {} })).toEqual([{
			attribute: 'toString',
			before: 'v1',
		}]);
	});
});
