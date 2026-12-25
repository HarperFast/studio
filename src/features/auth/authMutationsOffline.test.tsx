/**
 * @vitest-environment jsdom
 */
import { MutationCache, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosInstance } from 'axios';
import { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';

const { post, put } = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn() }));
vi.mock('@/config/apiClient', () => ({ apiClient: { post, put } }));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

// Instance sign-in asks the store which auth mode the entity uses, and its sign-out generation, before it sends anything.
vi.mock('@/features/auth/store/authStore', () => ({
	authStore: { checkForBasicAuth: () => false, getSignOutGeneration: () => 0 },
}));

import { useInstanceLoginMutation } from '@/integrations/api/instance/auth/useInstanceLoginMutation';
// The app's own routing, so a failure that also reached the global toast would show up here.
import { OFFLINE_TITLE, OfflineError } from '@/integrations/api/offlineError';
import { defaultOptions, mutationErrorHandler } from '@/react-query/queryClient';
import { toast } from 'sonner';
import { useForgotPasswordMutation } from './hooks/useForgotPassword';
import { useResendEmailVerification } from './hooks/useResendEmailVerification';
import { useResetPasswordMutation } from './hooks/useResetPassword';
import { useSignUpMutation } from './hooks/useSignUp';
import { useVerifyEmailMutation } from './hooks/useVerifyEmail';

// What both axios clients reject with offline (`installOfflineErrors`, which has its own tests).
const offlineError = new OfflineError(new AxiosError('Network Error', AxiosError.ERR_NETWORK));

const instancePost = vi.fn();
const instanceClient = { post: instancePost, defaults: {} } as unknown as AxiosInstance;

let consoleError: Mock;
let consoleDebug: Mock;

function wrapper({ children }: PropsWithChildren) {
	const client = new QueryClient({
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
		defaultOptions,
	});
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
	consoleError = vi.spyOn(console, 'error').mockImplementation(() => {}) as Mock;
	consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => {}) as Mock;
});

afterEach(() => {
	onlineManager.setOnline(true);
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

type Case = {
	request: Mock;
	useHook: () => { mutate: (variables: never) => void; isError: boolean; isPaused: boolean; error: unknown };
	variables: unknown;
	shownIn: 'form' | 'toast';
};

// Sign-in's mutation is private to `useCloudSignIn`; `SignIn.test.tsx` covers it through the form.
const cases: [string, Case][] = [
	['sign-up', {
		request: post,
		useHook: useSignUpMutation,
		variables: { email: 'ada@example.com', password: 'pw-12345678', firstname: 'Ada', lastname: 'Lovelace' },
		shownIn: 'form',
	}],
	['forgot password', {
		request: post,
		useHook: useForgotPasswordMutation,
		variables: { email: 'ada@example.com', captchaToken: 't' },
		shownIn: 'form',
	}],
	['reset password', {
		request: put,
		useHook: useResetPasswordMutation,
		variables: { token: 'reset-token', password: 'pw-12345678' },
		shownIn: 'toast',
	}],
	['email verification', {
		request: put,
		useHook: useVerifyEmailMutation,
		variables: { token: 'verify-token' },
		shownIn: 'form',
	}],
	['resend verification email', {
		request: post,
		useHook: useResendEmailVerification,
		variables: { email: 'ada@example.com' },
		shownIn: 'toast',
	}],
	['cluster or instance sign-in', {
		request: instancePost,
		useHook: useInstanceLoginMutation,
		variables: { username: 'admin', password: 'pw', instanceClient, entityId: 'clu-1' },
		shownIn: 'toast',
	}],
];

describe('auth mutations while offline', () => {
	// `onlineManager`, not a `navigator.onLine` spy: it is what React Query's own default `networkMode` pauses on,
	// which is the hang this guards against (#1930).
	it.each(cases)('%s sends and fails at once instead of pausing, and queues nothing', async (_label, c) => {
		c.request.mockRejectedValue(offlineError);
		onlineManager.setOnline(false);
		const { result } = renderHook(c.useHook, { wrapper });

		result.current.mutate(c.variables as never);

		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.isPaused).toBe(false);
		expect(result.current.error).toBe(offlineError);
		expect(c.request).toHaveBeenCalledTimes(1);

		onlineManager.setOnline(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(c.request).toHaveBeenCalledTimes(1);
	});

	// RUM collects `console.error`, and being offline is not a Studio failure (#1669).
	it.each(cases)('%s keeps an offline failure out of RUM and says it once', async (_label, c) => {
		c.request.mockRejectedValue(offlineError);
		onlineManager.setOnline(false);
		const { result } = renderHook(c.useHook, { wrapper });

		result.current.mutate(c.variables as never);

		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(consoleError).not.toHaveBeenCalled();
		expect(consoleDebug).toHaveBeenCalledWith(expect.any(String), offlineError);
		if (c.shownIn === 'toast') {
			expect(toast.error).toHaveBeenCalledTimes(1);
			expect(toast.error).toHaveBeenCalledWith(OFFLINE_TITLE, expect.objectContaining({ id: 'offline' }));
			// Its Dismiss closes that toast only, not every toast on screen.
			const action = vi.mocked(toast.error).mock.calls[0][1]?.action as { onClick: (event: never) => void };
			action.onClick({} as never);
			expect(toast.dismiss).toHaveBeenCalledWith('offline');
		} else {
			// Those forms say it inline (their own tests), so a toast would be a second copy.
			expect(toast.error).not.toHaveBeenCalled();
		}
	});

	// What offline is told apart from: any other failure reads as it always has.
	it.each(cases.filter(([, c]) => c.shownIn === 'toast'))(
		'%s still toasts and reports an online failure exactly once, as before',
		async (_label, c) => {
			const refusal = { isAxiosError: true, response: { status: 400, data: 'Token expired' } } as AxiosError;
			c.request.mockRejectedValue(refusal);
			const { result } = renderHook(c.useHook, { wrapper });

			result.current.mutate(c.variables as never);

			await waitFor(() => expect(result.current.isError).toBe(true));
			expect(result.current.error).toBe(refusal);
			expect(toast.error).toHaveBeenCalledTimes(1);
			expect(toast.error).toHaveBeenCalledWith('Error', expect.objectContaining({ description: 'Token expired' }));
			expect(consoleError).toHaveBeenCalledTimes(1);
			expect(consoleError).toHaveBeenCalledWith(refusal);
		},
	);
});
