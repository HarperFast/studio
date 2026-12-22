import { fabricProxyMaxRequestBodySize, harperMaxRequestBodySize } from '@/config/constants';
import { sendsThroughProxy } from '@/lib/urls/isDirectOperationsUrl';

/** Room for the rest of a `set_component_file` body around its payload: the keys, the project and the file's path. */
const requestEnvelopeAllowance = 16 * 1024;

/** The largest file whose base64 payload, every 3 bytes or part of 3 sent as 4 characters, fits in `bodyLimit`. */
export function maxFileSizeForBody(bodyLimit: number): number {
	return Math.max(0, Math.floor((bodyLimit - requestEnvelopeAllowance) / 4) * 3);
}

/** The largest file an upload can send through `instanceClient`, and whether that goes through Fabric's proxy. */
export function uploadLimitFor(instanceClient: { defaults: { baseURL?: string } }): {
	maxFileSize: number;
	proxied: boolean;
} {
	const proxied = sendsThroughProxy(instanceClient);
	return {
		maxFileSize: maxFileSizeForBody(proxied ? fabricProxyMaxRequestBodySize : harperMaxRequestBodySize),
		proxied,
	};
}
