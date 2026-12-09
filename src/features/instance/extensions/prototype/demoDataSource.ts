import type { ExtensionDataSource, ExtensionRecord } from '@/features/instance/extensions/dataSource';

/**
 * PROTOTYPE ONLY: an in-memory cluster for the demo components, so every scenario can be clicked
 * through on any cluster without deploying anything. Lives for the page's lifetime.
 */

const now = Date.now();
const hour = 3_600_000;

const tables: Record<string, ExtensionRecord[]> = {
	'redirects.Rule': [
		rule('r1', '/blog/*', 'https://www.example.com/articles/*', 301, true, 18_412),
		rule('r2', '/pricing-old', 'https://www.example.com/pricing', 301, true, 2_207),
		rule('r3', '/docs/v3/*', 'https://docs.example.com/v4/*', 308, true, 9_983),
		rule('r4', '/summer-sale', 'https://www.example.com/sale', 302, false, 0),
		rule('r5', '/careers', 'https://jobs.example.com', 301, true, 611),
		rule('r6', '/support', 'https://help.example.com', 307, true, 4_102),
	],
	'prerender.Settings': [{
		id: 'default',
		enabled: true,
		origin: 'https://www.example.com',
		refreshMinutes: 60,
		userAgents: 'Googlebot|Bingbot|DuckDuckBot|facebookexternalhit',
	}],
	'prerender.Page': [
		page('p1', '/', 'fresh', 0.2, 84),
		page('p2', '/pricing', 'fresh', 0.6, 61),
		page('p3', '/blog/launch-week', 'stale', 3.2, 142),
		page('p4', '/docs/getting-started', 'fresh', 0.9, 97),
		page('p5', '/customers', 'rendering', 5.5, 0),
	],
	// Hourly load for the last two days: an ISO 8601 hour, as a component might store it, and requests per second.
	'insights.Load': Array.from({ length: 48 }, (_, index) => {
		const at = Math.floor(now / hour) * hour - (47 - index) * hour;
		const daily = Math.sin(((at / hour) % 24 - 9) / 24 * 2 * Math.PI);
		const meanRps = Math.round(180 + 140 * daily + (index % 5) * 9);
		return { id: `l${index}`, hour: new Date(at).toISOString(), meanRps, peakRps: Math.round(meanRps * 1.6 + 25) };
	}),
	'cache.Stat': Array.from({ length: 24 }, (_, index) => ({
		id: `h${index}`,
		hour: index,
		hits: Math.round(4_000 + 3_000 * Math.sin(index / 3.8) + (index % 5) * 310),
		misses: Math.round(420 + 260 * Math.cos(index / 2.5) + (index % 3) * 90),
	})),
};

function rule(id: string, source: string, target: string, statusCode: number, enabled: boolean, hits: number) {
	return { id, source, target, statusCode, enabled, hits };
}

function page(id: string, path: string, status: string, hoursAgo: number, sizeKb: number) {
	return { id, path, status, renderedAt: now - hoursAgo * hour, sizeKb };
}

const latency = () => new Promise((resolve) => setTimeout(resolve, 250));

const minute = 60_000;

/** Client builds the demo's clients run, with how many of each and when one was last seen. */
const builds = [
	{ build: '3.4.1', platform: 'iOS', clients: 812, minutesAgo: 1, needsUpdate: false },
	{ build: '3.4.0', platform: 'Android', clients: 1_204, minutesAgo: 0, needsUpdate: false },
	{ build: '3.2.7', platform: 'iOS', clients: 96, minutesAgo: 14, needsUpdate: true },
	{ build: '3.1.0', platform: 'Android', clients: 41, minutesAgo: 180, needsUpdate: true },
	{ build: '2026.11.30', platform: 'Web', clients: 377, minutesAgo: 2, needsUpdate: false },
];

/** Reads per field over the last week; a deprecated field no client read is safe to remove. */
const fieldReads: [field: string, reads: number, deprecated: boolean][] = [
	['Order.id', 48_210, false],
	['Order.total', 41_877, false],
	['Order.status', 39_002, false],
	['Order.legacyStatus', 0, true],
	['Customer.name', 22_391, false],
	['Customer.fax', 0, true],
	['Customer.nickname', 1_204, true],
];

/** Live connections drift with the clock, so a section that refreshes visibly changes. */
function liveConnections(time: number): number {
	return Math.round(2_300 + 420 * Math.sin(time / (7 * minute)) + 90 * Math.sin(time / (53 * 1_000)));
}

/** What `client_insights_summary` answers: everything the dashboard's stats and builds table read. */
function clientInsightsSummary() {
	const time = Date.now();
	const fields = fieldUsage();
	return {
		connections: { live: liveConnections(time), peakToday: 2_847 },
		builds: {
			outdated: builds.filter((build) => build.needsUpdate).length,
			list: builds.map(({ minutesAgo, ...build }) => ({ ...build, lastSeen: time - minutesAgo * minute })),
		},
		fields: { removable: fields.filter((field) => field.removable).length },
	};
}

/** What `client_insights_history` answers: connections every 15 minutes, by platform, over `hours`. */
function connectionHistory(hours: number) {
	const step = 15 * minute;
	const end = Math.floor(Date.now() / step) * step;
	const count = Math.max(1, Math.min(Math.round(hours * 4), 7 * 24 * 4));
	return Array.from({ length: count }, (_, index) => {
		const time = end - (count - 1 - index) * step;
		const connections = liveConnections(time);
		const ios = Math.round(connections * 0.38);
		const android = Math.round(connections * 0.45);
		return { time, connections, ios, android, web: connections - ios - android };
	});
}

/** What `client_insights_setup` answers: a snippet with this cluster's own address in it. */
function clientSetup() {
	const endpoint = 'https://demo-cluster.example.com:9926/ClientReport/';
	return {
		endpoint,
		snippet: [
			`await fetch('${endpoint}', {`,
			"\tmethod: 'POST',",
			"\theaders: { 'Content-Type': 'application/json' },",
			"\tbody: JSON.stringify({ build: '3.4.1', platform: 'ios', fieldsRead: ['title', 'body'] }),",
			'});',
			'',
		].join('\n'),
	};
}

function fieldUsage() {
	return fieldReads.map(([field, reads, deprecated]) => ({
		id: field,
		field,
		reads,
		deprecated,
		removable: deprecated && reads === 0,
	}));
}

function rows(database: string, table: string): ExtensionRecord[] {
	return (tables[`${database}.${table}`] ??= []);
}

export const demoDataSource: ExtensionDataSource = {
	id: 'prototype-demo',
	async list(database, table) {
		await latency();
		return { records: rows(database, table).map((record) => ({ ...record })), truncated: false };
	},
	async count(database, table, where) {
		await latency();
		const conditions = Object.entries(where ?? {});
		const count =
			rows(database, table).filter((record) =>
				conditions.every(([attribute, expected]) => record[attribute] === expected)
			).length;
		return { count, bound: 'exact' };
	},
	async get(database, table, primaryKey, id, attributes) {
		await latency();
		const record = rows(database, table).find((candidate) => candidate[primaryKey] === id);
		// As Harper projects one: an attribute the record lacks reads as null (resources/Table.ts:9031).
		return record
			&& Object.fromEntries([...new Set([primaryKey, ...attributes])].map((name) => [name, record[name] ?? null]));
	},
	async insert(database, table, record) {
		await latency();
		const list = rows(database, table);
		const id = record.id ?? crypto.randomUUID();
		if (list.some((candidate) => candidate.id === id)) {
			throw new Error(`A record with id ${String(id)} already exists`);
		}
		list.push({ hits: database === 'redirects' ? 0 : undefined, ...record, id });
	},
	async update(database, table, record) {
		await latency();
		const existing = rows(database, table).find((candidate) => candidate.id === record.id);
		if (!existing) {
			throw new Error(`No record with id ${String(record.id)}`);
		}
		Object.assign(existing, record);
	},
	async remove(database, table, id) {
		await latency();
		const list = rows(database, table);
		tables[`${database}.${table}`] = list.filter((candidate) => candidate.id !== id);
	},
	async send(request) {
		await latency();
		switch (request.operation) {
			case 'prerender_refresh':
				for (const record of rows('prerender', 'Page')) {
					Object.assign(record, { status: 'rendering' });
				}
				return { queued: rows('prerender', 'Page').length };
			case 'prerender_purge':
				for (const record of rows('prerender', 'Page')) {
					Object.assign(record, { status: 'purged', sizeKb: 0 });
				}
				return { purged: rows('prerender', 'Page').length };
			case 'cache_flush':
				return { flushed: 1_284 };
		}
		if (request.operation === 'search_by_value' && typeof request.database === 'string') {
			return rows(request.database, String(request.table)).map((record) => ({ ...record }));
		}
		throw new Error(`The demo cluster does not implement ${request.operation}`);
	},
	async readOperation(request) {
		await latency();
		switch (request.operation) {
			case 'client_insights_summary':
				return clientInsightsSummary();
			case 'client_insights_fields':
				return fieldUsage();
			case 'client_insights_setup':
				return clientSetup();
			case 'client_insights_history':
				return connectionHistory(typeof request.hours === 'number' ? request.hours : 24);
		}
		throw new Error(`The demo cluster does not implement ${request.operation}`);
	},
};
