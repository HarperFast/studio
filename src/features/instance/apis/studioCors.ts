import { sameConfigValue } from '@/features/instance/config/overview/configDraft';
import {
	allowsEveryOrigin,
	corsAccessListAllows,
	matchesWildcardOrigins,
	operationsApiUsesHttpCorsList,
} from '@/features/instance/config/overview/studioAccessWarning';
import { ConfigurationInfoResponse } from '@/integrations/api/instance/status/getConfiguration';

// Not an interface, which isn't assignable to the `Record<string, unknown>` a save takes.
type CorsSettings = {
	http_cors?: boolean;
	http_corsAccessList?: (string | null)[];
};

export interface HeldConfiguration {
	configuration: ConfigurationInfoResponse;
	/** Of the Harper that holds it, which decides whether its wildcard origins count. */
	version: string | undefined;
}

const FASTIFY_ROUTES = 'any Fastify routes in its apps';
// The save restarts only the HTTP workers, and the operations server reads its list when Harper starts.
const OPERATIONS_API = 'its operations API (from the next full restart)';

/** Every origin the instance lists stays, and a list that already works is left as it is. */
function corsSettingsFor({ configuration, version }: HeldConfiguration, origin: string): CorsSettings {
	const http = configuration?.http;
	if (!http) { throw new Error('The answer has no http section.'); }
	const { cors, corsAccessList } = http;
	const listsOrigin = corsAccessListAllows(corsAccessList, origin, version);
	if (cors && listsOrigin && Array.isArray(corsAccessList)) { return {}; }
	const listed = [corsAccessList ?? []].flat();
	// Harper's default list is [null], and its Fastify servers answer every origin when a list starts with null.
	const origins = listed.includes('*') ? listed : listed.filter(entry => !!entry);
	if (!listsOrigin) { origins.push(origin); }
	return {
		...(cors ? {} : { http_cors: true }),
		...(sameConfigValue(origins, corsAccessList) ? {} : { http_corsAccessList: origins }),
	};
}

/** What saving the settings takes away from sites that can use the instance today. */
function limitsOf({ http_corsAccessList }: CorsSettings, { configuration }: HeldConfiguration): string[] {
	const { cors, corsAccessList } = configuration.http;
	if (!allowsEveryOrigin(corsAccessList) || allowsEveryOrigin(http_corsAccessList)) { return []; }
	return [
		...(cors ? [FASTIFY_ROUTES] : []),
		...(operationsApiUsesHttpCorsList(configuration) ? [OPERATIONS_API] : []),
	];
}

/** The settings that open an instance's REST API to `origin`. Throws when they would limit what `disclosed` leaves out. */
export function enableCorsOn(held: HeldConfiguration, origin: string, disclosed: readonly string[]): CorsSettings {
	const settings = corsSettingsFor(held, origin);
	const undisclosed = limitsOf(settings, held).filter(limit => !disclosed.includes(limit));
	if (undisclosed.length > 0) {
		throw new Error(
			`This would also limit ${undisclosed.join(' and ')}, which the page had not said. Click again if that is fine.`,
		);
	}
	return settings;
}

function describeLimits(instances: readonly HeldConfiguration[], limits: readonly string[]): string {
	if (limits.length === 0) { return ''; }
	const [firstList, ...otherLists] = instances.map(({ configuration }) => configuration.http.corsAccessList);
	// A cluster's Config saves one list to every instance, so it would undo lists that differ.
	const advice = otherLists.every(list => sameConfigValue(list, firstList))
		? 'the CORS access list. Every site has access today, so add any other that needs it to the list in Config first.'
		: "each instance's CORS access list. Where every site has access today, add any other that needs it to the list in that instance's own Config first.";
	const wildcards = instances.every(({ version }) => matchesWildcardOrigins(version))
		? ''
		: " Before 5.4, Harper ignores wildcard origins such as https://*.example.com, so add each site's full address.";
	return ` The button below also limits ${
		limits.join(' and ')
	} to Studio and the origins already on ${advice}${wildcards}`;
}

export function describeCorsRefusal(
	instances: readonly HeldConfiguration[],
	target: 'cluster' | 'instance',
	origin: string,
): { title: string; message: string; limits: string[] } | undefined {
	const refusing = instances.filter(({ configuration: { http }, version }) =>
		!http.cors || !corsAccessListAllows(http.corsAccessList, origin, version)
	);
	if (refusing.length === 0) { return undefined; }
	const limited = instances.flatMap(held => limitsOf(corsSettingsFor(held, origin), held));
	const limits = [FASTIFY_ROUTES, OPERATIONS_API].filter(limit => limited.includes(limit));
	const note = describeLimits(instances, limits);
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
