import { describe, expect, it } from 'vitest';
import { type DatadogErrorEvent, shouldKeepEvent } from './shouldKeepEvent';

function errorEvent(error: DatadogErrorEvent['error']): DatadogErrorEvent {
	return { type: 'error', error };
}

describe('shouldKeepEvent', () => {
	it('keeps non-error events', () => {
		expect(shouldKeepEvent({ type: 'view' })).toBe(true);
		expect(shouldKeepEvent({ type: 'resource' })).toBe(true);
	});

	it('keeps genuine application errors', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'TypeError: x is not a function' }))).toBe(true);
	});

	it('discards aborted requests regardless of endpoint', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'AxiosError: Request aborted' }))).toBe(false);
	});

	it('discards stray Fabric Connect breadcrumbs', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'Fabric Connect not established' }))).toBe(false);
	});

	// Regression test for the browser-extension-injected "Object Not Found Matching Id"
	// error: a bare string (no stack) that a couple of extension-carrying sessions emit
	// hundreds of times, doubling total RUM error volume without indicating a Studio bug.
	it('discards browser-extension "Object Not Found Matching Id" errors', () => {
		expect(
			shouldKeepEvent(
				errorEvent({ message: 'Uncaught "Object Not Found Matching Id:1, MethodName:update, ParamCount:4"' }),
			),
		).toBe(false);
		expect(
			shouldKeepEvent(
				errorEvent({ message: 'Uncaught "Object Not Found Matching Id:2, MethodName:update, ParamCount:4"' }),
			),
		).toBe(false);
	});

	// Regression test for issue #1406: once a Monaco language worker fails to start
	// (stale deploy chunk, OOM tab), its main-thread fallback rejects every folding/
	// links/symbols/validation/code-action call with this message for the rest of the
	// session — dozens of echoes of a root cause that has its own RUM signal.
	it('discards Monaco "Missing requestHandler or method" worker-fallback spam', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'Missing requestHandler or method: getFoldingRanges' }))).toBe(false);
		expect(shouldKeepEvent(errorEvent({ message: 'Missing requestHandler or method: doValidation' }))).toBe(false);
		expect(
			shouldKeepEvent(
				errorEvent({ message: 'Uncaught (in promise) Error: Missing requestHandler or method: findLinks' }),
			),
		).toBe(false);
	});

	// Regression tests for issue #1670. Fixtures are the verbatim RUM shapes of the burst.
	describe('Monaco WebKit clipboard workaround', () => {
		const canceledStack = [
			'Canceled: Canceled',
			'  at cancel @ https://fabric.harper.fast/assets/register-Ba2f4Dew.js:11:237322',
			'  at e @ https://fabric.harper.fast/assets/register-Ba2f4Dew.js:381:78517',
			'  at dispatchEvent @ [native code]',
			'  at _fillTextControl @ undefined',
		].join('\n');
		const monacoLoggedNotAllowed =
			'%c  ERR color: #f33 NotAllowedError: The request is not allowed by the user agent or the platform '
			+ 'in the current context, possibly because the user denied permission.';

		it("discards Monaco's unhandled CancellationError", () => {
			expect(shouldKeepEvent(errorEvent({ type: 'Canceled', message: 'Canceled', stack: canceledStack }))).toBe(
				false,
			);
			expect(shouldKeepEvent(errorEvent({ type: 'Canceled', message: 'Canceled\r' }))).toBe(false);
		});

		it('keeps a cancellation that says what was cancelled', () => {
			expect(shouldKeepEvent(errorEvent({ type: 'Canceled', message: 'Deploy step 3 Canceled' }))).toBe(true);
			expect(
				shouldKeepEvent(errorEvent({ type: 'Canceled', message: 'Canceled: the deploy was stopped by the user' })),
			).toBe(true);
			expect(shouldKeepEvent(errorEvent({ type: 'Error', message: 'Deployment Canceled' }))).toBe(true);
			expect(shouldKeepEvent(errorEvent({ type: 'CancelledError', message: 'CancelledError' }))).toBe(true);
		});

		it("discards Monaco's logged clipboard permission refusal", () => {
			expect(
				shouldKeepEvent(errorEvent({ type: 'NotAllowedError', source: 'console', message: monacoLoggedNotAllowed })),
			).toBe(false);
			expect(
				shouldKeepEvent(
					errorEvent({
						type: 'NotAllowedError',
						source: 'console',
						message: '%c  ERR color: #f33 NotAllowedError: Write permission denied.',
					}),
				),
			).toBe(false);
		});

		it('keeps a permission refusal that Monaco did not log', () => {
			const refusal =
				'NotAllowedError: The request is not allowed by the user agent or the platform in the current context.';
			expect(shouldKeepEvent(errorEvent({ type: 'NotAllowedError', source: 'console', message: refusal }))).toBe(true);
			expect(shouldKeepEvent(errorEvent({ type: 'NotAllowedError', source: 'source', message: refusal }))).toBe(true);
			expect(
				shouldKeepEvent(errorEvent({ type: 'NotAllowedError', message: 'NotAllowedError: ERR_PERMISSION_DENIED' })),
			).toBe(true);
		});

		it('keeps an error that only mentions NotAllowedError in its text', () => {
			expect(
				shouldKeepEvent(errorEvent({ type: 'TypeError', message: 'Failed to map a NotAllowedError to a toast' })),
			).toBe(true);
		});
	});

	// Regression test for issue #1371: handled AxiosError timeouts reach RUM via
	// console.error with no resource URL, so they cannot be attributed to an endpoint.
	it('discards timeout errors even when no resource URL is present', () => {
		expect(
			shouldKeepEvent(errorEvent({ type: 'AxiosError', message: 'AxiosError: timeout of 60000ms exceeded' })),
		).toBe(false);
		expect(shouldKeepEvent(errorEvent({ type: 'AxiosError', message: 'timeout of 15000ms exceeded' }))).toBe(false);
	});

	it('discards the bare "timeout exceeded" spelling', () => {
		expect(shouldKeepEvent(errorEvent({ type: 'AxiosError', message: 'AxiosError: timeout exceeded' }))).toBe(false);
		expect(shouldKeepEvent(errorEvent({ type: 'AxiosError', message: 'timeout exceeded' }))).toBe(false);
	});

	// Only the thrown value's name separates a Harper-composed operation failure from Axios'
	// bare spelling.
	it('keeps a non-Axios failure whose message is a timeout phrase', () => {
		expect(
			shouldKeepEvent(
				errorEvent({ type: 'SSEOperationError', message: 'SSEOperationError: Operation timeout exceeded' }),
			),
		).toBe(true);
		expect(
			shouldKeepEvent(
				errorEvent({ type: 'Error', message: 'Error: component install timeout exceeded, rolling back' }),
			),
		).toBe(true);
		expect(
			shouldKeepEvent(
				errorEvent({ type: 'Error', message: 'Error: Database connection pool timeout exceeded the threshold' }),
			),
		).toBe(true);
	});

	// `src/main.tsx`'s root handlers log `console.error('Caught error:', error, errorInfo)`. The SDK
	// joins every param into `error.message` but takes `error.type` from the Error param alone, so
	// the appended component stack cannot defeat the name gate the way it would a message anchor.
	it('discards a timeout relayed through a React root error handler', () => {
		expect(
			shouldKeepEvent(errorEvent({
				type: 'AxiosError',
				message: 'Caught error: AxiosError: timeout exceeded {"componentStack":"\\n    at Suspense"}',
			})),
		).toBe(false);
	});

	// Pins that the name gate only ever adds drops: the numeric spelling is still dropped without
	// a name, so a timeout Studio re-wraps into a plain `Error` (`secrets.ts`) behaves as before,
	// while the bare spelling — indistinguishable from prose without a name — is reported.
	it('gates only the bare spelling on the error name', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'timeout of 60000ms exceeded' }))).toBe(false);
		expect(shouldKeepEvent(errorEvent({ type: 'Error', message: 'AxiosError: timeout of 60000ms exceeded' })))
			.toBe(false);
		expect(shouldKeepEvent(errorEvent({ message: 'timeout exceeded' }))).toBe(true);
	});

	// Regression test for issue #1386: a session expiring / signing out mid-poll leaves
	// an in-flight request that 401s; these reach RUM as handled AxiosErrors with no URL.
	it('discards 401 auth failures on the message alone but keeps 403', () => {
		expect(shouldKeepEvent(errorEvent({ message: 'AxiosError: Request failed with status code 401' }))).toBe(false);
		// 403 = authenticated but forbidden; usually a UI authorization bug worth keeping.
		expect(shouldKeepEvent(errorEvent({ message: 'Request failed with status code 403' }))).toBe(true);
		// Word boundary guards against longer codes like 4010 being mistaken for 401.
		expect(shouldKeepEvent(errorEvent({ message: 'Request failed with status code 4010' }))).toBe(true);
	});

	// The instance couldn't authenticate to the customer's private repo over SSH — an instance
	// configuration state (no key, key without access, host missing from known_hosts), not a
	// Studio bug. 8 events from one session in the 24h to 2026-07-30 opened an Error Tracking
	// issue for it; the deploy UI already shows Harper's remediation text plus a link to
	// Config > SSH Keys. Dropping it also keeps the embedded private repo URL out of Datadog.
	it('discards private-repository deploy failures', () => {
		expect(
			shouldKeepEvent(
				errorEvent({
					message:
						'Failed to deploy private repository git@github.com:acme-corp/billing-service.git: SSH access failed. '
						+ 'Verify the repository URL, configure an SSH key on this Harper instance, ensure the key has access to '
						+ 'the target repository, and confirm the host is present in the ssh/known_hosts file.',
				}),
			),
		).toBe(false);
		// Matched on the prefix, so a reworded remediation sentence still drops.
		expect(
			shouldKeepEvent(
				errorEvent({ message: 'Failed to deploy private repository https://github.com/acme-corp/app: auth rejected' }),
			),
		).toBe(false);
		// A public-package deploy failure is a different animal — keep it.
		expect(shouldKeepEvent(errorEvent({ message: 'Failed to deploy component: invalid package' }))).toBe(true);
	});

	describe('requests that got no answer', () => {
		// The only two spellings in production: `console.error` puts the name in front, `addReactError` doesn't (#1669).
		it.each([
			['console', 'AxiosError: Network Error'],
			['custom', 'Network Error'],
		])('discards one the SDK recorded from %s', (source, message) => {
			expect(shouldKeepEvent(errorEvent({ type: 'AxiosError', source, message }))).toBe(false);
		});

		it.each(['ImportJobUnconfirmedError', 'RestartUnconfirmedError'])('discards one a %s quotes', (type) => {
			const message = `${type}: Studio stopped watching: Network Error`;
			expect(shouldKeepEvent(errorEvent({ type, source: 'console', message }))).toBe(false);
		});

		it.each([
			['another Axios failure', 'AxiosError', 'AxiosError: Request failed with status code 503'],
			['an Axios message that only starts the same way', 'AxiosError', 'AxiosError: Network Error: bad certificate'],
			['an Axios message that only ends the same way', 'AxiosError', 'AxiosError: Upstream: Network Error'],
			[
				'a log line that says what the failure left behind',
				'AxiosError',
				'Failed to revoke an API token that was never shown AxiosError: Network Error',
			],
			['the same message under another name', 'Error', 'Error: Network Error'],
			['the same message with no name', undefined, 'Network Error'],
			['a server message that quotes it', 'SSEOperationError', 'SSEOperationError: Install failed: Network Error'],
			['an unconfirmed job that quotes nothing', 'ImportJobUnconfirmedError', 'Stopped following at the deadline'],
			[
				'an unconfirmed restart that quotes an HTTP status',
				'RestartUnconfirmedError',
				'RestartUnconfirmedError: The restart was accepted: Request failed with status code 503',
			],
		])('keeps %s', (_label, type, message) => {
			expect(shouldKeepEvent(errorEvent({ type, source: 'console', message }))).toBe(true);
		});
	});

	// Nothing about the request can change these: the SDK never names one (#1690).
	describe('request failures', () => {
		const instanceOperationUrls = [
			'https://api.harper.fast/HDBInstance/ins-123/operation',
			'https://api.harper.fast/Cluster/clu-123/operation',
		];

		it.each([
			'AxiosError: Request failed with status code 500',
			'AxiosError: Request failed with status code 502',
		])('keeps a console-relayed %s', (message) => {
			expect(shouldKeepEvent(errorEvent({ type: 'AxiosError', source: 'console', message }))).toBe(true);
		});

		it.each(instanceOperationUrls)('keeps them with an error.resource.url of %s', (url) => {
			for (const message of ['Request failed with status code 500', 'Network Error', 'timeout exceeded']) {
				expect(shouldKeepEvent(errorEvent({ message }))).toBe(true);
				expect(shouldKeepEvent(errorEvent({ message, resource: { url } }))).toBe(true);
			}
			expect(shouldKeepEvent(errorEvent({ source: 'network', resource: { url } }))).toBe(true);
		});
	});

	// Regression tests for the Reo.dev analytics errors that reached Error Tracking on
	// 2026-07-28. Stacks below are the real ones RUM recorded, truncated.
	describe('third-party script errors', () => {
		it('discards errors thrown wholly inside the Reo.dev bundle', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'RangeError: Invalid time zone specified: Etc/Unknown',
						stack: [
							'RangeError: Invalid time zone specified: Etc/Unknown',
							'  at new DateTimeFormat @ <anonymous>',
							'  at r @ https://static.reo.dev/6565c3e84c377ad/177.reo.js:2:81872',
							'  at s.year @ https://static.reo.dev/6565c3e84c377ad/177.reo.js:2:82437',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		// The Datadog SDK patches `fetch`, so its bundle tops the stack of a beacon that
		// Reo.dev itself issued. That instrumentation frame must not make the error look
		// like Studio's own.
		it('discards third-party errors whose stack is topped by the Datadog fetch wrapper', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to fetch',
						stack: [
							'TypeError: Failed to fetch',
							'  at <anonymous> @ https://fabric.harper.fast/assets/vendor-datadog-DBn-aOxh.js:3:3213',
							'  at pn @ https://fabric.harper.fast/assets/vendor-datadog-DBn-aOxh.js:3:3396',
							'  at <anonymous> @ https://static.reo.dev/6565c3e84c377ad/reo.js:2:188638',
							'  at l @ https://static.reo.dev/6565c3e84c377ad/reo.js:2:180136',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		// Pins the premise of the `.catch` in `src/integrations/reo/reo.ts`: the loader rejects
		// from the injected script's `onerror`, so the only located frame is Studio's bundle and
		// this filter cannot suppress it.
		it('keeps the Reo loader rejection, whose only frame is the Studio bundle', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to load the JS script of the agent',
						stack: [
							'Error: Failed to load the JS script of the agent',
							'  at r.onerror @ https://fabric.harper.fast/assets/index-DFE8mV3G.js:3:5781',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('keeps errors with the same message when Studio code is on the stack', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to fetch',
						stack: [
							'TypeError: Failed to fetch',
							'  at <anonymous> @ https://fabric.harper.fast/assets/vendor-datadog-DBn-aOxh.js:3:3213',
							'  at getOrganization @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('keeps errors with no third-party frame at all', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Uncaught "ResizeObserver loop completed with undelivered notifications."',
						stack: [
							'Error: ResizeObserver loop completed with undelivered notifications.',
							'  at undefined @ https://fabric.harper.fast/#/org-abc123',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('keeps errors with a stackless or frameless stack', () => {
			expect(shouldKeepEvent(errorEvent({ message: 'TypeError: x is not a function' }))).toBe(true);
			expect(
				shouldKeepEvent(errorEvent({ message: 'Boom', stack: 'Error: Boom\n  at <anonymous>' })),
			).toBe(true);
		});
	});

	// Regression tests for #1696, on the stacks RUM recorded for GTM's LinkedIn Insight tag. The guard
	// frame is `installBrowserTranslationDomGuard`'s `insertBefore`, which `vite.config.ts` builds into
	// the Datadog chunk; each browser names it differently.
	describe('vendor tags injected through the DOM guard', () => {
		const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-5QQX432';
		const guardChunk = 'https://fabric.harper.fast/assets/vendor-datadog-CLUcJXOo.js:3:3191';
		const lintrk = (guardFrame: string, inlineFrame = '  at <anonymous> @ <anonymous>:1:8') =>
			errorEvent({
				type: 'TypeError',
				source: 'source',
				message: 'window.lintrk is not a function',
				stack: [
					'TypeError: window.lintrk is not a function',
					inlineFrame,
					guardFrame,
					`  at <anonymous> @ ${gtm}:546:207`,
					`  at WS @ ${gtm}:552:412`,
					`  at Qd.VS @ ${gtm}:552:96`,
				].join('\n'),
			});

		it.each([
			`  at Node.insertBefore @ ${guardChunk}`,
			`  at QI.Node.insertBefore @ ${guardChunk}`,
			`  at <anonymous> @ ${guardChunk}`,
		])('discards a tag that throws while GTM inserts it (%s)', (guardFrame) => {
			expect(shouldKeepEvent(lintrk(guardFrame))).toBe(false);
		});

		// Firefox names the inline script after the page, in a form that carries no parseable URL.
		it('discards the Firefox shape', () => {
			expect(
				shouldKeepEvent(
					lintrk(
						`  at QI/Node.prototype.insertBefore @ ${guardChunk}`,
						'  at <anonymous> @ https://fabric.harper.fast/#/sign-in line 829 > injectedScript:1:8',
					),
				),
			).toBe(false);
		});

		// WebKit locates the inline tag at the page URL and shows the guard as native code (#1762).
		it.each([
			'https://fabric.harper.fast/:1:14',
			'https://fabric.harper.fast/index.html#/sign-in:1:14',
		])('discards the WebKit shape (%s)', (pageFrame) => {
			expect(
				shouldKeepEvent(lintrk('  at insertBefore @ [native code]', `  at global code @ ${pageFrame}`)),
			).toBe(false);
		});

		it('discards a Reo error whose only other frame is the GTM inline callback', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						type: 'TypeError',
						source: 'source',
						message: 'undefined is not a constructor',
						stack: [
							'TypeError: undefined is not a constructor',
							'  at Kt @ https://static.reo.dev/abc123/reo.js:1:9010',
							'  at c @ https://fabric.harper.fast/:1:68',
						].join('\r\n'),
					}),
				),
			).toBe(false);
		});

		it('keeps a page-URL frame with no foreign frame beside it', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: ['TypeError: Boom', '  at global code @ https://fabric.harper.fast/:12:3'].join('\n'),
					}),
				),
			).toBe(true);
		});

		it.each([
			'https://fabric.harper.fast/assets/index-BmfggGwq.js:5:1234',
			'https://fabric.harper.fast/src/main.tsx:5:12',
			'https://fabric.harper.fast/index.html.js:1:1',
			'blob:https://fabric.harper.fast/0d6c2c38-6d8e-4b0e-9a57-1b2b1f0f9e11:1:1',
		])('keeps a GTM stack that also holds a Studio script frame (%s)', (studioFrame) => {
			expect(shouldKeepEvent(lintrk('  at insertBefore @ [native code]', `  at useGTM @ ${studioFrame}`))).toBe(true);
		});

		// The neutral frame is what the build placement buys: in the app entry it is a Studio frame.
		it('keeps the same stack while the guard is built into the app entry', () => {
			expect(
				shouldKeepEvent(
					lintrk('  at QI.Node.insertBefore @ https://fabric.harper.fast/assets/index-BmfggGwq.js:829:50787'),
				),
			).toBe(true);
		});

		it('keeps a Studio error that passes through the guard', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						type: 'HierarchyRequestError',
						source: 'source',
						message: "Failed to execute 'insertBefore' on 'Node': The new child element contains the parent.",
						stack: [
							"HierarchyRequestError: Failed to execute 'insertBefore' on 'Node': The new child element contains the parent.",
							`  at QI.Node.insertBefore @ ${guardChunk}`,
							'  at Ua @ https://fabric.harper.fast/assets/vendor-react-B2kMp9xQ.js:8:41022',
							'  at Gs @ https://fabric.harper.fast/assets/vendor-react-B2kMp9xQ.js:8:47135',
						].join('\n'),
					}),
				),
			).toBe(true);
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'TypeError: Boom',
							'  at <anonymous> @ <anonymous>:1:8',
							`  at QI.Node.insertBefore @ ${guardChunk}`,
							'  at useGTM @ https://fabric.harper.fast/assets/index-BmfggGwq.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('keeps a stack whose only located frame is the guard', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: ['TypeError: Boom', `  at QI.Node.insertBefore @ ${guardChunk}`].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('discards a stack of nothing but GTM frames', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to fetch',
						stack: [
							'TypeError: Failed to fetch',
							`  at <anonymous> @ ${guardChunk}`,
							`  at wp.sendRequest @ ${gtm}:463:308`,
							`  at Qu @ ${gtm}:470:87`,
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		it('keeps a frame on a host that merely starts with the GTM host', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: ['TypeError: Boom', '  at x @ https://www.googletagmanager.com.example.net/gtm.js:1:1'].join('\n'),
					}),
				),
			).toBe(true);
		});
	});

	// Regression tests for #1645. Stacks below are the real ones RUM recorded, truncated.
	describe('browser extension content scripts', () => {
		it('discards errors whose stack is nothing but extension frames', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: "Cannot read properties of undefined (reading 'M_ID')",
						stack: [
							"TypeError: Cannot read properties of undefined (reading 'M_ID')",
							'  at Z @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:24680',
							'  at f @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:23104',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		// Not an enumeration of the schemes that exist — `ms-browser-extension` and any future
		// spelling must attribute the same way, or they score as Studio frames instead.
		it.each([
			'moz-extension',
			'safari-web-extension',
			'safari-extension',
			'ms-browser-extension',
			'edge-extension',
		])(
			'discards errors from %s frames',
			(scheme) => {
				expect(
					shouldKeepEvent(
						errorEvent({
							message: 'Boom',
							stack: ['TypeError: Boom', `  at h @ ${scheme}://abc-123/content.js:1:10`].join('\n'),
						}),
					),
				).toBe(false);
			},
		);

		// An extension can call into Studio code (a patched event handler, a click it
		// synthesises). Once one of our frames is on the stack the error is ours to answer for,
		// so the extension frame must not be enough on its own to drop it.
		it('keeps errors with a Studio frame alongside the extension frames', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: "Cannot read properties of undefined (reading 'M_ID')",
						stack: [
							"TypeError: Cannot read properties of undefined (reading 'M_ID')",
							'  at Z @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:24680',
							'  at useOrganization @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		// The message line is not a frame. A Studio error that merely quotes an extension URL
		// must not be attributed to the extension.
		it('keeps errors whose only extension mention is in the message text', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to load chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js',
						stack: [
							'TypeError: Failed to load chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js',
							'  at loadScript @ [native code]',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		// Only the frame's URL field decides its origin, so an extension URL sitting in the
		// function-name half of a Studio frame must not attribute the frame to the extension.
		it("keeps errors whose extension URL is in a Studio frame's function name", () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'TypeError: Boom',
							'  at chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		// A Studio frame's URL is not always plain https: Monaco's language workers run from
		// `blob:https://…`. The nested origin is what attributes the frame, so such a frame must
		// still count as ours even with an extension frame beside it.
		it('keeps errors with a blob-URL Studio frame alongside the extension frames', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'TypeError: Boom',
							'  at s @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:900',
							'  at run @ blob:https://fabric.harper.fast/9f0e5d1c-uuid:1:1',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		// The scheme only means anything at the start of the URL. A Studio script whose own URL
		// carries an extension URL in a query or hash is still Studio's frame.
		it('keeps errors whose Studio frame URL embeds an extension URL in a query param', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'TypeError: Boom',
							'  at s @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:900',
							'  at go @ https://fabric.harper.fast/assets/index-A1b2C3d4.js?redirect=chrome-extension://abcdef/login.html:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		// A CRLF-terminated stack leaves a trailing `\r` on every line after the `\n` split. It has
		// to be tolerated at the frame level, because a frame that fails to parse is skipped as
		// unlocatable — so one stray `\r` would silently disable attribution for the whole stack.
		it('discards extension-only stacks with CRLF line endings', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: "Cannot read properties of undefined (reading 'M_ID')",
						stack: [
							"TypeError: Cannot read properties of undefined (reading 'M_ID')",
							'  at Z @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:24680',
						].join('\r\n') + '\r\n',
					}),
				),
			).toBe(false);
		});

		// A message can embed a whole foreign-format stack — Monaco's DI errors carry a V8-native
		// one, four-space indented and parenthesised. Those lines hold first-party URLs but are
		// text, not frames; matching a URL anywhere on the line would read them as Studio frames.
		it('does not read a V8-native stack embedded in the message as frames', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: '[createInstance] Fm depends on UNKNOWN service ICodeLensCache.',
						stack: [
							'Error: [createInstance] Fm depends on UNKNOWN service ICodeLensCache.',
							'',
							'Error: [createInstance] Fm depends on UNKNOWN service ICodeLensCache.',
							'    at e._createInstance (https://fabric.harper.fast/assets/editor.api-OBQnf1nL.js:817:2045)',
							'    at kP._instantiateById (https://fabric.harper.fast/assets/editor.api-OBQnf1nL.js:240:40224)',
							'  at s @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:900',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		// Pins the trade-off reviewed on #1646: a frame the browser could not resolve carries no
		// URL, so it cannot be attributed and is skipped rather than assumed to be ours. An error
		// whose *only* frames are unresolvable is therefore dropped when an extension frame sits
		// beside them. Measured against 14 days of RUM (4,475 events) this shape never occurred,
		// and the safer alternative — treating an unresolvable frame as Studio's — would readmit
		// most of the flood, since extension stacks routinely carry a `[native code]` frame.
		it('drops an extension stack whose only other frames are unresolvable', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'TypeError: Boom',
							'  at handle @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:900',
							'  at dispatchEvent @ [native code]',
							'  at a.onload @ <anonymous>:1:256',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		it('discards extension errors whose stack is topped by the Datadog fetch wrapper', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Failed to fetch',
						stack: [
							'TypeError: Failed to fetch',
							'  at <anonymous> @ https://fabric.harper.fast/assets/vendor-datadog-DBn-aOxh.js:3:3213',
							'  at s @ chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:900',
						].join('\n'),
					}),
				),
			).toBe(false);
		});
	});

	// Regression tests for #1659, on the real stacks RUM recorded.
	describe('evaluated-code frames', () => {
		const webglFingerprintStack = (terminator: string) =>
			[
				'RangeError: Maximum call stack size exceeded',
				'  at WebGLRenderingContext.value [as getParameter] @ <anonymous>:4:28',
				'  at WebGLRenderingContext.value [as getParameter] @ <anonymous>:7:56',
				'  at WebGLRenderingContext.value [as getParameter] @ <anonymous>:7:56',
			].join(terminator) + terminator;

		it('discards a stack whose only frames sit inside evaluated code', () => {
			expect(
				shouldKeepEvent(
					errorEvent({ message: 'Maximum call stack size exceeded', stack: webglFingerprintStack('\n') }),
				),
			).toBe(false);
		});

		it('discards the same stack with CRLF line endings', () => {
			expect(
				shouldKeepEvent(
					errorEvent({ message: 'Maximum call stack size exceeded', stack: webglFingerprintStack('\r\n') }),
				),
			).toBe(false);
		});

		// The short-circuit on a located Studio frame outranks the evaluated ones beside it: an
		// extension can call into our code, and that error is still ours to answer for.
		it('keeps a stack that also holds a Studio frame', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Maximum call stack size exceeded',
						stack: [
							'RangeError: Maximum call stack size exceeded',
							'  at value [as getParameter] @ <anonymous>:4:28',
							'  at go @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('keeps a stack whose Studio frame comes first', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Maximum call stack size exceeded',
						stack: [
							'RangeError: Maximum call stack size exceeded',
							'  at go @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
							'  at value [as getParameter] @ <anonymous>:4:28',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('discards evaluated frames topped by the Datadog fetch wrapper', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Maximum call stack size exceeded',
						stack: [
							'RangeError: Maximum call stack size exceeded',
							'  at <anonymous> @ https://fabric.harper.fast/assets/vendor-datadog-DBn-aOxh.js:3:3213',
							'  at value [as getParameter] @ <anonymous>:4:28',
						].join('\n'),
					}),
				),
			).toBe(false);
		});

		it('does not read an evaluated location embedded in the message as a frame', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: [
							'Error: Boom at <anonymous>:4:28',
							'  at go @ https://fabric.harper.fast/assets/index-A1b2C3d4.js:5:1234',
						].join('\n'),
					}),
				),
			).toBe(true);
		});

		it('discards a frame positioned inside an eval', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: ['TypeError: Boom', '  at eval @ <anonymous>:1:7'].join('\n'),
					}),
				),
			).toBe(false);
		});

		it('keeps a frame whose anonymous location carries no position', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Boom',
						stack: ['TypeError: Boom', '  at Array.forEach @ <anonymous>'].join('\n'),
					}),
				),
			).toBe(true);
		});

		// Harper interpolates customer input into a relayed message, so the text above the frames
		// can be shaped exactly like one. It must not decide provenance.
		it('does not read a frame-shaped message line as a frame', () => {
			const injected = (location: string) => {
				const message = `Boom\n  at fake @ ${location}`;
				return errorEvent({
					type: 'TypeError',
					message,
					stack: `TypeError: ${message}\n  at dispatchEvent @ [native code]`,
				});
			};

			expect(shouldKeepEvent(injected('<anonymous>:1:1'))).toBe(true);
			expect(shouldKeepEvent(injected('chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/js/inject.js:1:1')))
				.toBe(true);
		});

		it('still reads real frames below a multi-line message', () => {
			const message = 'Boom\n  at fake @ https://example.test/x.js:1:1';
			expect(
				shouldKeepEvent(
					errorEvent({
						type: 'TypeError',
						message,
						stack: `TypeError: ${message}\n  at value [as getParameter] @ <anonymous>:4:28`,
					}),
				),
			).toBe(false);
		});

		it('keeps an opaque cross-origin error whose frames carry no position', () => {
			expect(
				shouldKeepEvent(
					errorEvent({
						message: 'Uncaught "Script error."',
						stack: ['Error: Script error.', '  at undefined @ ', '  at dispatchEvent @ [native code]'].join(
							'\n',
						),
					}),
				),
			).toBe(true);
		});
	});
});
