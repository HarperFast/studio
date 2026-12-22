// The Fabric Connect proxy routes operations through these central-manager paths (see
// getInstanceClient). A URL whose PATH carries either segment points at the proxy, not the instance,
// so it must never receive an instance Bearer JWT or typed credentials — those would reach the central
// manager. The check is on the parsed pathname (case-insensitive), so a host merely named
// `hdbinstance.example.com` isn't rejected, while any proxy path — bare, cased, concatenated
// (`/HDBInstance123`), or with a query string — is. It fails closed: an unparseable/relative URL
// (which we can't prove points at the instance) is treated as non-direct.
export function isDirectOperationsUrl(url: string | null | undefined): url is string {
	if (!url) {
		return false;
	}
	let pathname: string;
	try {
		pathname = new URL(url).pathname;
	} catch {
		return false;
	}
	return !isProxiedOperationsPath(pathname);
}

/** Central manager's proxy path for an entity's operations; `undefined` for an id it doesn't proxy. */
export function proxiedOperationsPath(id: string): string | undefined {
	if (id.startsWith('clu-')) {
		return `/Cluster/${id}/operation`;
	}
	if (id.startsWith('ins-')) {
		return `/HDBInstance/${id}/operation`;
	}
	return undefined;
}

/** Whether a URL path is one {@link proxiedOperationsPath} builds, however it is cased. */
export function isProxiedOperationsPath(pathname: string): boolean {
	return /\/(hdbinstance|cluster)/i.test(pathname);
}

/**
 * Whether a client's requests go through Fabric's proxy, read from its own `baseURL`, which is where they actually go.
 * A missing or relative one resolves against the page: production Local Studio is served by the instance it talks to.
 * One that can't be read counts as proxied.
 */
export function sendsThroughProxy(client: { defaults: { baseURL?: string } }): boolean {
	try {
		return isProxiedOperationsPath(new URL(client.defaults.baseURL ?? '', globalThis.location?.href).pathname);
	} catch {
		return true;
	}
}
