/**
 * @vitest-environment jsdom
 */
import { ServerRefusal } from '@/components/ServerRefusal';
import { cleanup, render, screen } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it } from 'vitest';

const answered = (status: number, error: string) =>
	new AxiosError('Request failed', undefined, { method: 'put' } as InternalAxiosRequestConfig, undefined, {
		status,
		data: { error },
		statusText: '',
		headers: {},
		config: { method: 'put' } as InternalAxiosRequestConfig,
	});

afterEach(() => cleanup());

describe('ServerRefusal', () => {
	it("shows a refusal under the caller's heading, in central manager's words", () => {
		render(
			<ServerRefusal title="The settings weren't saved" error={answered(400, 'The webhook URL must use https')} />,
		);

		expect(screen.getByText("The settings weren't saved")).toBeTruthy();
		expect(screen.getByText('The webhook URL must use https')).toBeTruthy();
	});

	it('never heads a write that got no verdict as failed', () => {
		render(<ServerRefusal title="The settings weren't saved" error={answered(504, 'Gateway Timeout')} />);

		expect(screen.queryByText("The settings weren't saved")).toBeNull();
		expect(screen.getByText('Outcome unknown')).toBeTruthy();
	});
});
