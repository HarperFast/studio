import { fabricProxyMaxRequestBodySize, harperMaxRequestBodySize } from '@/config/constants';
import { determineUnits, scaleValueToUnits } from '@/lib/units';
import { sendsThroughProxy } from '@/lib/urls/isDirectOperationsUrl';

/** Room for the rest of a `set_component_file` body around its payload: the keys, the project and the file's path. */
const requestEnvelopeAllowance = 16 * 1024;
/**
 * V8's longest string on a 32-bit build (`String::kMaxLength`; 64-bit allows twice this). Chromium holds the file's
 * base64 data URL and the JSON body carrying it as one string each, so this is the largest body every Chromium can
 * build, and it bounds the memory those copies take.
 */
export const v8MaxStringLength32Bit = (1 << 28) - 16;

interface UploadLimit {
	maxFileSize: number;
	proxied: boolean;
}

export function maxFileSizeForBody(bodyLimit: number): number {
	return Math.max(0, Math.floor((bodyLimit - requestEnvelopeAllowance) / 4) * 3);
}

export function uploadLimitFor(instanceClient: { defaults: { baseURL?: string } }): UploadLimit {
	const proxied = sendsThroughProxy(instanceClient);
	const bodyLimit = proxied
		? fabricProxyMaxRequestBodySize
		: Math.min(harperMaxRequestBodySize, v8MaxStringLength32Bit);
	return { maxFileSize: maxFileSizeForBody(bodyLimit), proxied };
}

/** The limit rounds down, so it is never overstated; a file that would then read as the same size shows its bytes. */
export function tooLargeMessage(filePath: string, size: number, { maxFileSize, proxied }: UploadLimit): string {
	const limit = formatSize(maxFileSize, Math.floor);
	const rounded = formatSize(size, Math.round);
	const shown = rounded === limit ? `${new Intl.NumberFormat().format(size)} bytes` : rounded;
	return `${filePath} is ${shown}. Files over ${limit} can't be uploaded `
		+ `${proxied ? "while the instance is reached through Fabric's proxy" : 'through Studio'}.`;
}

function formatSize(bytes: number, round: (value: number) => number): string {
	const units = determineUnits('bytes', bytes);
	return `${new Intl.NumberFormat().format(round(scaleValueToUnits(bytes, 'bytes', units)))} ${units}`;
}
