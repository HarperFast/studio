import { isPlainObject, sameConfigValue } from '@/features/instance/config/overview/configDraft';
import {
	allowsEveryOrigin,
	corsAccessListAllows,
	matchesWildcardOrigins,
	operationsApiUsesHttpCorsList,
} from '@/features/instance/config/overview/studioAccessWarning';
import { ConfigurationInfoResponse } from '@/integrations/api/instance/status/getConfiguration';

// Not an interface, which isn't assignable to the `Record<string, unknown>` a save takes.
type CorsSettings = {
	http_cors: true;
	http_corsAccessList?: unknown[];
};

export interface HeldConfiguration {
	configuration: Pick<ConfigurationInfoResponse, 'http' | 'operationsApi'>;
	/** Of the Harper that holds it, which decides whether its wildcard origins count. */
	version: string | undefined;
}

const FASTIFY_ROUTES = 'any Fastify routes in its apps';
// The save restarts only the HTTP workers, and the operations server reads its list when Harper starts.
const OPERATIONS_API = 'its operations API (from the next full restart)';

// `get_configuration` answers with the file as it stands, so an edited `http` can hold anything.
function hasHttpSection({ configuration }: HeldConfiguration): boolean {
	return isPlainObject(configuration?.http);
}

function corsSettingsFor(held: HeldConfiguration, origin: string): CorsSettings {
	if (!hasHttpSection(held)) { throw new Error('The configuration has no usable http section.'); }
	const { cors, corsAccessList } = held.configuration.http;
	const listsOrigin = corsAccessListAllows(corsAccessList, origin, held.version);
	// Sent even where it is on: a save has Harper check the whole file, which the restart that follows applies.
	const enabled = { http_cors: true } as const;
	if (cors && listsOrigin && Array.isArray(corsAccessList)) { return enabled; }
	const listed: unknown[] = [corsAccessList ?? []].flat();
	// Harper's default list is [null], and its Fastify servers answer every origin when a list starts with null.
	const origins = listed.includes('*') ? listed : listed.filter(entry => typeof entry === 'string' && entry !== '');
	if (!listsOrigin) { origins.push(origin); }
	return sameConfigValue(origins, corsAccessList) ? enabled : { ...enabled, http_corsAccessList: origins };
}

function limitsOfSaving({ http_corsAccessList }: CorsSettings, { configuration }: HeldConfiguration): string[] {
	const { cors, corsAccessList } = configuration.http;
	if (!allowsEveryOrigin(corsAccessList) || allowsEveryOrigin(http_corsAccessList)) { return []; }
	return [
		...(cors ? [FASTIFY_ROUTES] : []),
		...(operationsApiUsesHttpCorsList(configuration) ? [OPERATIONS_API] : []),
	];
}

export function enableCorsOn(held: HeldConfiguration, origin: string, disclosed: readonly string[]): CorsSettings {
	const settings = corsSettingsFor(held, origin);
	const undisclosed = limitsOfSaving(settings, held).filter(limit => !disclosed.includes(limit));
	if (undisclosed.length > 0) {
		throw new Error(
			`This would also limit ${undisclosed.join(' and ')}, which the page had not said. Click again if that is fine.`,
		);
	}
	return settings;
}

function describeLimits(
	limits: readonly string[],
	target: 'cluster' | 'instance',
	oldest: string | undefined,
): string {
	if (limits.length === 0) { return ''; }
	// A cluster's own Config would save one list to every instance, over any that differ.
	const advice = target === 'instance'
		? 'the CORS access list. Every site has access today, so add any other that needs it to the list in Config first.'
		: "each instance's CORS access list. Where every site has access today, add any other that needs it to the list in that instance's own Config first.";
	const wildcards = matchesWildcardOrigins(oldest)
		? ''
		: " Before 5.4, Harper ignores wildcard origins such as https://*.example.com, so add each site's full address.";
	return ` The button below also limits ${
		limits.join(' and ')
	} to Studio and the origins already on ${advice}${wildcards}`;
}

/** `oldest` is the oldest Harper that a save can reach, whether or not its instance is among the answers. */
export function describeCorsRefusal(
	answers: readonly HeldConfiguration[],
	target: 'cluster' | 'instance',
	origin: string,
	oldest: string | undefined,
): { title: string; message: string; limits: string[] } | undefined {
	const instances = answers.filter(hasHttpSection);
	const refusing = instances.filter(({ configuration: { http }, version }) =>
		!http.cors || !corsAccessListAllows(http.corsAccessList, origin, version)
	);
	if (refusing.length === 0) { return undefined; }
	const limited = instances.flatMap(held => limitsOfSaving(corsSettingsFor(held, origin), held));
	const limits = [FASTIFY_ROUTES, OPERATIONS_API].filter(limit => limited.includes(limit));
	const note = describeLimits(limits, target, oldest);
	if (refusing.length < instances.length) {
		return {
			title: 'HTTP API Not Accessible on Some Instances',
			message:
				`Some of this cluster's instances don't allow requests from ${origin}, so API requests from the browser fail when one of them answers.${note}`,
			limits,
		};
	}
	const reason = refusing.some(({ configuration }) => configuration.http.cors)
		? `has CORS enabled, but ${origin} is not allowed`
		: 'has CORS disabled currently';
	return {
		title: 'CORS Disabled: HTTP API Not Accessible',
		message: `This ${target} ${reason}, so you won't be able to execute API requests from the browser.${note}`,
		limits,
	};
}
