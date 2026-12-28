import { validateDeployFromGitHubSearch } from '@/features/instance/config/deployFromGitHub/deployFromGitHubSearch';
import { validateDeploymentsSearch } from '@/features/instance/config/deployments/deploymentsSearch';
import { validatePreviewsSearch } from '@/features/instance/config/previews/previewsSearch';
import { extensionConfigPageComponent } from '@/features/instance/extensions/routes';
import { createInstanceLayoutRoute } from '@/features/instance/instanceLayoutRoute';
import { registrationInfoLoader } from '@/features/instance/registrationInfoLoader';
import { lazyPage } from '@/router/lazyPage';
import { createRoute } from '@tanstack/react-router';

const configAiModelsPage = lazyPage(() => import('@/features/instance/config/aiModels'), 'ConfigAiModelsIndex');
const configBackupsPage = lazyPage(() => import('@/features/instance/config/backups'), 'ConfigBackupsIndex');
const configCertificatesPage = lazyPage(
	() => import('@/features/instance/config/certificates'),
	'ConfigCertificatesIndex',
);
const configDeployFromGitHubPage = lazyPage(
	() => import('@/features/instance/config/deployFromGitHub'),
	'ConfigDeployFromGitHubIndex',
);
const configDeploymentsPage = lazyPage(
	() => import('@/features/instance/config/deployments'),
	'ConfigDeploymentsIndex',
);
const configDomainsPage = lazyPage(() => import('@/features/instance/config/domains'), 'ConfigDomainsIndex');
const configPage = lazyPage(() => import('@/features/instance/config/index'), 'ConfigIndex');
const configMcpPage = lazyPage(() => import('@/features/instance/config/mcp'), 'ConfigMcpIndex');
const configOverviewPage = lazyPage(() => import('@/features/instance/config/overview'), 'ConfigOverviewIndex');
const configPreviewsPage = lazyPage(() => import('@/features/instance/config/previews'), 'ConfigPreviewsIndex');
const configRolesPage = lazyPage(() => import('@/features/instance/config/roles'), 'ConfigRolesIndex');
const configScheduledJobsPage = lazyPage(
	() => import('@/features/instance/config/scheduledJobs'),
	'ConfigScheduledJobsIndex',
);
const configSecretsPage = lazyPage(() => import('@/features/instance/config/secrets'), 'ConfigSecretsIndex');
const configSSHKeysPage = lazyPage(() => import('@/features/instance/config/sshKeys'), 'ConfigSSHKeysIndex');
const configTrustPoliciesPage = lazyPage(
	() => import('@/features/instance/config/trustPolicies'),
	'ConfigTrustPoliciesIndex',
);
const configUsersPage = lazyPage(() => import('@/features/instance/config/users'), 'ConfigUsersIndex');
const configWafPage = lazyPage(() => import('@/features/instance/config/waf'), 'ConfigWafIndex');

export function createConfigRouteTree(instanceLayoutRoute: ReturnType<typeof createInstanceLayoutRoute>) {
	const instanceConfigRoute = createRoute({
		getParentRoute: () => instanceLayoutRoute,
		path: 'config',
		head: () => ({ meta: [{ title: 'Config — Harper Fabric' }] }),
		...configPage,
		loader: registrationInfoLoader,
	});
	const instanceOverviewRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: '/',
		head: () => ({ meta: [{ title: 'Overview — Harper Fabric' }] }),
		...configOverviewPage,
		loader: registrationInfoLoader,
	});

	const instanceConfigAiModelsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'ai-models',
		head: () => ({ meta: [{ title: 'AI Models — Harper Fabric' }] }),
		...configAiModelsPage,
	});

	const instanceConfigBackupsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'backups',
		head: () => ({ meta: [{ title: 'Backups — Harper Fabric' }] }),
		...configBackupsPage,
	});

	const instanceConfigRolesRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'roles',
		head: () => ({ meta: [{ title: 'Instance Roles — Harper Fabric' }] }),
		...configRolesPage,
	});
	const instanceConfigRoleRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'roles/$roleId',
		head: () => ({ meta: [{ title: 'Instance Roles — Harper Fabric' }] }),
		...configRolesPage,
	});

	const instanceConfigUsersRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'users',
		head: () => ({ meta: [{ title: 'Instance Users — Harper Fabric' }] }),
		...configUsersPage,
	});
	const instanceConfigUserRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'users/$username',
		head: () => ({ meta: [{ title: 'Instance Users — Harper Fabric' }] }),
		...configUsersPage,
	});

	const instanceConfigDomainsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'domains',
		head: () => ({ meta: [{ title: 'Instance Domains — Harper Fabric' }] }),
		...configDomainsPage,
	});

	const instanceConfigWafRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'firewall',
		head: () => ({ meta: [{ title: 'Firewall — Harper Fabric' }] }),
		...configWafPage,
	});

	const instanceConfigSSHKeysRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'ssh-keys',
		head: () => ({ meta: [{ title: 'SSH Keys — Harper Fabric' }] }),
		...configSSHKeysPage,
	});
	const instanceConfigSSHKeyRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'ssh-keys/$keyName',
		head: () => ({ meta: [{ title: 'SSH Keys — Harper Fabric' }] }),
		...configSSHKeysPage,
	});

	const instanceConfigDeploymentsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'deployments',
		validateSearch: validateDeploymentsSearch,
		head: () => ({ meta: [{ title: 'Deployments — Harper Fabric' }] }),
		...configDeploymentsPage,
	});
	const instanceConfigDeploymentRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'deployments/$deploymentId',
		validateSearch: validateDeploymentsSearch,
		head: () => ({ meta: [{ title: 'Deployments — Harper Fabric' }] }),
		...configDeploymentsPage,
	});

	const instanceConfigDeployFromGitHubRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'deploy-from-github',
		validateSearch: validateDeployFromGitHubSearch,
		head: () => ({ meta: [{ title: 'Deploy from GitHub — Harper Fabric' }] }),
		...configDeployFromGitHubPage,
	});

	const instanceConfigPreviewsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'previews',
		validateSearch: validatePreviewsSearch,
		head: () => ({ meta: [{ title: 'Previews — Harper Fabric' }] }),
		...configPreviewsPage,
	});

	const instanceConfigMcpRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'mcp',
		head: () => ({ meta: [{ title: 'MCP Server — Harper Fabric' }] }),
		...configMcpPage,
	});

	const instanceConfigScheduledJobsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'scheduled-jobs',
		head: () => ({ meta: [{ title: 'Scheduled Jobs — Harper Fabric' }] }),
		...configScheduledJobsPage,
		loader: registrationInfoLoader,
	});

	const instanceConfigSecretsRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'secrets',
		head: () => ({ meta: [{ title: 'Secrets — Harper Fabric' }] }),
		...configSecretsPage,
	});
	const instanceConfigSecretRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'secrets/$secretName',
		head: () => ({ meta: [{ title: 'Secrets — Harper Fabric' }] }),
		...configSecretsPage,
	});

	const instanceConfigTrustPoliciesRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'trust-policies',
		head: () => ({ meta: [{ title: 'Trust Policies — Harper Fabric' }] }),
		...configTrustPoliciesPage,
	});

	const instanceConfigCertificatesRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'certificates',
		head: () => ({ meta: [{ title: 'Certificates — Harper Fabric' }] }),
		...configCertificatesPage,
	});
	const instanceConfigCertificateRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'certificates/$certName',
		head: () => ({ meta: [{ title: 'Certificates — Harper Fabric' }] }),
		...configCertificatesPage,
	});

	const instanceConfigExtensionRoute = createRoute({
		getParentRoute: () => instanceConfigRoute,
		path: 'ext/$extensionKey',
		head: () => ({ meta: [{ title: 'Config — Harper Fabric' }] }),
		component: extensionConfigPageComponent,
	});

	return instanceConfigRoute.addChildren([
		instanceOverviewRoute,

		instanceConfigExtensionRoute,

		instanceConfigAiModelsRoute,

		instanceConfigBackupsRoute,

		instanceConfigRolesRoute,
		instanceConfigRoleRoute,

		instanceConfigUsersRoute,
		instanceConfigUserRoute,

		instanceConfigDomainsRoute,

		instanceConfigWafRoute,

		instanceConfigDeploymentsRoute,
		instanceConfigDeploymentRoute,

		instanceConfigDeployFromGitHubRoute,

		instanceConfigPreviewsRoute,

		instanceConfigMcpRoute,

		instanceConfigSSHKeysRoute,
		instanceConfigSSHKeyRoute,

		instanceConfigScheduledJobsRoute,

		instanceConfigSecretsRoute,
		instanceConfigSecretRoute,

		instanceConfigTrustPoliciesRoute,

		instanceConfigCertificatesRoute,
		instanceConfigCertificateRoute,
	]);
}
