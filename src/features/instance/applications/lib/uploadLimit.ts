import { fabricProxyMaxRequestBodySize, harperMaxRequestBodySize } from '@/config/constants';
import { determineUnits, scaleValueToUnits } from '@/lib/units';
import { sendsThroughProxy } from '@/lib/urls/isDirectOperationsUrl';

/** Room for the rest of a `set_component_file` body around its payload: the keys, the project and the file's path. */
const requestEnvelopeAllowance = 16 * 1024;
/**
 * V8's longest string (`String::kMaxLength`). In Chromium the file's base64 data URL and the JSON body that carries it
 * are each one string, so no body longer than this can be built, whatever the instance accepts.
 */
export const browserMaxStringLength = 536_870_888;

export interface UploadLimit {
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
		: Math.min(harperMaxRequestBodySize, browserMaxStringLength);
	return { maxFileSize: maxFileSizeForBody(bodyLimit), proxied };
}

/** The file's size rounds up and the limit down, so a file just over the limit never reads as the same size. */
export function tooLargeMessage(filePath: string, size: number, { maxFileSize, proxied }: UploadLimit): string {
	return `${filePath} is ${formatSize(size, Math.ceil)}. Files over ${formatSize(maxFileSize, Math.floor)} can't be `
		+ `uploaded ${proxied ? "while the instance is reached through Fabric's proxy" : 'through Studio'}.`;
}

function formatSize(bytes: number, round: (value: number) => number): string {
	const units = determineUnits('bytes', bytes);
	return `${new Intl.NumberFormat().format(round(scaleValueToUnits(bytes, 'bytes', units)))} ${units}`;
}
