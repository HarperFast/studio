import type { StudioLink } from '@/features/instance/extensions/manifest';
import { resolveStudioLink, type StudioLinkContext } from '@/features/instance/extensions/studioLink';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { rootRouteTree } from '@/router/rootRouteTree';
import { parseSearch, stringifySearch } from '@/router/searchParams';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';

const superUser: LocalRolePermission = { super_user: true };
const grant = (read: boolean) => ({ read, insert: false, update: false, delete: false, attribute_permissions: [] });
const reader: LocalRolePermission = {
	super_user: false,
	shop: { tables: { Rule: grant(true), Audit: grant(false) } },
	vault: { tables: { Key: grant(false) } },
};

const cluster = { organizationId: 'org-a', clusterId: 'clu-b' };
const at: StudioLinkContext = {
	...cluster,
	application: 'shop-admin',
	permission: superUser,
	version: '5.4.6',
};

const LAYOUTS = {
	cluster: [{}, '/org-a/clu-b'],
	instance: [{ instanceId: 'ins-c' }, '/org-a/clu-b/instance/ins-c'],
} as const;

/** What Studio's own route tree makes of a link, by way of its address, as a click and then a reload would. */
function follow(link: StudioLink, context: StudioLinkContext) {
	const { target } = resolveStudioLink(link, context);
	if (!target) {
		throw new Error('expected a link that opens');
	}
	const open = (entry: string) =>
		createRouter({
			routeTree: rootRouteTree,
			history: createMemoryHistory({ initialEntries: [entry] }),
			context: { queryClient: new QueryClient(), authentication: {} },
			parseSearch,
			stringifySearch,
		});
	const { href } = open('/org-a/clu-b/x/shop-admin.links').buildLocation(target as never);
	const router = open(href);
	const { routeId, params, search } = router.matchRoutes(router.state.location).at(-1)!;
	return { href, routeId, params, search };
}

describe.each(Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[])(
	"a link's page, on a component page of the %s",
	(layout) => {
		const [params, base] = LAYOUTS[layout];
		const context = { ...at, ...params };

		it.each<[StudioLink, string, RegExp]>([
			[{ page: 'databases' }, '/databases', /\/databases\/\{-\$databaseName\}\/\{-\$tableName\}$/],
			[{ page: 'databases', database: 'shop' }, '/databases/shop', /\/databases\//],
			[{ page: 'databases', database: 'shop', table: 'Rule' }, '/databases/shop/Rule', /\/databases\//],
			[{ page: 'logs' }, '/logs?application=shop-admin', /\/logs$/],
			[{ page: 'roles' }, '/config/roles', /\/config\/roles$/],
			[{ page: 'secrets' }, '/config/secrets', /\/config\/secrets$/],
		])('is on the same entity: %o', (link, path, route) => {
			const followed = follow(link, context);
			expect(followed.href).toBe(base + path);
			expect(followed.routeId).toMatch(route);
			expect(followed.params).toMatchObject({ ...cluster, ...params });
		});

		it.each([
			'100% #1? & rules',
			'a/b',
			'../../config/users',
			'https://example.com/',
			'//example.com',
			'..',
			'...',
			'?log=1',
			'#/sign-in',
			'%2e%2e',
			'$tableName',
			'{-$tableName}',
			'__proto__',
			'Größe 表',
		])('opens a database and table of any name as one name each: %s', (name) => {
			const followed = follow({ page: 'databases', database: name, table: name }, context);
			expect(followed.routeId).toMatch(/\/databases\/\{-\$databaseName\}\/\{-\$tableName\}$/);
			expect(followed.params).toEqual({ ...cluster, ...params, databaseName: name, tableName: name });
		});
	},
);

it.each(['2026', '1.0', 'true', 'null', '@shop/admin'])('opens Logs for an application called %s', (application) => {
	const { href, search } = follow({ page: 'logs' }, { ...at, application });
	expect(href).toBe(`/org-a/clu-b/logs?application=${encodeURIComponent(application)}`);
	expect(search).toEqual({ application });
});

it('is at the root in local Studio, which has no organization or cluster', () => {
	const local = { ...at, organizationId: undefined, clusterId: undefined };
	const pages: StudioLink[] = [{ page: 'databases', database: 'shop' }, { page: 'logs' }, { page: 'roles' }, {
		page: 'secrets',
	}];
	expect(pages.map((link) => resolveStudioLink(link, local).target?.to)).toEqual([
		'/databases/{-$databaseName}/{-$tableName}',
		'/logs',
		'/config/roles',
		'/config/secrets',
	]);
});

describe('who can open a link', () => {
	const why = (
		link: StudioLink,
		permission: LocalRolePermission | undefined,
		context: Partial<StudioLinkContext> = {},
	) => resolveStudioLink(link, { ...at, permission, ...context }).blocked;

	it.each<StudioLink>([
		{ page: 'databases' },
		{ page: 'databases', database: 'empty' },
		{ page: 'databases', database: 'shop', table: 'Rule' },
		{ page: 'logs' },
		{ page: 'roles' },
		{ page: 'secrets' },
	])('a super user, whatever the page: %o', (link) => {
		expect(why(link, superUser)).toBeUndefined();
		expect(why(link, superUser, { version: undefined })).toBeUndefined();
	});

	it('nobody whose role is not known yet', () => {
		for (const page of ['databases', 'logs', 'roles', 'secrets'] as const) {
			expect(why({ page }, undefined)).toEqual(expect.any(String));
		}
	});

	it('only a super user, for Roles and Secrets, as Config itself has it', () => {
		for (const permission of [reader, { super_user: false, structure_user: true }]) {
			expect(why({ page: 'roles' }, permission)).toBe('Only super users can open Roles.');
			expect(why({ page: 'secrets' }, permission)).toBe('Only super users can open Secrets.');
		}
	});

	it('a role that can read the table, or do anything with some table of the database', () => {
		expect(why({ page: 'databases' }, reader)).toBeUndefined();
		expect(why({ page: 'databases', database: 'shop' }, reader)).toBeUndefined();
		expect(why({ page: 'databases', database: 'shop', table: 'Rule' }, reader)).toBeUndefined();
		expect(why({ page: 'databases', database: 'shop', table: 'Audit' }, reader))
			.toBe("Your role can't read shop.Audit.");
		expect(why({ page: 'databases', database: 'vault' }, reader)).toBe("Your role can't see any table in vault.");
	});

	it.each(['insert', 'update', 'delete'])(
		"a role that can only %s, for the database's overview but not the table",
		(action) => {
			const writer: LocalRolePermission = {
				super_user: false,
				shop: { tables: { Rule: { ...grant(false), [action]: true } } },
			};
			expect(why({ page: 'databases', database: 'shop' }, writer)).toBeUndefined();
			expect(why({ page: 'databases', database: 'shop', table: 'Rule' }, writer)).toBe(
				"Your role can't read shop.Rule.",
			);
		},
	);

	it('a role that manages the tables of some databases, for those', () => {
		const scoped: LocalRolePermission = { super_user: false, structure_user: ['shop'] };
		expect(why({ page: 'databases', database: 'shop' }, scoped)).toBeUndefined();
		expect(why({ page: 'databases', database: 'vault' }, scoped)).toBe("Your role can't see any table in vault.");
	});

	it('a role that manages tables, which may not have a grant on each', () => {
		const structureUser: LocalRolePermission = { super_user: false, structure_user: true };
		expect(why({ page: 'databases', database: 'empty' }, structureUser)).toBeUndefined();
		expect(why({ page: 'databases', database: 'shop', table: 'Rule' }, structureUser)).toBeUndefined();
	});

	it.each(['constructor', 'toString', '__proto__', 'super_user', 'operations'])(
		"no role without a grant on it, for a name an object or a role has anyway: '%s'",
		(name) => {
			expect(why({ page: 'databases', database: name }, reader)).toEqual(expect.any(String));
			expect(why({ page: 'databases', database: name, table: name }, reader)).toEqual(expect.any(String));
			expect(why({ page: 'databases', database: 'shop', table: name }, reader)).toEqual(expect.any(String));
		},
	);

	it('not a role whose allowed operations leave out what the page lists its databases with', () => {
		const allowlisted = { ...reader, operations: ['search_by_value'] } as LocalRolePermission;
		expect(why({ page: 'databases' }, allowlisted)).toBe("Your role can't open Databases.");
		expect(why({ page: 'databases' }, { ...reader, operations: ['describe_all'] } as LocalRolePermission))
			.toBeUndefined();
	});

	it("a role that can describe only one table at a time, for a table's own view", () => {
		const oneTable = { ...reader, operations: ['describe_table', 'search_by_value'] } as LocalRolePermission;
		expect(why({ page: 'databases', database: 'shop', table: 'Rule' }, oneTable)).toBeUndefined();
		expect(why({ page: 'databases', database: 'shop', table: 'Audit' }, oneTable))
			.toBe("Your role can't read shop.Audit.");
		expect(why({ page: 'databases', database: 'shop' }, oneTable)).toBe("Your role can't open Databases.");
		expect(why({ page: 'databases' }, oneTable)).toBe("Your role can't open Databases.");
		expect(why({ page: 'databases', database: 'shop', table: 'Rule' }, {
			...reader,
			operations: ['search_by_value'],
		} as LocalRolePermission)).toBe("Your role can't open Databases.");
	});

	it('Logs, for a role allowed to read the log, once the version that decides it is known', () => {
		expect(why({ page: 'logs' }, reader)).toBe("Your role can't open Logs.");
		const logReader = { ...reader, operations: ['read_log'] } as LocalRolePermission;
		expect(why({ page: 'logs' }, logReader)).toBeUndefined();
		expect(why({ page: 'logs' }, logReader, { version: undefined }))
			.toBe('Studio is still checking whether your role can open Logs.');
	});
});

it("says why it couldn't be read, to a super user too", () => {
	const link: StudioLink = { page: 'unsupported', cause: 'unreadable', reason: "Its link's page can't be read." };
	expect(resolveStudioLink(link, at)).toEqual({ blocked: "Its link's page can't be read." });
});
