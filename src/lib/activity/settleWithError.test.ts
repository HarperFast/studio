import { RestartUnconfirmedError } from '@/integrations/api/instance/status/restartUnconfirmed';
import { OUTCOME_UNKNOWN_TITLE, UNANSWERED_WRITE_MESSAGE } from '@/integrations/api/unansweredWrite';
import { forgetActivities, getActivities, startActivity } from '@/lib/activity/activityStore';
import { settleWithError } from '@/lib/activity/settleWithError';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const restart = { method: 'post', data: '{"operation":"restart"}' } as InternalAxiosRequestConfig;

function answered(status: number, data: unknown) {
	return new AxiosError(`Request failed with status code ${status}`, undefined, restart, undefined, {
		status,
		statusText: '',
		data,
		headers: {},
		config: restart,
	});
}

function settled(error: unknown) {
	settleWithError(startActivity({ title: 'Restarting Production' }), error);
	const [{ state, label, detail, serverMessage }] = getActivities();
	return { state, label, detail, serverMessage };
}

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	forgetActivities();
	vi.restoreAllMocks();
});

it.each([
	['a write nobody answered', new AxiosError('Network Error', AxiosError.ERR_NETWORK, restart)],
	['a write a proxy gave up on', answered(504, 'Gateway Timeout')],
])('never calls %s a failure', (_, error) => {
	expect(settled(error)).toEqual({
		state: 'unknown',
		label: OUTCOME_UNKNOWN_TITLE,
		detail: UNANSWERED_WRITE_MESSAGE,
		serverMessage: undefined,
	});
});

it('says a restart Studio did not see back is not back yet', () => {
	expect(settled(new RestartUnconfirmedError(undefined))).toMatchObject({ state: 'unknown', label: 'Not back yet' });
});

it("gives a refusal's own words as the server's, which are not stored", () => {
	expect(settled(answered(403, { error: 'This operation is restricted to super users' }))).toEqual({
		state: 'failed',
		label: undefined,
		detail: undefined,
		serverMessage: 'This operation is restricted to super users',
	});
});

it('reports the error to RUM, as the global handler it replaces does', () => {
	const error = answered(500, { error: 'Broken' });
	settled(error);
	expect(console.error).toHaveBeenCalledExactlyOnceWith(error);
});
