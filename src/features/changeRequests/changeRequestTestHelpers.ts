import { apiClient } from '@/config/apiClient';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

/**
 * Test-only: a stand-in for central-manager's change-request API (central-manager#1315), installed as `apiClient`'s
 * adapter. It answers the way #1315 specifies: 404 for an id it doesn't hold, an approve or cancel that moves a
 * pending request on, a repeated approve that answers the first outcome, and 409 for a decision on a request that
 * already ended another way. A billed approve must name the monthly price shown (`expectedMonthlyUsd`): 400 without
 * it, 409 when the price has changed since, and 409 for a billed change with no price at all.
 */

export const ORGANIZATION_ID = 'org-qpz5akmyrp1d0opj';
export const CHANGE_REQUEST_ID = '86b2f0a4-3c1e-4f7d-9b0e-2a6d5c8e1f43';
export const NEW_CLUSTER_ID = 'clu-tc9pqw20vrks2zik';
const HOUR = 60 * 60_000;

type RawChangeRequest = Record<string, unknown>;

export function createRequestFixture(overrides: RawChangeRequest = {}): RawChangeRequest {
	return {
		id: CHANGE_REQUEST_ID,
		organizationId: ORGANIZATION_ID,
		kind: 'CREATE',
		status: 'PENDING',
		createdAt: new Date(Date.now() - HOUR).toISOString(),
		expiresAt: new Date(Date.now() + 23 * HOUR).toISOString(),
		decidedAt: null,
		summary: {
			clusterName: 'shop',
			version: '5.4.2',
			regions: [{
				regionId: 'reg-us-east',
				region: 'us-east',
				latency: 'Low latency',
				before: null,
				after: { planId: 'plan-pro', planName: 'Pro', instances: 2 },
			}],
		},
		price: { monthlyUsd: 240, termMonths: 12, termUsd: 2880 },
		hasPaymentMethod: true,
		result: null,
		error: null,
		...overrides,
	};
}

export function updateRequestFixture(overrides: RawChangeRequest = {}): RawChangeRequest {
	return createRequestFixture({
		kind: 'UPDATE',
		clusterId: 'clu-existing0000001',
		summary: {
			clusterName: 'shop',
			regions: [
				{
					regionId: 'reg-us-east',
					region: 'us-east',
					before: { planId: 'plan-pro', planName: 'Pro', instances: 2 },
					after: { planId: 'plan-pro', planName: 'Pro', instances: 4 },
				},
				{
					regionId: 'reg-eu-west',
					region: 'eu-west',
					before: null,
					after: { planId: 'plan-pro', planName: 'Pro', instances: 2 },
				},
			],
		},
		price: { monthlyUsd: 480, previousMonthlyUsd: 240, termMonths: 12, termUsd: 5760 },
		...overrides,
	});
}

type Failure = { status: number; data?: unknown } | 'network';

export interface FakeCentralManager {
	requests: Map<string, RawChangeRequest>;
	organization: Record<string, unknown>;
	calls: { method: string; url: string }[];
	/** Each approve's JSON body, or `undefined` when it sent none. */
	approveBodies: unknown[];
	/** The next call to `method url` fails this way, once. */
	failNext(method: string, url: string, failure: Failure): void;
	/** What an approve of a pending request ends in. */
	approveOutcome: 'APPLIED' | 'FAILED' | 'APPLYING';
}

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
	const response = { data, status, statusText: String(status), headers: {}, config };
	if (status >= 400) {
		throw new AxiosError(
			`Request failed with status code ${status}`,
			status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
			config,
			undefined,
			response,
		);
	}
	return response;
}

export function installFakeCentralManager(): FakeCentralManager {
	const failures = new Map<string, Failure>();
	const fake: FakeCentralManager = {
		requests: new Map(),
		organization: {
			id: ORGANIZATION_ID,
			name: 'Acme',
			type: 'SELF_SERVICE',
			stripeId: 'cus_1',
			billing: { paymentMethod: { brand: 'visa', last4: '4242', status: 'pass' } },
		},
		calls: [],
		approveBodies: [],
		approveOutcome: 'APPLIED',
		failNext(method, url, failure) {
			failures.set(`${method.toUpperCase()} ${url}`, failure);
		},
	};

	apiClient.defaults.adapter = async (config) => {
		const method = (config.method ?? 'get').toUpperCase();
		const url = config.url ?? '';
		fake.calls.push({ method, url });
		const failure = failures.get(`${method} ${url}`);
		if (failure) {
			failures.delete(`${method} ${url}`);
			if (failure === 'network') {
				throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
			}
			return respond(config, failure.status, failure.data ?? { title: `Refused with ${failure.status}` });
		}

		if (method === 'GET' && url === `/Organization/${ORGANIZATION_ID}`) {
			return respond(config, 200, fake.organization);
		}
		const cluster = /^\/Cluster\/([\w-]+)$/.exec(url);
		if (method === 'GET' && cluster) {
			return respond(config, 200, {
				id: cluster[1],
				organizationId: ORGANIZATION_ID,
				name: 'shop',
				status: 'PROVISIONING',
				instances: [],
			});
		}
		const match = /^\/ClusterChangeRequest\/([^/]+)(\/approve)?$/.exec(url);
		const record = match && fake.requests.get(match[1]);
		if (!match || !record) {
			return respond(config, 404, { title: 'Not found' });
		}
		if (method === 'GET' && !match[2]) {
			return respond(config, 200, record);
		}
		if (method === 'POST' && match[2]) {
			const body: unknown = typeof config.data === 'string' && config.data ? JSON.parse(config.data) : config.data;
			fake.approveBodies.push(body);
			const refusal = record.status === 'PENDING' && priceRefusal(record, body);
			if (refusal) {
				return respond(config, refusal.status, { title: refusal.title });
			}
			if (record.status === 'PENDING') {
				const applied = fake.approveOutcome !== 'FAILED';
				Object.assign(record, {
					status: fake.approveOutcome,
					decidedAt: new Date().toISOString(),
					result: applied ? { clusterId: record.clusterId ?? NEW_CLUSTER_ID, workflowId: 'wf-1' } : null,
					error: applied ? null : 'The plan is no longer offered in us-east.',
				});
			}
			return record.status === 'CANCELLED' || record.status === 'EXPIRED'
				? respond(config, 409, { title: `This change request is ${String(record.status).toLowerCase()}` })
				: respond(config, 200, record);
		}
		if (method === 'DELETE' && !match[2]) {
			if (record.status !== 'PENDING') {
				return respond(config, 409, { title: 'This change request is not pending' });
			}
			Object.assign(record, { status: 'CANCELLED', decidedAt: new Date().toISOString() });
			return respond(config, 200, record);
		}
		return respond(config, 405, { title: 'Method not allowed' });
	};
	return fake;
}

/** Central-manager's check on a billed approve: the body names the monthly price shown, and nothing else. */
function priceRefusal(record: RawChangeRequest, body: unknown): { status: number; title: string } | undefined {
	const price = record.price as { monthlyUsd?: number | null; contractedRate?: boolean } | null | undefined;
	const named = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
	if (named && Object.keys(named).some((key) => key !== 'expectedMonthlyUsd')) {
		return { status: 400, title: 'Only expectedMonthlyUsd may be sent' };
	}
	if (!price || price.contractedRate || price.monthlyUsd === 0) {
		return undefined;
	}
	if (price.monthlyUsd === null || price.monthlyUsd === undefined) {
		return { status: 409, title: 'This change has no price Studio can show' };
	}
	if (named?.expectedMonthlyUsd === undefined) {
		return { status: 400, title: 'expectedMonthlyUsd is required for a billed change' };
	}
	return named.expectedMonthlyUsd === price.monthlyUsd
		? undefined
		: {
			status: 409,
			title: `The price has changed to $${price.monthlyUsd} a month since it was shown; review it again`,
		};
}
