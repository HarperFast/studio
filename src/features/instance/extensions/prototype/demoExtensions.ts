import type { StudioExtensionManifest } from '@/features/instance/extensions/manifest';

/**
 * PROTOTYPE ONLY: components as they would declare themselves in their `config.yaml`, covering each
 * placement, each access style and both content kinds, then an operator dashboard drawing on each
 * capability beyond the 5.4 baseline (`STUDIO_CAPABILITIES`).
 */

const redirects: StudioExtensionManifest = {
	component: 'harper-redirects',
	pages: [{
		id: 'redirects',
		name: 'Redirects',
		icon: 'signpost',
		placement: 'tab',
		description: 'HTTP redirects served by every node before your application runs.',
		// Visible to anyone who can read the rules; add/edit/delete appear only for roles that can write.
		access: {
			tables: [{ database: 'redirects', table: 'Rule', actions: ['read'] }],
			optional: { tables: [{ database: 'redirects', table: 'Rule', actions: ['insert', 'update', 'delete'] }] },
		},
		content: {
			kind: 'sections',
			sections: [
				{
					type: 'stats',
					items: [
						{ label: 'Rules', icon: 'list', value: { kind: 'count', database: 'redirects', table: 'Rule' } },
						{
							label: 'Active',
							icon: 'circle-check',
							value: { kind: 'count', database: 'redirects', table: 'Rule', where: { enabled: true } },
						},
						{ label: 'Median lookup', icon: 'timer', value: { kind: 'static', value: '0.02 ms' } },
					],
				},
				{
					type: 'table',
					title: 'Rules',
					description: 'Matched against the request path, exact first, then the longest wildcard prefix.',
					database: 'redirects',
					table: 'Rule',
					itemName: 'redirect',
					columns: [
						{ attribute: 'source', label: 'From', format: 'code' },
						{ attribute: 'target', label: 'To', format: 'code' },
						{ attribute: 'statusCode', label: 'Status', format: 'badge' },
						{ attribute: 'enabled', label: 'Enabled', format: 'boolean' },
						{ attribute: 'hits', label: 'Hits (7d)', format: 'number' },
					],
					fields: [
						{ attribute: 'source', label: 'From path', input: 'text', required: true, placeholder: '/old-path/*' },
						{
							attribute: 'target',
							label: 'To URL',
							input: 'url',
							required: true,
							placeholder: 'https://example.com/new-path',
						},
						{
							attribute: 'statusCode',
							label: 'Status code',
							input: 'select',
							defaultValue: 301,
							options: [
								{ value: 301, label: '301 Moved Permanently' },
								{ value: 302, label: '302 Found' },
								{ value: 307, label: '307 Temporary Redirect' },
								{ value: 308, label: '308 Permanent Redirect' },
							],
						},
						{ attribute: 'enabled', label: 'Enabled', input: 'switch', defaultValue: true },
						{ attribute: 'note', label: 'Note', input: 'textarea', placeholder: 'Why this redirect exists' },
					],
				},
			],
		},
	}],
};

const prerender: StudioExtensionManifest = {
	component: 'harper-prerender',
	pages: [{
		id: 'prerendering',
		name: 'Pre-rendering',
		icon: 'layers',
		placement: 'config',
		description: 'Serve crawlers fully rendered HTML, refreshed on a schedule.',
		// Settings and cache purges are cluster-wide, so the component asks for super users only.
		access: {
			role: 'super_user',
			tables: [
				{ database: 'prerender', table: 'Settings', actions: ['read', 'insert', 'update'] },
				{ database: 'prerender', table: 'Page', actions: ['read'] },
			],
			operations: ['prerender_refresh', 'prerender_purge'],
		},
		content: {
			kind: 'sections',
			sections: [
				{
					type: 'form',
					title: 'Settings',
					database: 'prerender',
					table: 'Settings',
					recordId: 'default',
					fields: [
						{ attribute: 'enabled', label: 'Pre-render for crawlers', input: 'switch' },
						{
							attribute: 'origin',
							label: 'Origin',
							input: 'url',
							required: true,
							description: 'Where pages are fetched from to be rendered.',
						},
						{
							attribute: 'refreshMinutes',
							label: 'Refresh every (minutes)',
							input: 'number',
							required: true,
						},
						{
							attribute: 'userAgents',
							label: 'Crawler user agents',
							input: 'text',
							description: 'A regular expression matched against the User-Agent header.',
						},
					],
				},
				{
					type: 'actions',
					title: 'Cache',
					actions: [
						{
							label: 'Re-render all pages',
							icon: 'refresh-cw',
							request: { operation: 'prerender_refresh' },
							successMessage: 'Queued every page for rendering',
						},
						{
							label: 'Purge rendered pages',
							icon: 'trash-2',
							variant: 'destructive',
							confirm: 'Crawlers get un-rendered pages until each one is rendered again.',
							request: { operation: 'prerender_purge' },
							successMessage: 'Purged the rendered pages',
						},
					],
				},
				{
					type: 'table',
					title: 'Rendered pages',
					database: 'prerender',
					table: 'Page',
					columns: [
						{ attribute: 'path', label: 'Path', format: 'code' },
						{ attribute: 'status', label: 'Status', format: 'badge' },
						{ attribute: 'renderedAt', label: 'Rendered', format: 'datetime' },
						{ attribute: 'sizeKb', label: 'Size (KB)', format: 'number' },
					],
				},
			],
		},
	}],
};

const cacheInsights: StudioExtensionManifest = {
	component: 'cache-insights',
	pages: [{
		id: 'insights',
		name: 'Cache Insights',
		icon: 'chart-line',
		placement: 'tab',
		description: 'Hit rates by hour, and a flush through an operation the component registers.',
		access: {
			tables: [{ database: 'cache', table: 'Stat', actions: ['read'] }],
			operations: ['cache_flush'],
		},
		content: {
			kind: 'sections',
			sections: [
				{
					type: 'stats',
					items: [
						{ label: 'Hours tracked', icon: 'clock', value: { kind: 'count', database: 'cache', table: 'Stat' } },
						{ label: 'Hit rate', icon: 'gauge', value: { kind: 'static', value: '91%' } },
					],
				},
				{
					type: 'actions',
					title: 'Cache',
					actions: [{
						label: 'Flush the cache',
						icon: 'eraser',
						variant: 'destructive',
						confirm: 'Every request misses until the cache warms up again.',
						request: { operation: 'cache_flush' },
						successMessage: 'Flushed the cache',
					}],
				},
				{
					type: 'table',
					title: 'By hour',
					database: 'cache',
					table: 'Stat',
					columns: [
						{ attribute: 'hour', label: 'Hour', format: 'number' },
						{ attribute: 'hits', label: 'Hits', format: 'number' },
						{ attribute: 'misses', label: 'Misses', format: 'number' },
					],
				},
			],
		},
	}],
};

/**
 * An operator dashboard for a component that serves API clients: what it reads comes from operations it
 * registers, so the page needs `operation-data` and declares those operations (super users, or a role whose
 * allowlist names them). `demoDataSource` answers them.
 */
const clientInsights: StudioExtensionManifest = {
	component: 'client-insights',
	pages: [{
		id: 'dashboard',
		name: 'Client Insights',
		icon: 'radio-tower',
		placement: 'tab',
		description: 'Live connections, the client builds in use, and which fields they still read.',
		access: {
			tables: [{ database: 'insights', table: 'Load', actions: ['read'] }],
			// Reads: sections send these unasked, on view and on every refresh, so they only read.
			reads: ['client_insights_summary', 'client_insights_fields', 'client_insights_history'],
			// Actions: sent only when the viewer asks.
			operations: ['client_insights_lookup', 'client_insights_retire', 'client_insights_export'],
		},
		content: {
			kind: 'sections',
			sections: [
				{
					type: 'stats',
					requires: ['operation-data'],
					// One request feeds all four: they read the same operation with the same args.
					refreshSeconds: 15,
					items: [
						{
							label: 'Live connections',
							icon: 'plug',
							value: { kind: 'operation', operation: 'client_insights_summary', path: 'connections.live' },
						},
						{
							label: 'Peak today',
							icon: 'trending-up',
							value: { kind: 'operation', operation: 'client_insights_summary', path: 'connections.peakToday' },
						},
						{
							label: 'Builds to update',
							icon: 'circle-arrow-up',
							value: { kind: 'operation', operation: 'client_insights_summary', path: 'builds.outdated' },
						},
						{
							label: 'Fields safe to remove',
							icon: 'scissors',
							value: { kind: 'operation', operation: 'client_insights_summary', path: 'fields.removable' },
						},
					],
				},
				{
					type: 'chart',
					requires: ['chart', 'operation-data'],
					title: 'Connections',
					description: 'Open connections over the last 24 hours, every 15 minutes.',
					source: { operation: 'client_insights_history', args: { hours: 24 } },
					refreshSeconds: 60,
					x: 'time',
					series: [{ attribute: 'connections', label: 'Connections' }],
					format: 'count',
				},
				{
					type: 'chart',
					requires: ['chart', 'operation-data'],
					title: 'Connections by platform',
					style: 'stacked-area',
					// The same request as the chart above, so one read draws both.
					source: { operation: 'client_insights_history', args: { hours: 24 } },
					x: 'time',
					series: [
						{ attribute: 'ios', label: 'iOS' },
						{ attribute: 'android', label: 'Android' },
						{ attribute: 'web', label: 'Web' },
					],
					format: 'count',
				},
				{
					type: 'chart',
					requires: ['chart'],
					title: 'Peak load',
					description: 'Requests per second, the busiest minute of each hour, from a table the component keeps.',
					database: 'insights',
					table: 'Load',
					x: 'hour',
					series: [{ attribute: 'peakRps', label: 'Peak' }, { attribute: 'meanRps', label: 'Mean' }],
					format: 'count',
					unit: '/s',
				},
				{
					type: 'table',
					requires: ['operation-data'],
					title: 'Client builds',
					description: 'Builds seen in the last 7 days. One older than the minimum supported build needs updating.',
					source: { operation: 'client_insights_summary', path: 'builds.list' },
					refreshSeconds: 60,
					columns: [
						{ attribute: 'build', label: 'Build', format: 'code' },
						{ attribute: 'platform', label: 'Platform' },
						{ attribute: 'clients', label: 'Clients', format: 'number' },
						{ attribute: 'lastSeen', label: 'Last seen', format: 'datetime' },
						{ attribute: 'needsUpdate', label: 'Needs update', format: 'boolean' },
					],
				},
				{
					type: 'table',
					requires: ['operation-data'],
					title: 'Field usage',
					description: 'Reads of each field over the last 7 days. A deprecated field no client read is safe to remove.',
					source: { operation: 'client_insights_fields', args: { days: 7 } },
					columns: [
						{ attribute: 'field', label: 'Field', format: 'code' },
						{ attribute: 'reads', label: 'Reads (7d)', format: 'number' },
						{ attribute: 'deprecated', label: 'Deprecated', format: 'boolean' },
						{ attribute: 'removable', label: 'Safe to remove', format: 'boolean' },
					],
				},
				{
					type: 'link',
					requires: ['link'],
					title: 'Load by the hour',
					description: 'The rows behind the peak load chart, as the component stores them.',
					label: 'Open the Load table',
					icon: 'table',
					link: { page: 'databases', database: 'insights', table: 'Load' },
				},
				{
					type: 'actions',
					requires: ['link'],
					title: 'When something looks wrong',
					actions: [
						{ label: 'View logs', icon: 'scroll-text', link: { page: 'logs' } },
						{ label: 'Let a role see this page', icon: 'handshake', link: { page: 'roles' } },
						{ label: 'Change the reporting key', icon: 'lock', link: { page: 'secrets' } },
					],
				},
				{
					type: 'actions',
					title: 'Tools',
					description: 'Look closer at a build or a field.',
					actions: [
						{
							label: 'Clients on a build',
							icon: 'search',
							requires: ['action-io'],
							request: { operation: 'client_insights_lookup' },
							inputs: [{
								attribute: 'build',
								label: 'Build',
								input: 'select',
								required: true,
								options: [
									{ value: '3.4.1', label: '3.4.1 (iOS)' },
									{ value: '3.4.0', label: '3.4.0 (Android)' },
									{ value: '3.2.7', label: '3.2.7 (iOS)' },
									{ value: '3.1.0', label: '3.1.0 (Android)' },
									{ value: '2026.11.30', label: '2026.11.30 (Web)' },
								],
							}],
							result: {
								kind: 'table',
								path: 'clients',
								columns: [
									{ attribute: 'client', label: 'Client', format: 'code' },
									{ attribute: 'platform', label: 'Platform' },
									{ attribute: 'lastSeen', label: 'Last seen', format: 'datetime' },
									{ attribute: 'fieldsRead', label: 'Fields read', format: 'number' },
								],
							},
						},
						{
							label: 'Can this field go?',
							icon: 'scissors',
							requires: ['action-io'],
							request: { operation: 'client_insights_retire' },
							inputs: [{
								attribute: 'field',
								label: 'Field',
								input: 'text',
								required: true,
								placeholder: 'Customer.fax',
								description: 'A field as Type.field, such as Order.legacyStatus.',
							}],
							result: { kind: 'json' },
						},
						{
							label: 'Export field usage',
							icon: 'download',
							requires: ['action-io'],
							request: { operation: 'client_insights_export' },
							inputs: [{ attribute: 'days', label: 'Days', input: 'number', defaultValue: 7 }],
							result: { kind: 'download', path: 'csv', filename: 'field-usage.csv' },
						},
					],
				},
			],
		},
	}, {
		id: 'setup',
		name: 'Client setup',
		icon: 'book-open',
		placement: 'config',
		description: 'How to point a client at this cluster and turn on reporting.',
		access: { reads: ['client_insights_setup'], operations: ['client_insights_snippet'] },
		content: {
			kind: 'sections',
			sections: [
				{
					type: 'markdown',
					requires: ['markdown'],
					title: 'Connecting a client',
					body: [
						'Clients report their **build**, **platform** and the fields they read, so the',
						'[dashboard](https://docs.harperdb.io/) can tell you which builds need updating and which',
						'fields are safe to remove.',
						'',
						"1. Turn on reporting in the component's configuration.",
						"2. Point each client at this cluster's report endpoint, below.",
						'3. Ship the build, and watch it appear under **Client builds**.',
						'',
						'| Setting | Default | Meaning |',
						'| --- | --- | --- |',
						'| `retainDays` | `30` | How long reports are kept |',
						'| `sampleRate` | `1` | The share of sessions that report |',
						'',
						'> Reports hold no user data: only a build, a platform and field names.',
					].join('\n'),
				},
				{
					type: 'code',
					requires: ['code'],
					title: 'Turn on reporting',
					language: 'YAML',
					description: "Add this to the component's entry in config.yaml.",
					code: 'client-insights:\n  package: client-insights\n  retainDays: 30\n  sampleRate: 1\n',
				},
				{
					type: 'code',
					requires: ['code', 'operation-data'],
					title: 'Report from a client',
					language: 'TypeScript',
					description: "The component writes this with the cluster's own address, so it can be pasted as is.",
					source: { operation: 'client_insights_setup', path: 'snippet' },
				},
				{
					type: 'actions',
					actions: [{
						label: 'Snippet in another language',
						icon: 'code',
						requires: ['action-io'],
						request: { operation: 'client_insights_snippet' },
						inputs: [{
							attribute: 'language',
							label: 'Language',
							input: 'select',
							defaultValue: 'shell',
							options: [
								{ value: 'shell', label: 'Shell (curl)' },
								{ value: 'python', label: 'Python' },
								{ value: 'typescript', label: 'TypeScript' },
							],
						}],
						result: { kind: 'code', path: 'snippet' },
					}],
				},
			],
		},
	}],
};

export const DEMO_EXTENSIONS: StudioExtensionManifest[] = [redirects, prerender, cacheInsights, clientInsights];

export const DEMO_COMPONENT_LABELS: Record<string, string> = {
	'harper-redirects': 'Redirects (tab · Studio-drawn · readers see it, writers edit)',
	'harper-prerender': 'Pre-rendering (Config · Studio-drawn · super users only)',
	'cache-insights': 'Cache Insights (tab · Studio-drawn · flush needs its operation)',
	'client-insights': 'Client Insights (tab and Config · newer capabilities · reads its own operations)',
};
