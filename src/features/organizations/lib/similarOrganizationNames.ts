// Names that differ only in case, accents, spacing or punctuation read as the same organization in a list.
function comparableName(name: string): string {
	return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function findSimilarOrganizationNames(name: string, existingNames: Iterable<string | undefined>): string[] {
	const comparable = comparableName(name);
	if (!comparable) { return []; }
	const similar = new Set<string>();
	for (const existing of existingNames) {
		if (existing && comparableName(existing) === comparable) {
			similar.add(existing);
		}
	}
	return [...similar];
}
