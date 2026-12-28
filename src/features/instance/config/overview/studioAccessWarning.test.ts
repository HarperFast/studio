import { describe, expect, it } from 'vitest';
import { listConfigChanges } from './configDraft';
import { corsAccessListAllows, describeStudioAccessWarnings } from './studioAccessWarning';

const ORIGIN = 'https://fabric.harper.fast';
const VERSION = '5.4.6';

describe('corsAccessListAllows', () => {
	it('matches the way Harper does', () => {
		expect(corsAccessListAllows(['*'], ORIGIN, VERSION)).toBe(true);
		expect(corsAccessListAllows([ORIGIN], ORIGIN, VERSION)).toBe(true);
		expect(corsAccessListAllows(ORIGIN, ORIGIN, VERSION)).toBe(true);
		expect(corsAccessListAllows(['https://*.harper.fast'], ORIGIN, VERSION)).toBe(true);
		expect(corsAccessListAllows(['https://*.harper.fast'], 'https://a.b.harper.fast', VERSION)).toBe(false);
		expect(corsAccessListAllows(['http://*.harper.fast'], ORIGIN, VERSION)).toBe(false);
		expect(corsAccessListAllows(['https://*.fast'], 'https://harper.fast', VERSION)).toBe(false);
		expect(corsAccessListAllows([], ORIGIN, VERSION)).toBe(false);
		expect(corsAccessListAllows([null], ORIGIN, VERSION)).toBe(false);
		expect(corsAccessListAllows(null, ORIGIN, VERSION)).toBe(false);
	});

	it('counts a wildcard origin only on a Harper that matches one', () => {
		expect(corsAccessListAllows(['https://*.harper.fast'], ORIGIN, '5.4.0-alpha.1')).toBe(true);
		for (const version of ['5.3.7', undefined]) {
			expect(corsAccessListAllows(['https://*.harper.fast'], ORIGIN, version)).toBe(false);
			expect(corsAccessListAllows(['*'], ORIGIN, version)).toBe(true);
			expect(corsAccessListAllows([ORIGIN], ORIGIN, version)).toBe(true);
		}
	});
});

describe('describeStudioAccessWarnings', () => {
	const base = { operationsApi: { network: { cors: true, corsAccessList: [ORIGIN, 'https://other.example'] } } };
	const warn = (draft: typeof base, version: string | undefined = VERSION) =>
		describeStudioAccessWarnings(draft, listConfigChanges(base, draft), ORIGIN, version);

	it('warns when the list drops the origin Studio runs on', () => {
		expect(warn({ operationsApi: { network: { cors: true, corsAccessList: ['https://other.example'] } } }))
			.toEqual([expect.stringContaining(`no longer includes ${ORIGIN}`)]);
	});

	it('warns when CORS is turned off for the operations API', () => {
		expect(
			warn({ operationsApi: { network: { cors: false, corsAccessList: base.operationsApi.network.corsAccessList } } }),
		)
			.toEqual([expect.stringContaining('turns off CORS')]);
	});

	it('follows a list the operations API takes from http', () => {
		const inherits = { http: { corsAccessList: [ORIGIN] }, operationsApi: { network: { cors: true } } };
		const dropped = { http: { corsAccessList: ['https://other.example'] }, operationsApi: { network: { cors: true } } };
		expect(describeStudioAccessWarnings(dropped, listConfigChanges(inherits, dropped), ORIGIN, VERSION))
			.toEqual([expect.stringContaining('no longer includes')]);
		// Studio hides the section when nothing in it is shown, but Harper's default config always has it.
		const hidden = { http: { corsAccessList: ['https://other.example'] } };
		const fromDefault = { http: { corsAccessList: [ORIGIN] } };
		expect(describeStudioAccessWarnings(hidden, listConfigChanges(fromDefault, hidden), ORIGIN, VERSION))
			.toEqual([expect.stringContaining('no longer includes')]);
	});

	it('warns that an emptied list answers every origin, as the operations server treats it', () => {
		for (const cleared of [[], [null]]) {
			expect(warn({ operationsApi: { network: { cors: true, corsAccessList: cleared as never } } }))
				.toEqual([expect.stringContaining('every origin')]);
		}
	});

	it('stays quiet when Studio still gets in, or the list was not touched', () => {
		expect(warn({ operationsApi: { network: { cors: true, corsAccessList: ['*'] } } })).toEqual([]);
		expect(describeStudioAccessWarnings(
			{ ...base, http: { corsAccessList: [] } } as never,
			[{ path: ['http', 'corsAccessList'], before: [ORIGIN], after: [] }],
			ORIGIN,
			VERSION,
		)).toEqual([]);
	});

	it('warns about a wildcard that covers Studio only where Harper matches it', () => {
		const wildcard = { operationsApi: { network: { cors: true, corsAccessList: ['https://*.harper.fast'] } } };
		expect(warn(wildcard)).toEqual([]);
		expect(warn(wildcard, '5.3.7')).toEqual([expect.stringContaining(`no longer includes ${ORIGIN}`)]);
	});
});
