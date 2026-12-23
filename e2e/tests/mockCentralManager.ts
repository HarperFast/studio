import type { Page } from '@playwright/test';
import { cluster, mockApi, organization } from './mockStudio';
import { rememberAppSignIn } from './signInMarkers';

const all = { create: true, view: true, update: true, delete: true };
const none = { create: false, view: false, update: false, delete: false };

/**
 * Someone with one role in `org`, as central manager describes them: each right spelled out, not `super_user`. Only an
 * admin's role comes with its id.
 */
export const member = (
	role: string,
	rights: { update?: boolean; delete?: boolean; roles?: object; clusters?: object },
	{ id, name }: { id: string; name: string } = organization,
) => ({
	id: 'usr-fixture',
	email: 'taylor@example.test',
	firstname: 'Taylor',
	lastname: 'River',
	status: 'ACTIVE',
	isVerified: true,
	roles: {
		[id]: {
			...(role === 'admin' && { id: 'rol-admin', permission: { super_user: false, structure_user: [] } }),
			role,
			organizationName: name,
			organization: {
				id,
				update: false,
				delete: false,
				...rights,
				roles: { ...none, ...rights.roles },
				clusters: { ...none, resources: [], ...rights.clusters },
			},
		},
	} as Record<string, object>,
});

export const account = member('admin', { update: true, delete: true, roles: all, clusters: all });

/** Someone at Harper, who belongs to no organization. */
export const staff = (fabricRole: string, ...staffPermissions: string[]) => ({
	...account,
	roles: {},
	fabricRole,
	staffPermissions,
});

export const password = 'made-up passphrase';

/** A page deep enough that landing on it can only come from having asked for it, and what it lists. */
export const instancesPath = `/${organization.id}/${cluster.id}/instances`;
export const instances = (page: Page) => page.getByRole('list', { name: 'Cluster instances' });

export async function signIn(page: Page) {
	await page.getByLabel('Email').fill(account.email);
	await page.getByLabel('Password', { exact: true }).fill(password);
	await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

/** The links central manager emails (`studioLink` in its `emailService.js`). */
export const emailedLink = (page: 'verify-email' | 'reset-password', token: string, flow?: string) =>
	`/#/${page}?token=${encodeURIComponent(token)}${flow ? `&flow=${encodeURIComponent(flow)}` : ''}`;

type Body = Record<string, unknown>;
/** `signedIn` is the session an answer leaves the browser with, as its cookie does. */
type Answer = { status?: number; json?: unknown; headers?: Record<string, string>; signedIn?: boolean };
/** By method and path; add the query where another one must not get the same answer. */
export type Answers = Record<string, (body: Body) => Answer | Promise<Answer>>;

/** How central manager refuses: a problem document. */
export const refusal = (status: number, title: string, code = 'ClientError'): Answer => ({
	status,
	json: { type: `error:${code}`, code, title, status },
});

/** What the account asks about itself. Signing in answers with less. */
export const currentUser = (user: object): Answer => ({
	json: { fabricRole: 'least_privileged', staffPermissions: [], oauthConfigId: null, ...user },
});

const needsNoSession =
	/^(GET \/SystemStatus|POST \/(ForgotPassword|Log(in|out)|ResendVerificationEmail|User)|PUT \/(ResetPassword|VerifyEmail))\/$/;

/** Waits for the bot check on the builds that load one. After four seconds Studio sends a form without its proof. */
export const botCheckLoads = (page: Page) =>
	page.waitForFunction(() => !document.querySelector('script[src*="/recaptcha/"]') || 'grecaptcha' in window);

/**
 * Central manager with one account, and the session all of a browser's tabs share: serve each of them. `answers` adds
 * to, or replaces, what a healthy one says. `writes` lists everything Studio sent it to do, in order.
 */
export function centralManager(
	{ signedIn = false, user = account, answers = {} }: {
		signedIn?: boolean;
		user?: typeof account;
		answers?: Answers;
	} = {},
) {
	const known: Answers = {
		'POST /Login/': (body) =>
			body.email === user.email && body.password === password
				? { json: user, signedIn: true }
				: refusal(401, 'Invalid email or password'),
		'POST /Logout/': () => ({ status: 204, signedIn: false }),
		'GET /User/current': () => currentUser(user),
		[`GET /Organization/${organization.id}`]: () => ({ json: organization }),
		[`GET /Cluster/${cluster.id}`]: () => ({ json: cluster }),
		'GET /Region/': () => ({ json: [] }),
		'GET /OrganizationRegion/': () => ({ json: [] }),
		'GET /SystemStatus/': () => ({ json: [] }),
		...answers,
	};
	let botCheck = false;
	const server = {
		signedIn,
		writes: [] as Array<{ request: string; body: unknown }>,
		/** Proof of passing the bot check, good for one form's `action` only, on the builds that load a check. */
		captchaToken: (action: string) => botCheck ? `passed for ${action}` : undefined,
		async serve(page: Page) {
			await mockApi(page);
			await page.route('**/recaptcha/enterprise.js*', route => {
				botCheck = true;
				return route.fulfill({
					contentType: 'text/javascript',
					body:
						`window.grecaptcha = { enterprise: { ready: (run) => run(), execute: async (_key, { action }) => 'passed for ' + action } };`,
				});
			});
			// Its resources are capitalized, unlike anything else Studio fetches.
			await page.route(({ pathname }) => /^\/[A-Z]/.test(pathname), async route => {
				if (!['fetch', 'xhr'].includes(route.request().resourceType())) {
					return route.fallback();
				}
				const { pathname, search } = new URL(route.request().url());
				const request = `${route.request().method()} ${pathname}`;
				const body = route.request().postDataJSON() as Body | null;
				if (!request.startsWith('GET')) {
					server.writes.push({ request: request + search, body });
				}
				if (!server.signedIn && !needsNoSession.test(request)) {
					return route.fulfill(
						pathname === '/User/current'
							? refusal(401, 'Must login', 'AccessViolation')
							: refusal(401, 'Authentication required'),
					);
				}
				const { signedIn = server.signedIn, ...answer } =
					await (known[request + search] ?? known[request])?.(body ?? {}) ?? refusal(404, 'Not found');
				server.signedIn = signedIn;
				await route.fulfill(answer);
			});
		},
	};
	return server;
}

/** Opens Studio signed in as `user`, on `answers` as in `centralManager`. Returns its `writes`. */
export async function mockAccount(page: Page, answers: Answers = {}, user = account) {
	const server = centralManager({ signedIn: true, user, answers });
	await server.serve(page);
	await rememberAppSignIn(page);
	return server.writes;
}
