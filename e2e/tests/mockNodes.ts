import type { Page } from '@playwright/test';
import { nodes } from './mockClusterHosts';
import { cluster, fulfill, type Operation, readOperation, Refusal } from './mockStudio';

type Answer = object | ((operation: Operation, node: string) => unknown);

/**
 * The fixture cluster on two nodes, connected through Fabric Connect, whose proxy is how Studio reaches one node.
 * Returns every operation in order, with where it was sent `to`, and `down`: the nodes that refuse connections.
 */
export async function connectToNodes(page: Page, answers: Record<string, Answer>) {
	const sent: Array<Operation & { to: string }> = [];
	const down = new Set<string>();
	const known: Record<string, Answer> = {
		create_authentication_tokens: {
			operation_token: 'fixture-operation-token',
			refresh_token: 'fixture-refresh-token',
		},
		user_info: { username: 'admin', active: true, role: { role: 'super_user', permission: { super_user: true } } },
		registration_info: { version: '5.4.6' },
		get_studio_configuration: { pages: [] },
		get_status: { systemStatus: [], componentStatus: [], restartRequired: false },
		get_components: { name: 'components', entries: [] },
		...answers,
	};
	await page.addInitScript((id) => localStorage.setItem(`Studio:FabricConnect:${id}`, 'true'), cluster.id);
	await page.route(`**/Cluster/${cluster.id}`, route => route.fulfill({ json: { ...cluster, instances: nodes } }));
	const proxy = /\/(?:Cluster|HDBInstance)\/([^/]+)\/operation\/$/;
	await page.route(proxy, async route => {
		const operation = readOperation(route.request());
		const [, id] = route.request().url().match(proxy)!;
		// Central manager goes by recorded status, so for the cluster it asks the first node even while that one restarts.
		const node = id === cluster.id ? nodes[0] : nodes.find((known) => known.id === id);
		if (!node) {
			return route.fallback();
		}
		sent.push({ to: id === cluster.id ? 'cluster' : node.name, ...operation });
		if (down.has(node.name)) {
			return route.fulfill({ status: 500, json: `connect ECONNREFUSED /harper/server-links/${node.id}` });
		}
		const found = known[operation.operation] ?? new Refusal(400, `Operation '${operation.operation}' not found`);
		await fulfill(route, typeof found === 'function' ? await found(operation, node.name) : found);
	});
	return { sent, down };
}
