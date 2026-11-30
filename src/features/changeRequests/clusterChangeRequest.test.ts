import { apiClient } from '@/config/apiClient';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	CHANGE_REQUEST_ID,
	createRequestFixture,
	type FakeCentralManager,
	installFakeCentralManager,
	NEW_CLUSTER_ID,
	updateRequestFixture,
} from './changeRequestTestHelpers';
import {
	approveClusterChangeRequest,
	cancelClusterChangeRequest,
	changedClusterId,
	changeRequestPollInterval,
	expectedMonthlyUsd,
	getClusterChangeRequest,
	isValidChangeRequestId,
	lacksShownPrice,
	parseClusterChangeRequest,
	UnreadableChangeRequestError,
} from './clusterChangeRequest';

const originalAdapter = apiClient.defaults.adapter;
let cm: FakeCentralManager;

beforeEach(() => {
	cm = installFakeCentralManager();
});

afterEach(() => {
	apiClient.defaults.adapter = originalAdapter;
});

describe('parseClusterChangeRequest', () => {
	it('reads a new cluster, its regions, price and dates', () => {
		const raw = createRequestFixture();
		const parsed = parseClusterChangeRequest(raw, CHANGE_REQUEST_ID)!;

		expect(parsed).toMatchObject({
			id: CHANGE_REQUEST_ID,
			kind: 'CREATE',
			status: 'PENDING',
			clusterName: 'shop',
			version: '5.4.2',
			price: { monthlyUsd: 240, termMonths: 12, termUsd: 2880 },
			hasPaymentMethod: true,
			expiresAt: Date.parse(raw.expiresAt as string),
		});
		expect(parsed.regions).toEqual([{
			regionId: 'reg-us-east',
			region: 'us-east',
			latency: 'Low latency',
			before: null,
			after: { planId: 'plan-pro', planName: 'Pro', instances: 2 },
		}]);
	});

	it('reads an update with before and after per region, and epoch-millisecond dates', () => {
		const parsed = parseClusterChangeRequest(
			updateRequestFixture({ expiresAt: 1_800_000_000_000 }),
			CHANGE_REQUEST_ID,
		)!;

		expect(parsed.kind).toBe('UPDATE');
		expect(parsed.expiresAt).toBe(1_800_000_000_000);
		expect(parsed.price?.previousMonthlyUsd).toBe(240);
		expect(parsed.regions.map(({ before, after }) => [before?.instances, after?.instances])).toEqual([
			[2, 4],
			[undefined, 2],
		]);
	});

	it.each([
		['another id', { id: 'someone-elses' }],
		['no organization', { organizationId: undefined }],
		['an unknown kind', { kind: 'DELETE' }],
		['an unknown status', { status: 'APPROVED' }],
	])('refuses a body with %s', (_label, overrides) => {
		expect(parseClusterChangeRequest(createRequestFixture(overrides), CHANGE_REQUEST_ID)).toBeUndefined();
	});

	it.each([null, 'PENDING', [], 42])('refuses %j', (body) => {
		expect(parseClusterChangeRequest(body, CHANGE_REQUEST_ID)).toBeUndefined();
	});

	it('reads a contracted rate as no list price', () => {
		const parsed = parseClusterChangeRequest(
			createRequestFixture({ price: { contractedRate: true } }),
			CHANGE_REQUEST_ID,
		)!;

		expect(parsed.price).toBeNull();
		expect(parsed.contractedRate).toBe(true);
	});

	it('reads why the last approval of a pending request was refused, with its status', () => {
		const parsed = parseClusterChangeRequest(
			createRequestFixture({ error: 'A payment method is required', errorStatus: 402 }),
			CHANGE_REQUEST_ID,
		)!;

		expect(parsed).toMatchObject({ status: 'PENDING', error: 'A payment method is required', errorStatus: 402 });
	});

	it('drops what it cannot read and keeps the rest', () => {
		const parsed = parseClusterChangeRequest(
			createRequestFixture({
				expiresAt: 'tomorrow',
				price: { monthlyUsd: -5 },
				hasPaymentMethod: 'yes',
				summary: { clusterName: 7, regions: [null, { region: '' }, { regionId: 'reg-x', after: 'big' }] },
			}),
			CHANGE_REQUEST_ID,
		)!;

		expect(parsed.expiresAt).toBeUndefined();
		expect(parsed.price).toBeNull();
		expect(parsed.hasPaymentMethod).toBeUndefined();
		expect(parsed.clusterName).toBeUndefined();
		expect(parsed.regions).toEqual([{ regionId: 'reg-x', region: 'reg-x', before: null, after: null }]);
	});

	it('names the changed cluster: the result once there is one, else the cluster being changed', () => {
		const update = parseClusterChangeRequest(updateRequestFixture(), CHANGE_REQUEST_ID)!;
		const created = parseClusterChangeRequest(
			createRequestFixture({ status: 'APPLIED', result: { clusterId: NEW_CLUSTER_ID } }),
			CHANGE_REQUEST_ID,
		)!;

		expect(changedClusterId(update)).toBe('clu-existing0000001');
		expect(changedClusterId(created)).toBe(NEW_CLUSTER_ID);
	});
});

describe('isValidChangeRequestId', () => {
	it.each([CHANGE_REQUEST_ID, 'abc_DEF-123'])('accepts %s', (id) => {
		expect(isValidChangeRequestId(id)).toBe(true);
	});

	it.each(['', '..', '../Organization', 'a/b', 'a?b', '-leading', 'x'.repeat(129), undefined])('refuses %j', (id) => {
		expect(isValidChangeRequestId(id)).toBe(false);
	});
});

describe('the change-request client', () => {
	it('reads a request by its id', async () => {
		cm.requests.set(CHANGE_REQUEST_ID, createRequestFixture());

		const lookup = await getClusterChangeRequest(CHANGE_REQUEST_ID);

		expect(lookup.found && lookup.changeRequest.status).toBe('PENDING');
		expect(cm.calls).toEqual([{ method: 'GET', url: `/ClusterChangeRequest/${CHANGE_REQUEST_ID}` }]);
	});

	it('reads a 404 as not found: an unknown id and another account’s request look the same', async () => {
		await expect(getClusterChangeRequest(CHANGE_REQUEST_ID)).resolves.toEqual({ found: false });
	});

	it('answers not found for a malformed id without asking central-manager', async () => {
		await expect(getClusterChangeRequest('../Organization')).resolves.toEqual({ found: false });
		expect(cm.calls).toEqual([]);
	});

	it('throws for a body it cannot read, rather than showing part of a change', async () => {
		cm.requests.set(CHANGE_REQUEST_ID, createRequestFixture({ status: 'SOMETHING_NEW' }));

		await expect(getClusterChangeRequest(CHANGE_REQUEST_ID)).rejects.toBeInstanceOf(UnreadableChangeRequestError);
	});

	it('throws any other failure', async () => {
		cm.failNext('GET', `/ClusterChangeRequest/${CHANGE_REQUEST_ID}`, { status: 500 });

		await expect(getClusterChangeRequest(CHANGE_REQUEST_ID)).rejects.toMatchObject({ response: { status: 500 } });
	});

	it('approves with a POST to /approve and no timeout, and returns the request as it now stands', async () => {
		cm.requests.set(CHANGE_REQUEST_ID, createRequestFixture());
		let timeout: number | undefined;
		const adapter = apiClient.defaults.adapter as (config: { timeout?: number }) => unknown;
		apiClient.defaults.adapter = ((config: { timeout?: number }) => {
			timeout = config.timeout;
			return adapter(config);
		}) as typeof apiClient.defaults.adapter;

		const approved = await approveClusterChangeRequest(CHANGE_REQUEST_ID, 240);

		expect(cm.calls.at(-1)).toEqual({ method: 'POST', url: `/ClusterChangeRequest/${CHANGE_REQUEST_ID}/approve` });
		expect(timeout).toBe(0);
		expect(cm.approveBodies).toEqual([{ expectedMonthlyUsd: 240 }]);
		expect(approved).toMatchObject({ status: 'APPLIED', result: { clusterId: NEW_CLUSTER_ID } });
	});

	it('fails a decision whose answer it cannot read', async () => {
		cm.requests.set(CHANGE_REQUEST_ID, createRequestFixture());
		cm.failNext('POST', `/ClusterChangeRequest/${CHANGE_REQUEST_ID}/approve`, { status: 200, data: { ok: true } });

		await expect(approveClusterChangeRequest(CHANGE_REQUEST_ID)).rejects.toBeInstanceOf(UnreadableChangeRequestError);
	});

	it.each([
		['approve', approveClusterChangeRequest],
		['cancel', cancelClusterChangeRequest],
	])('refuses to %s a malformed id without asking central-manager', async (_label, decide) => {
		await expect(decide('../Organization')).rejects.toThrow('Not a change request id');
		expect(cm.calls).toEqual([]);
	});

	it('cancels with a DELETE', async () => {
		cm.requests.set(CHANGE_REQUEST_ID, createRequestFixture());

		const cancelled = await cancelClusterChangeRequest(CHANGE_REQUEST_ID);

		expect(cm.calls.at(-1)).toEqual({ method: 'DELETE', url: `/ClusterChangeRequest/${CHANGE_REQUEST_ID}` });
		expect(cancelled?.status).toBe('CANCELLED');
	});
});

describe('the price an approval names', () => {
	const read = (price: unknown) => parseClusterChangeRequest(createRequestFixture({ price }), CHANGE_REQUEST_ID)!;

	it('is the monthly price shown, for a billed change', () => {
		expect(expectedMonthlyUsd(read({ monthlyUsd: 83.33, termMonths: 3, termUsd: 250 }))).toBe(83.33);
	});

	it.each([
		['a free change', { monthlyUsd: 0 }],
		['a contracted rate', { currency: 'USD', contractedRate: true, regions: [], note: 'Contracted' }],
	])('is none for %s', (_label, price) => {
		expect(expectedMonthlyUsd(read(price))).toBeUndefined();
		expect(lacksShownPrice(read(price))).toBe(false);
	});

	it('is missing for a billed change central-manager cannot price, which then cannot be approved here', () => {
		const unpriced = read({ monthlyUsd: null, termMonths: null });

		expect(expectedMonthlyUsd(unpriced)).toBeUndefined();
		expect(lacksShownPrice(unpriced)).toBe(true);
	});
});

describe('changeRequestPollInterval', () => {
	const lookup = (status: string) => ({
		found: true as const,
		changeRequest: parseClusterChangeRequest(createRequestFixture({ status }), CHANGE_REQUEST_ID)!,
	});

	it('follows an approved change closely and re-reads a pending one now and then', () => {
		expect(changeRequestPollInterval(lookup('APPLYING'))).toBe(2_000);
		expect(changeRequestPollInterval(lookup('PENDING'))).toBe(30_000);
	});

	it('slows down once central-manager says the outcome is not yet known', () => {
		const changeRequest = parseClusterChangeRequest(
			createRequestFixture({ status: 'APPLYING', outcomeUnknown: true }),
			CHANGE_REQUEST_ID,
		)!;

		expect(changeRequestPollInterval({ found: true, changeRequest })).toBe(30_000);
	});

	it.each(['APPLIED', 'FAILED', 'CANCELLED', 'EXPIRED'])('stops once the request is %s', (status) => {
		expect(changeRequestPollInterval(lookup(status))).toBe(false);
	});

	it('stops for a request that was not found', () => {
		expect(changeRequestPollInterval({ found: false })).toBe(false);
	});
});
