export const forceBasicAuth = import.meta.env.VITE_FORCE_BASIC_AUTH === 'true';
export const isLocalStudio = import.meta.env.VITE_LOCAL_STUDIO === 'true';
/** Cluster presets stay off until their component packages and server support ship. */
export const clusterPresetsEnabled = import.meta.env.VITE_CLUSTER_PRESETS === 'true';
/** Scheduled scaling stays off until the control plane releases its schedule routes. */
export const scheduledScalingEnabled = import.meta.env.VITE_SCHEDULED_SCALING === 'true';

/** Hand-mirrors `DEPLOY_MODES` in `vite.config.ts`; `deployModes.test.ts` pins this to the env files. */
export const deployModes: ReadonlySet<string> = new Set(['dev', 'stage', 'prod']);

/**
 * Whether this bundle may report to third-party telemetry.
 *
 * `VITE_TELEMETRY_ENABLED` carries it: only the deploy action's build step sets it, and no file in
 * `.github/deploy-public-env` does, because those are read by a local `pnpm build --mode prod`
 * too — which otherwise produces a bundle identical to production. Setting the variable by hand
 * does enable reporting; the point is that no documented local workflow sets it by accident.
 *
 * `MODE` and `VITE_ENV_NAME` are defence in depth: a mode added here but missed in
 * `vite.config.ts` gets no `envDir`, so its env file is never read and it stays silent instead of
 * reporting with no `env` tag.
 */
export const isDeployedBuild = import.meta.env.VITE_TELEMETRY_ENABLED === 'true'
	&& !import.meta.env.DEV && !isLocalStudio
	&& deployModes.has(import.meta.env.MODE) && Boolean(import.meta.env.VITE_ENV_NAME);
export const localStudioDevUrl = import.meta.env.VITE_LOCAL_STUDIO_DEV_URL;
// Unset means no bot check on the public auth forms — matches central-manager,
// which only enforces reCAPTCHA where its own secret key is configured.
export const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY;
export const defaultOperationsApiPort = 9925;
export const defaultOperationsApiSecure = true;
export const defaultClusterUsername = 'HDB_ADMIN';

export const defaultInstanceRoute = '/';
export const defaultInstanceRouteUpOne = '../';

/**
 * The largest operations API request body, in bytes, an instance accepts by default: Harper's
 * `operationsApi.network.maxRequestBodySize`, inheriting `http.maxRequestBodySize`, falls back to 1 GiB.
 */
export const harperMaxRequestBodySize = 1024 * 1024 * 1024;
/**
 * The longest operation, in JSON characters, central manager relays through Fabric's proxy. It refuses a longer one
 * with a 400, "Fabric Connect body size must be less than 2MB" (`handleProxiedOperation`).
 */
export const fabricProxyMaxRequestBodySize = 1024 * 1024;

// The self-serve conversion target: what an expiring trial upgrades to. Studio otherwise picks
// plans by catalogue description, but this one is named in the flow itself, so the id is pinned
// here rather than matched on a display string.
export const hobbyistPlanId = 'fabric-block-hobbyist';

// Plans whose region set central-manager freezes: while one of these is on the cluster, a region
// change in the same request as a plan change is refused ("upgrade first, then change regions").
// Keyed on the cluster's CURRENT plan, not the one being selected.
export const regionFrozenPlanIds = ['fabric-block-trial', 'fabric-block-level-0'];
