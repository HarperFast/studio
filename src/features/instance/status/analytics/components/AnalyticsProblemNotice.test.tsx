// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyticsProblem } from '../hooks/useAnalyticsCapability';
import { AnalyticsProblemNotice } from './AnalyticsProblemNotice';

let canOpenConfig = true;
vi.mock('@/hooks/usePermissions', () => ({ useInstanceManagePermission: () => canOpenConfig }));
vi.mock('@tanstack/react-router', () => ({
	useParams: () => ({ organizationId: 'org-1', clusterId: 'clu-1' }),
	Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const retry = vi.fn();
const onOpenOverview = vi.fn();

function show(
	problem: AnalyticsProblem,
	{ entityType = 'instance', supported = false, isFetching = false }: {
		entityType?: 'cluster' | 'instance';
		supported?: boolean;
		isFetching?: boolean;
	} = {},
) {
	render(
		<AnalyticsProblemNotice
			problem={problem}
			capability={{ supported, isFetching, retry }}
			instanceParams={{ instanceClient: {} as never, entityId: 'inst-A' as never, entityType }}
			onOpenOverview={onOpenOverview}
		/>,
	);
	return screen.getByRole(/^(maybe-)?off$/.test(problem.kind) ? 'status' : 'alert').textContent ?? '';
}

function answered(status: number, data: unknown) {
	return new AxiosError('failed', 'ERR', undefined, undefined, { status, data } as AxiosResponse);
}

const actions = () => screen.queryAllByRole('button').concat(screen.queryAllByRole('link')).map((el) => el.textContent);

beforeEach(() => {
	canOpenConfig = true;
	retry.mockClear();
	onOpenOverview.mockClear();
});
afterEach(cleanup);

describe('AnalyticsProblemNotice', () => {
	it('names the version it needs and the one it found, with nothing to retry', () => {
		const text = show({ kind: 'too-old', version: '4.5.43' }, { entityType: 'cluster' });
		expect(text).toContain('These charts need Harper 4.6 or later');
		expect(text).toContain('This cluster runs Harper 4.5.43.');
		expect(actions()).toEqual([]);
	});

	it('tells a refused sign-in to sign in again', () => {
		expect(show({ kind: 'sign-in-refused' })).toContain('Sign out, sign in again, then retry.');
		expect(actions()).toEqual(['Retry']);
	});

	it('tells a refused role what to ask for and what still works', () => {
		const text = show({ kind: 'role-refused' });
		expect(text).toContain("Your role can't read analytics");
		expect(text).toContain('get_analytics');
		expect(text).toContain("The Overview tab doesn't use analytics, so it isn't affected.");
		expect(actions()).toEqual(['Retry', 'Open Overview']);
	});

	it('runs its actions', () => {
		show({ kind: 'role-refused' });
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(retry).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole('button', { name: 'Open Overview' }));
		expect(onOpenOverview).toHaveBeenCalledTimes(1);
	});

	describe('analytics turned off', () => {
		it('names the setting, its value and how to turn it on', () => {
			const text = show({ kind: 'off', aggregatePeriod: -1 }, { supported: true });
			expect(text).toContain('This instance has analytics.aggregatePeriod set to -1');
			expect(text).toContain('set Aggregate period to 60');
			expect(text).toContain('Saving restarts Harper');
			expect(text).toContain('They can still show what it recorded before.');
			expect(screen.getByRole('link', { name: 'Open Config' }).getAttribute('href')).toBe('/org-1/clu-1/config');
		});

		it('says when the setting is missing, and promises no older recordings when Harper does not answer', () => {
			const text = show({ kind: 'off', aggregatePeriod: undefined });
			expect(text).toContain('analytics.aggregatePeriod missing from its configuration');
			expect(text).not.toContain('recorded before');
		});

		it("explains that a cluster's instances each have their own configuration", () => {
			const text = show({ kind: 'off', aggregatePeriod: 0 }, { entityType: 'cluster' });
			expect(text).toContain('The instance that answered for this cluster has analytics.aggregatePeriod set to 0');
			expect(text).toContain('Each instance keeps its own configuration.');
			expect(text).toContain('restarts the instances one at a time');
		});

		it('sends someone who cannot open Config to somebody who can', () => {
			canOpenConfig = false;
			const text = show({ kind: 'off', aggregatePeriod: -1 }, { entityType: 'cluster' });
			expect(text).toContain("ask someone who can change this cluster's configuration");
			expect(text).toContain('restart Harper');
			expect(text).not.toContain('open Config');
			expect(actions()).toEqual(['Open Overview', 'Check again']);
		});
	});

	it('does not claim analytics is off when the configuration could not be read', () => {
		const text = show({ kind: 'maybe-off' }, { supported: true });
		expect(text).toContain('No analytics from the last 5 minutes');
		expect(text).toContain('may be turned off');
		expect(actions()).toEqual(['Check again']);
	});

	describe('a check that failed', () => {
		it('says a silent instance did not answer', () => {
			const text = show({ kind: 'check-failed', error: new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED') });
			expect(text).toContain("This instance didn't answer. It may be busy or restarting");
			expect(actions()).toEqual(['Retry', 'Open Overview']);
		});

		it('gives only the status of a gateway error, whose body can be a page', () => {
			const text = show({ kind: 'check-failed', error: answered(503, '<html>bad gateway</html>') });
			expect(text).toContain('This instance answered with an error (503).');
			expect(text).not.toContain('html');
		});

		it("passes on Harper's own reason for refusing the request", () => {
			const text = show({
				kind: 'check-failed',
				error: answered(400, { error: "Operation 'get_analytics' not found" }),
			});
			expect(text).toContain("This instance answered: Operation 'get_analytics' not found");
		});

		it('shows a check in progress instead of offering another', () => {
			show({ kind: 'check-failed', error: new Error('x') }, { isFetching: true });
			expect((screen.getByRole('button', { name: 'Checking…' }) as HTMLButtonElement).disabled).toBe(true);
		});
	});
});
