import { fabricProxyMaxRequestBodySize, harperMaxRequestBodySize } from '@/config/constants';
import {
	browserMaxStringLength,
	maxFileSizeForBody,
	tooLargeMessage,
	uploadLimitFor,
} from '@/features/instance/applications/lib/uploadLimit';
import { describe, expect, it } from 'vitest';

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
const envelopeAllowance = 16 * 1024;

describe('maxFileSizeForBody', () => {
	it.each([harperMaxRequestBodySize, browserMaxStringLength, fabricProxyMaxRequestBodySize, envelopeAllowance + 7])(
		'returns the largest file whose base64 leaves the envelope allowance free in a %i body',
		(bodyLimit) => {
			const max = maxFileSizeForBody(bodyLimit);
			expect(base64Length(max)).toBeLessThanOrEqual(bodyLimit - envelopeAllowance);
			expect(base64Length(max + 1)).toBeGreaterThan(bodyLimit - envelopeAllowance);
		},
	);

	it('never goes below zero for a body smaller than the envelope', () => {
		expect(maxFileSizeForBody(100)).toBe(0);
	});
});

describe('uploadLimitFor', () => {
	it("holds a direct connection to the browser's longest string, below the instance default", () => {
		expect(browserMaxStringLength).toBeLessThan(harperMaxRequestBodySize);
		expect(uploadLimitFor({ defaults: { baseURL: 'https://ins-1.example.com:9925/' } })).toEqual({
			maxFileSize: maxFileSizeForBody(browserMaxStringLength),
			proxied: false,
		});
	});

	it("uses central manager's limit for a client that goes through Fabric's proxy", () => {
		expect(uploadLimitFor({ defaults: { baseURL: 'https://cm.example.com/Cluster/clu-1/operation' } })).toEqual({
			maxFileSize: maxFileSizeForBody(fabricProxyMaxRequestBodySize),
			proxied: true,
		});
	});

	it('takes the smaller limit when the base URL cannot be read', () => {
		expect(uploadLimitFor({ defaults: { baseURL: 'http://[' } }).proxied).toBe(true);
	});
});

describe('tooLargeMessage', () => {
	it('never shows a file one byte over the limit as the same size as the limit', () => {
		expect(tooLargeMessage('a.bin', 774_145, { maxFileSize: 774_144, proxied: true })).toBe(
			"a.bin is 775 KB. Files over 774 KB can't be uploaded while the instance is reached through Fabric's proxy.",
		);
		expect(tooLargeMessage('a.bin', 402_640_879, { maxFileSize: 402_640_878, proxied: false })).toBe(
			"a.bin is 403 MB. Files over 402 MB can't be uploaded through Studio.",
		);
	});
});
