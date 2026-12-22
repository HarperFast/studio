/**
 * @vitest-environment jsdom
 */
import type { APIDirectoryEntry } from '@/integrations/api/instance/applications/getComponents';
import type { PreviewPolicy } from '@/integrations/api/instance/previews/previews';
import { mutationErrorHandler } from '@/react-query/queryClient';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationPreviews } from './ApplicationPreviews';

const { cluster, keySource, route, toast } = vi.hoisted(() => ({
	keySource: { known: true, clusterInfoUnavailable: false },
	route: { clusterId: 'clu-1' as string | undefined },
	cluster: {
		operations: {} as Record<string, (body: Record<string, unknown>) => unknown>,
		calls: [] as Array<Record<string, unknown>>,
	},
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));

vi.mock('@/config/useInstanceClient', () => {
	const instanceClient = {
		post: async (_url: string, body: Record<string, unknown>) => {
			cluster.calls.push(body);
			const handler = cluster.operations[body.operation as string];
			if (!handler) {
				throw new Error(`Unexpected operation ${String(body.operation)}`);
			}
			return { data: await handler(body) };
		},
	};
	const params = { instanceClient, entityId: 'clu-1', entityType: 'cluster' };
	return { useInstanceClientIdParams: () => params };
});
vi.mock('@tanstack/react-router', () => ({ useParams: () => route }));
vi.mock('@/features/cluster/queries/getClusterInfoQuery', () => ({
	getClusterInfoQueryOptions: () => ({ queryKey: ['cluster'], enabled: false }),
}));
vi.mock('@/features/auth/store/authStore', () => ({
	authStore: { getOperationsUrl: () => 'https://cluster.example.com:9925/' },
}));
vi.mock('@/features/instance/secrets/useSecretsKeySource', () => ({
	useSecretsKeySource: (params: unknown) => ({ keySource: params, ...keySource }),
}));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/crypto/envSecret', () => ({ encryptEnvelope: async () => 'enc:v1:sealed' }));

function httpError(status: number, error: string) {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		isAxiosError: true,
		config: {},
		response: { status, data: { error } },
	});
}

const ENABLED: PreviewPolicy = {
	app: 'shop',
	enabled: true,
	role: 'shop-ci-preview',
	user: 'shop-ci-preview',
	components: 'shop-pr-*',
	repository: 'acme/shop',
	workflow: '.github/workflows/preview.yaml',
	branch: 'main',
	repository_id: '123',
	environment: 'preview',
	cleanupEnvironment: 'preview-cleanup',
	audience: 'https://cluster.example.com:9925/',
	grant: {
		names: ['shop-pr-*'],
		constraints: {
			isolated: true,
			hostSuffix: '.app.cluster.example.com',
			branchedDatabases: 'required',
			preview: 'required',
			maxPreviews: 3,
			maxTtlDays: 7,
		},
	},
	operations: ['deploy_component', 'drop_component'],
	trust: [],
	problems: [],
};

const NEVER_ENABLED: PreviewPolicy = {
	...ENABLED,
	enabled: false,
	repository: undefined,
	branch: undefined,
	audience: undefined,
	grant: null,
	operations: null,
	problems: ['role "shop-ci-preview" is missing', 'user "shop-ci-preview" is missing'],
};

/** Left by a disable that stopped: the role is there, and the policies are gone. */
const REVOKED: PreviewPolicy = {
	...ENABLED,
	enabled: false,
	repository: undefined,
	branch: undefined,
	audience: undefined,
	problems: ['user "shop-ci-preview" is inactive', 'trust policy "github-actions-shop-preview" is missing'],
};

const TREE = {
	name: 'components',
	entries: [
		{ name: 'shop', entries: [] },
		{
			name: 'shop-pr-3',
			host: 'feature.app.cluster.example.com',
			entries: [],
			preview: {
				app: 'shop',
				pr: 3,
				repository: 'acme/shop',
				branch: 'feature',
				sha: '0123456789abcdef0123456789abcdef01234567',
				expiresAt: '2026-11-04T16:37:14.744Z',
			},
		},
		{ name: 'other-pr-9', entries: [], preview: { app: 'other', pr: 9 } },
	],
} as unknown as APIDirectoryEntry;

function renderPanel(
	{ policy, tree = TREE, treeFailed = false }: {
		policy: PreviewPolicy;
		tree?: APIDirectoryEntry;
		treeFailed?: boolean;
	},
) {
	cluster.operations.get_preview_policy = () => policy;
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
		mutationCache: new MutationCache({ onError: mutationErrorHandler }),
	});
	lastQueryClient = queryClient;
	render(
		<QueryClientProvider client={queryClient}>
			<ApplicationPreviews app="shop" tree={tree} treeFailed={treeFailed} />
		</QueryClientProvider>,
	);
}

let lastQueryClient: QueryClient;
const previewSwitch = () => screen.findByRole('switch', { name: 'Previews of shop' });

beforeEach(() => {
	cluster.calls.length = 0;
	route.clusterId = 'clu-1';
	Object.assign(keySource, { known: true, clusterInfoUnavailable: false });
	cluster.operations = {
		registration_info: () => ({ version: '5.4.0' }),
		list_secrets: () => ({ secrets: [], custody_fingerprint: null }),
		get_secrets_public_key: () => ({ public_key: 'key', fingerprint: 'print' }),
	};
	vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('ApplicationPreviews', () => {
	describe('before previews are on', () => {
		it('shows the toggle off and no problems, though Harper reports every record missing', async () => {
			renderPanel({ policy: NEVER_ENABLED, tree: { name: 'components', entries: [] } as never });
			expect((await previewSwitch()).getAttribute('aria-checked')).toBe('false');
			expect(screen.queryByText(/is missing/)).toBeNull();
			expect(screen.queryByRole('form', { name: 'Enable previews' })).toBeNull();
			expect(screen.queryByText('Live previews')).toBeNull();
		});

		it('asks for the inputs and warns about the site when the toggle goes on', async () => {
			renderPanel({ policy: NEVER_ENABLED });
			fireEvent.click(await previewSwitch());
			expect(screen.getByRole('form', { name: 'Enable previews' })).toBeTruthy();
			expect(screen.getByText('Previews are the same site as production')).toBeTruthy();
		});

		it('stays on after enabling, even when the read that follows fails', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () =>
					new Response(JSON.stringify({ id: 123, full_name: 'acme/shop', private: false }), { status: 200 })
				),
			);
			cluster.operations.enable_previews = () => {
				cluster.operations.get_preview_policy = () => {
					throw httpError(503, 'node is restarting');
				};
				return { ...ENABLED, message: 'Enabled previews of shop', created: [] };
			};
			renderPanel({ policy: NEVER_ENABLED });
			fireEvent.click(await previewSwitch());
			fireEvent.change(screen.getByLabelText('GitHub repository'), { target: { value: 'acme/shop' } });
			await screen.findByText('acme/shop, id 123.');
			fireEvent.click(screen.getByRole('button', { name: 'Enable previews' }));
			const status = within(await screen.findByRole('region', { name: 'Preview status' }));
			expect(status.getByText('Enabled')).toBeTruthy();
			expect((await previewSwitch()).getAttribute('aria-checked')).toBe('true');
			expect(screen.queryByRole('form', { name: 'Enable previews' })).toBeNull();
		});

		it('is not undone by a read that was already on its way when enable answered', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () =>
					new Response(JSON.stringify({ id: 123, full_name: 'acme/shop', private: false }), { status: 200 })
				),
			);
			let landStaleRead = () => undefined as void;
			const staleRead = new Promise<void>((resolve) => {
				landStaleRead = resolve;
			});
			cluster.operations.enable_previews = () => {
				cluster.operations.get_preview_policy = () => staleRead.then(() => NEVER_ENABLED);
				void lastQueryClient.refetchQueries({ queryKey: ['clu-1', 'get_preview_policy'] });
				return { ...ENABLED, message: 'Enabled previews of shop', created: [] };
			};
			renderPanel({ policy: NEVER_ENABLED });
			fireEvent.click(await previewSwitch());
			fireEvent.change(screen.getByLabelText('GitHub repository'), { target: { value: 'acme/shop' } });
			await screen.findByText('acme/shop, id 123.');
			fireEvent.click(screen.getByRole('button', { name: 'Enable previews' }));
			await screen.findByRole('region', { name: 'Preview status' });
			landStaleRead();
			await new Promise((resolve) => setTimeout(resolve));
			expect((await previewSwitch()).getAttribute('aria-checked')).toBe('true');
			expect(screen.getByRole('region', { name: 'Preview status' })).toBeTruthy();
		});

		it('reads no secrets for an application with no previews', async () => {
			renderPanel({ policy: NEVER_ENABLED });
			await previewSwitch();
			expect(cluster.calls.map((call) => call.operation)).not.toContain('list_secrets');
		});

		it('still lists a preview that outlived its policy, so it can be deleted', async () => {
			renderPanel({ policy: NEVER_ENABLED });
			await previewSwitch();
			expect(screen.getByRole('button', { name: 'Delete shop-pr-3' })).toBeTruthy();
		});
	});

	describe('once they are on', () => {
		it('shows the status from the policy', async () => {
			renderPanel({ policy: ENABLED });
			const status = within(await screen.findByRole('region', { name: 'Preview status' }));
			expect(status.getByText('Enabled')).toBeTruthy();
			expect(status.getByRole('link', { name: 'acme/shop' }).getAttribute('href')).toBe(
				'https://github.com/acme/shop',
			);
			expect(status.getByText('3')).toBeTruthy();
			expect(status.getByText('7 days')).toBeTruthy();
			expect(status.getByText('*.app.cluster.example.com')).toBeTruthy();
		});

		it('warns about shared data only in shared mode', async () => {
			renderPanel({ policy: ENABLED });
			await previewSwitch();
			expect(screen.queryByText("Previews share this cluster's data")).toBeNull();
			cleanup();
			renderPanel({
				policy: { ...ENABLED, grant: { names: ['shop-pr-*'], constraints: { hostSuffix: '.app.example.com' } } },
			});
			expect(await screen.findByText("Previews share this cluster's data")).toBeTruthy();
		});

		it("shows what to commit, with the audience as the variable's value", async () => {
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect(section.getByText('HARPER_PREVIEW_TARGET')).toBeTruthy();
			expect(section.getByText('https://cluster.example.com:9925/')).toBeTruthy();
			expect(section.getAllByText('.github/workflows/preview.yaml')).toHaveLength(2);
			expect(section.getAllByText('preview-cleanup').length).toBeGreaterThan(0);
			expect((await section.findByText(/pull_request_target:/)).textContent).not.toContain('domain:');
		});

		describe('the policy a public repository needs', () => {
			const policyStep = async (policy: PreviewPolicy) => {
				renderPanel({ policy });
				const section = within(await screen.findByRole('region', { name: 'What to commit' }));
				const step = section.getByText('On a public repository, let GitHub run this workflow.').closest('li');
				return within(step!);
			};

			it("names GitHub's settings path, the rule, and the one file to target", async () => {
				const step = await policyStep(ENABLED);
				expect(step.getByText('Settings → Actions → Policies')).toBeTruthy();
				expect(step.getByText('Restrict events')).toBeTruthy();
				expect(step.getByText('Active')).toBeTruthy();
				expect(step.getByText('.github/workflows/preview.yaml')).toBeTruthy();
				expect(step.getByText(/2026-12-02/)).toBeTruthy();
				expect(step.getByText(/doesn't apply to private repositories/)).toBeTruthy();
			});

			it("keeps an organization's policy to this repository, and says where to see what blocked a run", async () => {
				const step = await policyStep(ENABLED);
				expect(step.getByText('acme/shop')).toBeTruthy();
				expect(step.getByText(/as well as the file, or the policy applies to that path in every repository/))
					.toBeTruthy();
				expect(step.getByText(/every Active policy that applies has to allow/)).toBeTruthy();
				expect(step.getByText(/Policy insights.*shows which one blocked a run/)).toBeTruthy();
				expect(step.getByText(/ask its owner to allow it for this repository and file/)).toBeTruthy();
			});

			it('targets the file the policy pins, and the default one when it pins none', async () => {
				expect((await policyStep({ ...ENABLED, workflow: '.github/workflows/previews-prod.yaml' })).getByText(
					'.github/workflows/previews-prod.yaml',
				)).toBeTruthy();
				cleanup();
				expect((await policyStep({ ...ENABLED, workflow: undefined })).getByText('.github/workflows/preview.yaml'))
					.toBeTruthy();
			});

			it("links GitHub's guide to creating the policy and its announcement", async () => {
				const step = await policyStep(ENABLED);
				expect(step.getByRole('link', { name: "GitHub's guide to workflow execution policies" }).getAttribute('href'))
					.toBe(
						'https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution#creating-a-workflow-execution-policy',
					);
				expect(step.getByRole('link', { name: "GitHub's announcement" }).getAttribute('href')).toBe(
					'https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2',
				);
			});

			it('leaves the workflow on pull_request_target, which the cluster trusts', async () => {
				renderPanel({ policy: ENABLED });
				const section = within(await screen.findByRole('region', { name: 'What to commit' }));
				expect((await section.findByText(/pull_request_target:/)).textContent).toContain(
					'on:\n  pull_request_target:\n    types: [opened, reopened, synchronize, closed]',
				);
			});
		});

		it('writes a domain into the workflow only when it is not the default for the audience', async () => {
			renderPanel({
				policy: {
					...ENABLED,
					grant: { names: ['shop-pr-*'], constraints: { hostSuffix: '.apps.acme.dev', branchedDatabases: 'required' } },
				},
			});
			const section = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect((await section.findByText(/pull_request_target:/)).textContent).toContain('domain: "apps.acme.dev"');
		});

		it('turns off branched databases in the workflow when the policy shares the data', async () => {
			renderPanel({ policy: ENABLED });
			const branched = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect((await branched.findByText(/pull_request_target:/)).textContent).not.toContain('branched_databases');
			cleanup();
			renderPanel({
				policy: { ...ENABLED, grant: { names: ['shop-pr-*'], constraints: { hostSuffix: '.app.example.com' } } },
			});
			const shared = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect((await shared.findByText(/pull_request_target:/)).textContent).toContain('branched_databases: false');
		});

		it('holds the workflow back until it knows whether a token is sealed', async () => {
			let answerSecrets = () => undefined as void;
			cluster.operations.list_secrets = () =>
				new Promise((resolve) => {
					answerSecrets = () => resolve({ secrets: [], custody_fingerprint: null });
				});
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect(section.getByText(/Checking whether a GitHub token is sealed/)).toBeTruthy();
			expect(section.queryByRole('button', { name: 'Copy workflow' })).toBeNull();
			expect(section.queryByText(/pull_request_target:/)).toBeNull();
			answerSecrets();
			expect(await section.findByRole('button', { name: 'Copy workflow' })).toBeTruthy();
		});

		it('says the workflow may be missing the token when the secrets could not be read', async () => {
			cluster.operations.list_secrets = () => {
				throw httpError(500, 'node is restarting');
			};
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect(await section.findByText(/may be missing/)).toBeTruthy();
			expect(section.getByRole('button', { name: 'Copy workflow' })).toBeTruthy();
		});

		it('asks for the cleanup environment the policy pins, not the default', async () => {
			renderPanel({ policy: { ...ENABLED, cleanupEnvironment: 'teardown' } });
			const section = within(await screen.findByRole('region', { name: 'What to commit' }));
			expect((await section.findByText(/pull_request_target:/)).textContent).toContain('environment: "teardown"');
			expect((await section.findByText(/pull_request_target:/)).textContent).not.toContain(
				'environment: "preview-cleanup"',
			);
		});

		it("lists this application's previews, not another's", async () => {
			renderPanel({ policy: ENABLED });
			const live = within(await screen.findByRole('region', { name: 'Live previews' }));
			expect(live.getByRole('link', { name: '#3' }).getAttribute('href')).toBe('https://github.com/acme/shop/pull/3');
			expect(live.getByRole('link', { name: '0123456789ab' })).toBeTruthy();
			expect(live.getByRole('link', { name: 'https://feature.app.cluster.example.com/' })).toBeTruthy();
			expect(live.getByText('feature')).toBeTruthy();
			expect(live.queryByRole('button', { name: 'Delete other-pr-9' })).toBeNull();
		});

		it('does not call the list empty when it could not be read', async () => {
			for (const policy of [ENABLED, NEVER_ENABLED]) {
				renderPanel({ policy, tree: null as never, treeFailed: true });
				expect(await screen.findByText('The live previews could not be loaded.')).toBeTruthy();
				expect(screen.queryByText(/None yet/)).toBeNull();
				cleanup();
			}
		});

		it('builds no GitHub link from a repository that is not one', async () => {
			const tree = {
				name: 'components',
				entries: [{
					name: 'shop-pr-3',
					entries: [],
					preview: { app: 'shop', pr: 3, repository: 'javascript:alert(1)//x/y', sha: 'abc' },
				}],
			} as unknown as APIDirectoryEntry;
			renderPanel({ policy: ENABLED, tree });
			const live = within(await screen.findByRole('region', { name: 'Live previews' }));
			expect(live.queryByRole('link')).toBeNull();
			expect(live.getByText('#3')).toBeTruthy();
		});
	});

	describe('a setup with problems', () => {
		it('claims no data mode or limit for a role that has no grant', async () => {
			renderPanel({
				policy: {
					...REVOKED,
					grant: null,
					problems: ['role "shop-ci-preview" is not a preview role for shop-pr-* alone'],
				},
			});
			const status = within(await screen.findByRole('region', { name: 'Preview status' }));
			expect(status.queryByText('Shared')).toBeNull();
			expect(status.queryByText("The cluster's default")).toBeNull();
		});

		it('shows each problem and offers the disable that resumes', async () => {
			renderPanel({ policy: REVOKED });
			const status = within(await screen.findByRole('region', { name: 'Preview status' }));
			expect(status.getByText('Needs attention')).toBeTruthy();
			expect(status.getByText('user "shop-ci-preview" is inactive')).toBeTruthy();
			expect(status.getByText('trust policy "github-actions-shop-preview" is missing')).toBeTruthy();
			expect(status.getByRole('button', { name: 'Disable previews' })).toBeTruthy();
			expect(screen.queryByRole('region', { name: 'What to commit' })).toBeNull();
		});
	});

	describe('deleting a preview', () => {
		const deleteIt = async () => {
			fireEvent.click(await screen.findByRole('button', { name: 'Delete shop-pr-3' }));
			fireEvent.click(await screen.findByRole('button', { name: /^Drop$/ }));
		};

		it("sends the drop for that preview and shows each node's result", async () => {
			cluster.operations.drop_component = () => ({
				message: 'Successfully dropped: shop-pr-3',
				replicated: [{ node: 'node-2', message: 'Successfully dropped: shop-pr-3', requestId: 1 }],
			});
			renderPanel({ policy: ENABLED });
			await deleteIt();
			const live = within(await screen.findByRole('region', { name: 'Live previews' }));
			expect(await live.findByText('Dropped shop-pr-3')).toBeTruthy();
			expect(live.getByText('node-2: Successfully dropped: shop-pr-3')).toBeTruthy();
			expect(cluster.calls).toContainEqual({ operation: 'drop_component', project: 'shop-pr-3', replicated: true });
			expect(toast.success).toHaveBeenCalledWith('Dropped shop-pr-3');
		});

		it("marks Browse's schemas stale for the instance and its cluster after a drop from the instance's page", async () => {
			cluster.operations.drop_component = () => ({ message: 'Successfully dropped: shop-pr-3' });
			route.clusterId = 'its-cluster';
			renderPanel({ policy: ENABLED });
			lastQueryClient.setQueryData(['clu-1', 'component-schemas'], []);
			lastQueryClient.setQueryData(['its-cluster', 'component-schemas'], []);
			await deleteIt();
			await screen.findByText('Dropped shop-pr-3');
			await waitFor(() => {
				expect(lastQueryClient.getQueryState(['clu-1', 'component-schemas'])?.isInvalidated).toBe(true);
				expect(lastQueryClient.getQueryState(['its-cluster', 'component-schemas'])?.isInvalidated).toBe(true);
			});
		});

		it('does not replicate in Local Studio, which has no peers', async () => {
			cluster.operations.drop_component = () => ({ message: 'Successfully dropped: shop-pr-3' });
			route.clusterId = undefined;
			renderPanel({ policy: ENABLED });
			await deleteIt();
			await screen.findByText('Dropped shop-pr-3');
			expect(cluster.calls).toContainEqual({ operation: 'drop_component', project: 'shop-pr-3', replicated: false });
		});

		it('says so when a peer still holds it, and names why', async () => {
			cluster.operations.drop_component = () => ({
				message: 'Successfully dropped: shop-pr-3',
				replicated: [{ node: 'node-2', reason: 'timed out', status: 'failed' }],
			});
			renderPanel({ policy: ENABLED });
			await deleteIt();
			expect(await screen.findByText('shop-pr-3 was not fully dropped')).toBeTruthy();
			expect(screen.getByText('node-2: failed: timed out')).toBeTruthy();
			expect(toast.success).not.toHaveBeenCalled();
		});

		it('skips a null peer entry beside a failed one', async () => {
			cluster.operations.drop_component = () => ({
				message: 'Successfully dropped: shop-pr-3',
				replicated: [null, { node: 'node-2', reason: 'timed out', status: 'failed' }],
			});
			renderPanel({ policy: ENABLED });
			await deleteIt();
			expect(await screen.findByText('shop-pr-3 was not fully dropped')).toBeTruthy();
			expect(screen.getByText('node-2: failed: timed out')).toBeTruthy();
		});

		it('does not call an unanswered drop a failure, since it may have landed', async () => {
			cluster.operations.drop_component = () => {
				throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED', config: {} });
			};
			renderPanel({ policy: ENABLED });
			await deleteIt();
			expect(await screen.findByText('Outcome unknown')).toBeTruthy();
			expect(screen.queryByText('shop-pr-3 was not fully dropped')).toBeNull();
		});

		it('shows a refused drop as Harper worded it, in place of a toast', async () => {
			cluster.operations.drop_component = () => {
				throw httpError(409, 'A deploy of shop-pr-3 is in progress');
			};
			renderPanel({ policy: ENABLED });
			await deleteIt();
			expect(await screen.findByText('A deploy of shop-pr-3 is in progress')).toBeTruthy();
			expect(toast.error).not.toHaveBeenCalled();
			expect(console.error).not.toHaveBeenCalled();
		});
	});

	describe('disabling', () => {
		const confirmDisable = async () => {
			fireEvent.click(await previewSwitch());
			const dialog = within(await screen.findByRole('dialog'));
			expect(dialog.getByText(/revokes the CI identity/)).toBeTruthy();
			expect(dialog.getByText(/drops every preview of shop/)).toBeTruthy();
			fireEvent.click(dialog.getByRole('button', { name: 'Disable previews' }));
		};

		it('asks first, and calls nothing until confirmed', async () => {
			renderPanel({ policy: ENABLED });
			fireEvent.click(await previewSwitch());
			await screen.findByRole('dialog');
			fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			expect(cluster.calls.map((call) => call.operation)).not.toContain('disable_previews');
		});

		it('reports what was dropped and removed, and what was still deploying', async () => {
			let policy = ENABLED;
			cluster.operations.disable_previews = () => {
				policy = NEVER_ENABLED;
				return {
					message: 'Disabled previews of shop',
					app: 'shop',
					dropped: [
						{ node: 'node-1', project: 'shop-pr-3', deploymentId: 'd1', componentRemoved: true },
						{
							node: 'node-2',
							project: 'shop-pr-3',
							deploymentId: 'd1',
							componentRemoved: false,
							message: 'Kept its branched database storage',
						},
					],
					removed: ['user shop-ci-preview', 'role shop-ci-preview'],
					inProgress: ['shop-pr-4'],
				};
			};
			renderPanel({ policy });
			cluster.operations.get_preview_policy = () => policy;
			await confirmDisable();
			expect(await screen.findByText('Disabled previews of shop')).toBeTruthy();
			expect(screen.getByText('shop-pr-3 on node-1: dropped')).toBeTruthy();
			expect(screen.getByText('shop-pr-3 on node-2: Kept its branched database storage')).toBeTruthy();
			expect(screen.getByText('Removed user shop-ci-preview, role shop-ci-preview.')).toBeTruthy();
			expect(screen.getByText(/Still deploying when previews were revoked: shop-pr-4/)).toBeTruthy();
			await waitFor(async () => expect((await previewSwitch()).getAttribute('aria-checked')).toBe('false'));
		});

		it('reads as off when the disable landed, even if the read after it fails', async () => {
			cluster.operations.disable_previews = () => {
				cluster.operations.get_preview_policy = () => {
					throw httpError(503, 'node is restarting');
				};
				return { message: 'Disabled previews of shop', app: 'shop', dropped: [], removed: ['role shop-ci-preview'] };
			};
			renderPanel({ policy: ENABLED });
			await confirmDisable();
			expect(await screen.findByText('Disabled previews of shop')).toBeTruthy();
			await waitFor(async () => expect((await previewSwitch()).getAttribute('aria-checked')).toBe('false'));
			expect(screen.queryByRole('region', { name: 'Preview status' })).toBeNull();
			expect(screen.queryByRole('region', { name: 'GitHub token' })).toBeNull();
		});

		it('says why it stopped and offers the rerun, which resumes', async () => {
			let policy = ENABLED;
			const stopped = 'Previews of shop are revoked but not removed: shop-pr-3 on node-2: EPERM.';
			cluster.operations.disable_previews = () => {
				policy = REVOKED;
				throw httpError(500, stopped);
			};
			renderPanel({ policy });
			cluster.operations.get_preview_policy = () => policy;
			await confirmDisable();
			expect(await screen.findByText(stopped)).toBeTruthy();
			// Refetched despite the failure: the identity is gone, and the page has to say so.
			expect(await screen.findByText('user "shop-ci-preview" is inactive')).toBeTruthy();
			expect(console.error).toHaveBeenCalled();

			cluster.operations.disable_previews = () => {
				policy = NEVER_ENABLED;
				return { message: 'Disabled previews of shop', app: 'shop', dropped: [], removed: ['role shop-ci-preview'] };
			};
			fireEvent.click(screen.getByRole('button', { name: 'Run disable again' }));
			expect(await screen.findByText('Disabled previews of shop')).toBeTruthy();
			expect(screen.queryByText(stopped)).toBeNull();
			expect(cluster.calls.filter((call) => call.operation === 'disable_previews')).toHaveLength(2);
		});

		it('does not call an unanswered disable a failure of the drops, and still offers the rerun', async () => {
			cluster.operations.disable_previews = () => {
				throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED', config: {} });
			};
			renderPanel({ policy: ENABLED });
			await confirmDisable();
			expect(await screen.findByRole('button', { name: 'Run disable again' })).toBeTruthy();
			expect(screen.getByText('Outcome unknown')).toBeTruthy();
			expect(screen.getByText(/running disable again resumes it/)).toBeTruthy();
			expect(screen.queryByText(/did not finish disabling/)).toBeNull();
		});

		it('keeps the rerun on screen when the refetch after a failed disable fails too', async () => {
			cluster.operations.disable_previews = () => {
				cluster.operations.get_preview_policy = () => {
					throw httpError(500, 'node is restarting');
				};
				throw httpError(500, 'Previews of shop are revoked but not removed.');
			};
			renderPanel({ policy: ENABLED });
			await confirmDisable();
			expect(await screen.findByRole('button', { name: 'Run disable again' })).toBeTruthy();
			await waitFor(() =>
				expect(cluster.calls.filter((call) => call.operation === 'get_preview_policy').length).toBeGreaterThan(1)
			);
			expect(screen.getByRole('button', { name: 'Run disable again' })).toBeTruthy();
			expect(screen.queryByText(/could not be loaded/)).toBeNull();
		});
	});

	describe('the GitHub token', () => {
		const secret = {
			name: 'deploy.shop-pr-_.git.github.com',
			grants: ['shop-pr-*'],
		};
		const publicRepository = () =>
			vi.stubGlobal(
				'fetch',
				vi.fn(async () =>
					new Response(JSON.stringify({ id: 123, full_name: 'acme/shop', private: false }), { status: 200 })
				),
			);

		it('is not asked for on a public repository', async () => {
			publicRepository();
			renderPanel({ policy: ENABLED });
			await screen.findByRole('region', { name: 'What to commit' });
			await waitFor(() => expect(fetch).toHaveBeenCalled());
			expect(screen.queryByRole('region', { name: 'GitHub token' })).toBeNull();
			expect(cluster.calls.map((call) => call.operation)).not.toContain('get_secrets_public_key');
		});

		it("is asked for when GitHub cannot see the repository, and can't be read back", async () => {
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'GitHub token' }));
			expect(section.getByText('Not set')).toBeTruthy();
			expect(section.getByLabelText('Fine-grained token').getAttribute('type')).toBe('password');
		});

		it('says so when the cluster has no key to seal it with', async () => {
			cluster.operations.get_secrets_public_key = () => {
				throw httpError(400, 'secrets custody is not initialized on this node');
			};
			renderPanel({ policy: ENABLED });
			expect(await screen.findByText(/has no secrets key/)).toBeTruthy();
			expect(screen.queryByLabelText('Fine-grained token')).toBeNull();
		});

		it('marks the workflow once a token is sealed for every preview of the application', async () => {
			cluster.operations.list_secrets = () => ({ secrets: [secret], custody_fingerprint: 'print' });
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'GitHub token' }));
			expect(await section.findByText('Sealed')).toBeTruthy();
			const workflow = within(screen.getByRole('region', { name: 'What to commit' }));
			expect((await workflow.findByText(/pull_request_target:/)).textContent).toContain('credential: true');
		});

		const sealToken = async () => {
			const field = await screen.findByLabelText('Fine-grained token');
			fireEvent.change(field, { target: { value: ' github_pat_plaintext ' } });
			fireEvent.click(screen.getByRole('button', { name: 'Seal token' }));
			return field as HTMLInputElement;
		};

		it('seals it in the browser, then grants it to every preview, in two calls as the CLI does', async () => {
			cluster.operations.set_secret = () => ({ name: secret.name, kid: 'print', created: true });
			cluster.operations.grant_secret = () => ({ name: secret.name, grants: secret.grants, changed: true });
			renderPanel({ policy: ENABLED });
			const field = await sealToken();
			await waitFor(() => expect(field.value).toBe(''));
			const writes = cluster.calls.filter((call) => (call.operation as string).endsWith('_secret'));
			expect(writes).toEqual([
				{ operation: 'set_secret', name: secret.name, envelope: 'enc:v1:sealed', processEnv: false },
				{ operation: 'grant_secret', name: secret.name, component: 'shop-pr-*' },
			]);
			expect(JSON.stringify(cluster.calls)).not.toContain('github_pat_plaintext');
		});

		it('takes the plaintext out of the cache before the grant goes out', async () => {
			let duringGrant = '';
			cluster.operations.set_secret = () => ({ name: secret.name, kid: 'print', created: true });
			cluster.operations.grant_secret = async () => {
				// A grant goes over the network, and `gcTime: 0` removes the entry on the next tick.
				await new Promise((resolve) => setTimeout(resolve));
				duringGrant = JSON.stringify(lastQueryClient.getMutationCache().getAll().map((m) => m.state.variables));
				return { name: secret.name, grants: secret.grants, changed: true };
			};
			renderPanel({ policy: ENABLED });
			await sealToken();
			await waitFor(() => expect(duringGrant).not.toBe(''));
			expect(duringGrant).not.toContain('github_pat_plaintext');
		});

		it('leaves no plaintext in the mutation cache once it is sealed, or once sealing failed', async () => {
			cluster.operations.set_secret = () => ({ name: secret.name, kid: 'print', created: true });
			cluster.operations.grant_secret = () => ({ name: secret.name, grants: secret.grants, changed: true });
			renderPanel({ policy: ENABLED });
			await sealToken();
			await waitFor(() => expect(cluster.calls.map((call) => call.operation)).toContain('grant_secret'));
			const variables = () => JSON.stringify(lastQueryClient.getMutationCache().getAll().map((m) => m.state.variables));
			await waitFor(() => expect(variables()).not.toContain('github_pat_plaintext'));

			cleanup();
			cluster.operations.set_secret = () => {
				throw httpError(400, 'The envelope is malformed');
			};
			renderPanel({ policy: ENABLED });
			await sealToken();
			await waitFor(() => expect(toast.error).toHaveBeenCalled());
			await waitFor(() => expect(variables()).not.toContain('github_pat_plaintext'));
		});

		it('follows the write even when the read after it fails', async () => {
			cluster.operations.set_secret = () => ({ name: secret.name, kid: 'print', created: true });
			cluster.operations.grant_secret = () => {
				cluster.operations.list_secrets = () => {
					throw httpError(503, 'node is restarting');
				};
				return { name: secret.name, grants: secret.grants, changed: true };
			};
			renderPanel({ policy: ENABLED });
			await sealToken();
			const section = within(await screen.findByRole('region', { name: 'GitHub token' }));
			expect(await section.findByText('Sealed')).toBeTruthy();
			const workflow = within(screen.getByRole('region', { name: 'What to commit' }));
			expect((await workflow.findByText(/pull_request_target:/)).textContent).toContain('credential: true');
		});

		it('keeps the token in the field when sealing fails, to try again', async () => {
			cluster.operations.set_secret = () => {
				throw httpError(400, 'The envelope is malformed');
			};
			renderPanel({ policy: ENABLED });
			const field = await sealToken();
			await waitFor(() => expect(toast.error).toHaveBeenCalled());
			expect(field.value).toBe(' github_pat_plaintext ');
			expect(cluster.calls.map((call) => call.operation)).not.toContain('grant_secret');
		});

		it("says so when it can't tell which key to seal with", async () => {
			Object.assign(keySource, { known: false, clusterInfoUnavailable: true });
			renderPanel({ policy: ENABLED });
			expect(await screen.findByText(/info couldn't be loaded/)).toBeTruthy();
			expect(screen.queryByLabelText('Fine-grained token')).toBeNull();
		});

		it('does not take a secret granted to something else for it', async () => {
			cluster.operations.list_secrets = () => ({
				secrets: [{ ...secret, grants: ['another-component'] }],
				custody_fingerprint: 'print',
			});
			renderPanel({ policy: ENABLED });
			const section = within(await screen.findByRole('region', { name: 'GitHub token' }));
			expect(section.getByText('Not granted')).toBeTruthy();
			expect(section.getByText(/no preview can use it yet/)).toBeTruthy();
			const workflow = within(screen.getByRole('region', { name: 'What to commit' }));
			expect((await workflow.findByText(/pull_request_target:/)).textContent).not.toContain('credential: true');
		});

		it('still mentions a stored token after disabling, granted or not', async () => {
			cluster.operations.list_secrets = () => ({
				secrets: [{ ...secret, grants: [] }],
				custody_fingerprint: 'print',
			});
			cluster.operations.disable_previews = () => ({
				message: 'Disabled previews of shop',
				app: 'shop',
				dropped: [],
				removed: [],
			});
			renderPanel({ policy: ENABLED });
			await screen.findByText('Not granted');
			fireEvent.click(await previewSwitch());
			fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable previews' }));
			expect(await screen.findByText(/stays in Secrets/)).toBeTruthy();
		});
	});
});
