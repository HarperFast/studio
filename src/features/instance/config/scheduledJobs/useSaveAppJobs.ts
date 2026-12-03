import { InstanceClientIdConfig, InstanceTypeConfig } from '@/config/instanceClientConfig';
import { holdForWrite } from '@/features/instance/applications/lib/holdForWrite';
import { componentFilesAtOrUnder, getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { getComponents } from '@/integrations/api/instance/applications/getComponents';
import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SchedulerApp, schedulerApps } from './schedulerApps';

export class ConfigChangedError extends Error {
	constructor(file: string, readOnly?: string) {
		super(
			readOnly
				? `The app changed since this page loaded it. ${readOnly}`
				: `${file} changed on the instance since this page loaded it. Close this and open the job again from the refreshed page.`,
		);
		this.name = 'ConfigChangedError';
	}
}

interface SaveAppJobsVariables {
	app: SchedulerApp;
	/** The text the change was made against: `undefined` for an app with no config file. */
	baseText: string | undefined;
	change: (text: string | undefined) => string;
	/** The handler's module, for a change that writes a job: it must still be in the app. */
	handlerFile?: string;
	/** The instance's sign-out generation when the person asked for the save; by default, when it starts. */
	signOutGeneration?: number;
}

/**
 * Rewrites an app's config file the way the editor saves one (`set_component_file`, replicated on a cluster), after
 * checking it still holds what the change was made against. Nothing else stops two people's edits overwriting each other.
 * A new file is `config.yaml`, created only if the app still has none of the files Harper would read instead.
 */
export function saveAppJobs(
	params: InstanceClientIdConfig & InstanceTypeConfig,
	variables: SaveAppJobsVariables,
): Promise<{ file: string }> {
	const { app, signOutGeneration } = variables;
	return holdForWrite(
		params.entityId,
		`${app.name}/${app.configFile ?? 'config.yaml'}`,
		assertSession => checkAndSave(params, variables, assertSession),
		{ signOutGeneration },
	);
}

async function checkAndSave(
	params: InstanceClientIdConfig & InstanceTypeConfig,
	{ app, baseText, change, handlerFile }: SaveAppJobsVariables,
	assertSession: () => void,
): Promise<{ file: string }> {
	const fresh = schedulerApps(await getComponents(params)).find((candidate) => candidate.name === app.name);
	if (!fresh || fresh.configFile !== app.configFile) {
		throw new ConfigChangedError(fresh?.configFile ?? app.configFile ?? 'config.yaml');
	}
	if (fresh.readOnly) {
		throw new ConfigChangedError(app.configFile ?? 'config.yaml', fresh.readOnly);
	}
	if (handlerFile && !fresh.files.has(handlerFile)) {
		throw new ConfigChangedError(
			app.configFile ?? 'config.yaml',
			`${handlerFile} is no longer in ${app.name}, so Harper couldn’t load the job.`,
		);
	}
	const file = app.configFile ?? 'config.yaml';
	if (app.configFile) {
		const current = await getComponentFile({ ...params, project: app.name, file: app.configFile, encoding: 'utf8' });
		if (current.message !== baseText) {
			throw new ConfigChangedError(app.configFile);
		}
	}
	assertSession();
	await setComponentFile({ ...params, project: app.name, file, payload: change(baseText), encoding: 'utf8' });
	return { file };
}

export function useSaveAppJobs(params: InstanceClientIdConfig & InstanceTypeConfig) {
	const queryClient = useQueryClient();
	return useMutation({
		// The session is the one the person clicked in: a save paused offline runs only once back online.
		mutationFn: (variables: SaveAppJobsVariables & { signOutGeneration: number }) => saveAppJobs(params, variables),
		// The dialog shows the failure beside the change it refused.
		meta: { skipGlobalErrorToast: true },
		onError: (error) => {
			// Skipping the toast also skips `errorHandler`'s RUM report (AGENTS.md): keep it for anything but the refusal.
			if (!(error instanceof ConfigChangedError)) {
				console.error(error);
			}
		},
		onSettled: (_data, _error, { app }) =>
			Promise.all([
				// Only the config file: the editor may hold unsaved edits to the app's others.
				queryClient.invalidateQueries(
					componentFilesAtOrUnder(params.entityId, `${app.name}/${app.configFile ?? 'config.yaml'}`),
				),
				queryClient.invalidateQueries({ queryKey: [params.entityId, 'get_components'] }),
				queryClient.invalidateQueries({ queryKey: ['get_status', params.entityId] }),
			]),
	});
}
