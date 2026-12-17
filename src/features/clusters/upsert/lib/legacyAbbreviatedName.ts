import { collapseKebabsToMaxLength } from '@/lib/string/collapseKebabsToMaxLength';
import { toKebabCase } from '@/lib/string/to-kebab-case';

const MAX_LENGTH = 20;

/**
 * Sent with every hosted create: a central manager that predates assigned host names refuses one without it and
 * names the cluster from it; a later one accepts it and assigns the host name itself.
 */
export function legacyAbbreviatedName(clusterName: string): string {
	return collapseKebabsToMaxLength(toKebabCase(clusterName), MAX_LENGTH) || `cluster-${randomHex(4)}`;
}

// Not `crypto.randomUUID`, which exists only in a secure context.
function randomHex(bytes: number): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0'))
		.join('');
}
