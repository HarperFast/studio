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

/**
 * What to save on an instance that holds this configuration, so that its REST API answers `origin`. Every origin it
 * lists stays, and a list that already works is left as it is.
 */
export function corsSettingsFor(
	{ http }: ConfigurationInfoResponse,
	origin: string,
	version: string | undefined,
): CorsSettings {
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

/** What saving `corsSettingsFor` on these instances takes away from sites that can use them today. */
function describeLimits(
	configurations: readonly ConfigurationInfoResponse[],
	origin: string,
	version: string | undefined,
): string {
	const limited = configurations.filter(configuration =>
		allowsEveryOrigin(configuration.http.corsAccessList)
		&& !allowsEveryOrigin(corsSettingsFor(configuration, origin, version).http_corsAccessList)
	);
	const surfaces = [
		...(limited.some(({ http }) => http.cors) ? ['any Fastify routes in its apps'] : []),
		// The save restarts only the HTTP workers, and the operations server reads its list when Harper starts.
		...(limited.some(operationsApiUsesHttpCorsList) ? ['its operations API (from the next full restart)'] : []),
	];
	if (surfaces.length === 0) { return ''; }
	const [firstList, ...otherLists] = configurations.map(({ http }) => http.corsAccessList);
	// A cluster's Config saves one list to every instance, so it would undo lists that differ.
	const advice = otherLists.every(list => sameConfigValue(list, firstList))
		? 'the CORS access list. Every site has access today, so add any other that needs it to the list in Config first.'
		: "each instance's CORS access list. Where every site has access today, add any other that needs it to the list in that instance's own Config first.";
	const wildcards = matchesWildcardOrigins(version)
		? ''
		: " Before 5.4, Harper ignores wildcard origins such as https://*.example.com, so add each site's full address.";
	return ` The button below also limits ${
		surfaces.join(' and ')
	} to Studio and the origins already on ${advice}${wildcards}`;
}

/** What the APIs tab says when an instance refuses `origin`, going by the configurations it has read. */
export function describeCorsRefusal(
	configurations: readonly ConfigurationInfoResponse[],
	target: 'cluster' | 'instance',
	origin: string,
	version: string | undefined,
): { title: string; message: string } | undefined {
	const refusing = configurations.filter(({ http }) =>
		!http.cors || !corsAccessListAllows(http.corsAccessList, origin, version)
	);
	if (refusing.length === 0) { return undefined; }
	const limits = describeLimits(configurations, origin, version);
	if (refusing.length < configurations.length) {
		return {
			title: 'HTTP API Not Accessible on Some Instances',
			message:
				`Some of this cluster's instances don't allow requests from ${origin}, so API requests from the browser fail when one of them answers.${limits}`,
		};
	}
	const reason = refusing.some(({ http }) => http.cors)
		? `has CORS enabled, but ${origin} is not allowed`
		: 'has CORS disabled currently';
	return {
		title: 'CORS Disabled: HTTP API Not Accessible',
		message: `This ${target} ${reason}, so you won't be able to execute API requests from the browser.${limits}`,
	};
}
