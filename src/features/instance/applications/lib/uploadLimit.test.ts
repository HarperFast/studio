import { fabricProxyMaxRequestBodySize, harperMaxRequestBodySize } from '@/config/constants';
import { maxFileSizeForBody, uploadLimitFor } from '@/features/instance/applications/lib/uploadLimit';
import { describe, expect, it } from 'vitest';

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
const envelopeAllowance = 16 * 1024;

describe('maxFileSizeForBody', () => {
	it.each([harperMaxRequestBodySize, fabricProxyMaxRequestBodySize, envelopeAllowance + 7])(
		'returns the largest file whose base64 leaves the envelope allowance free in a %i body',
		(bodyLimit) => {
			const max = maxFileSizeForBody(bodyLimit);
			expect(base64Length(max)).toBeLessThanOrEqual(bodyLimit - envelopeAllowance);
			expect(base64Length(max + 1)).toBeGreaterThan(bodyLimit - envelopeAllowance);
		},
	);

	it('allows about three quarters of the default instance limit, not all of it', () => {
		expect(maxFileSizeForBody(harperMaxRequestBodySize)).toBe(805_294_080);
	});

	it('never goes below zero for a body smaller than the envelope', () => {
		expect(maxFileSizeForBody(100)).toBe(0);
	});
});

describe('uploadLimitFor', () => {
	it('uses the instance default for a client that reaches the instance directly', () => {
		expect(uploadLimitFor({ defaults: { baseURL: 'https://ins-1.example.com:9925/' } })).toEqual({
			maxFileSize: maxFileSizeForBody(harperMaxRequestBodySize),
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
