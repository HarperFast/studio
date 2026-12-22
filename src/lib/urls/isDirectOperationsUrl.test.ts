import {
	isDirectOperationsUrl,
	isProxiedOperationsPath,
	proxiedOperationsPath,
	sendsThroughProxy,
} from '@/lib/urls/isDirectOperationsUrl';
import { describe, expect, it } from 'vitest';

describe('isDirectOperationsUrl', () => {
	it('accepts a direct instance/cluster operations URL', () => {
		expect(isDirectOperationsUrl('https://host.example:9925/')).toBe(true);
		expect(isDirectOperationsUrl('http://localhost:9925')).toBe(true);
		// A host merely named like the proxy segment is still direct (the check is on the path).
		expect(isDirectOperationsUrl('https://hdbinstance.example.com:9925/')).toBe(true);
	});

	it('rejects Fabric Connect proxy paths (case-insensitive, bare, concatenated, or with a query)', () => {
		expect(isDirectOperationsUrl('https://cm.example/HDBInstance/ins-1/operation')).toBe(false);
		expect(isDirectOperationsUrl('https://cm.example/Cluster/clu-1/operation')).toBe(false);
		expect(isDirectOperationsUrl('https://cm.example/hdbinstance/ins-1/operation')).toBe(false);
		expect(isDirectOperationsUrl('https://cm.example/HDBInstance')).toBe(false);
		expect(isDirectOperationsUrl('https://cm.example/HDBInstance123/operation')).toBe(false);
		expect(isDirectOperationsUrl('https://cm.example/Cluster?x=1')).toBe(false);
	});

	it('fails closed on empty, relative, or unparseable URLs', () => {
		expect(isDirectOperationsUrl(null)).toBe(false);
		expect(isDirectOperationsUrl(undefined)).toBe(false);
		expect(isDirectOperationsUrl('')).toBe(false);
		expect(isDirectOperationsUrl('/api')).toBe(false);
	});
});

describe('proxiedOperationsPath', () => {
	it('builds a path isProxiedOperationsPath recognizes, for a cluster and an instance', () => {
		for (const id of ['clu-123', 'ins-123']) {
			const url = new URL(`https://manager.example.com/api${proxiedOperationsPath(id)}`);
			expect(isProxiedOperationsPath(url.pathname)).toBe(true);
			expect(isDirectOperationsUrl(url.href)).toBe(false);
		}
	});

	it('has no path for an id the proxy does not serve', () => {
		expect(proxiedOperationsPath('local')).toBeUndefined();
	});
});

describe('sendsThroughProxy', () => {
	it("reads the route from the client's base URL", () => {
		expect(sendsThroughProxy({ defaults: { baseURL: 'https://ins-1.example.com:9925/' } })).toBe(false);
		expect(sendsThroughProxy({ defaults: { baseURL: 'https://cm.example.com/HDBInstance/ins-1/operation' } }))
			.toBe(true);
	});

	it('counts a base URL it cannot read as proxied', () => {
		expect(sendsThroughProxy({ defaults: { baseURL: 'http://[' } })).toBe(true);
	});
});
