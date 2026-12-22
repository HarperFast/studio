interface TableCount {
	/** Undefined while no count has loaded. */
	totalRecords: number | undefined;
	isEstimated: boolean;
}

/** Its count is the last one the proof held under. */
export interface LastPageProof extends TableCount {
	pageIndex: number;
}

/**
 * The rule and its reasons are in the databases DESIGN.md. An arriving count must match what the probe
 * saw, a full page and nothing after it, so one that differs at all costs a fresh probe. An exact count
 * that replaces an estimate is judged the same way, even at the estimate's number. An estimate that moves
 * never holds: Harper's range for it doesn't bound the live count (`getRecordCount` in harper's
 * resources/Table.ts).
 */
export function lastPageProofHolds(proof: LastPageProof, count: TableCount, pageSize: number): boolean {
	if (count.totalRecords === proof.totalRecords && count.isEstimated === proof.isEstimated) {
		return true;
	}
	if (count.totalRecords === undefined || count.isEstimated) {
		return false;
	}
	const recordsThroughPage = (proof.pageIndex + 1) * pageSize;
	if (proof.totalRecords === undefined || proof.isEstimated) {
		return count.totalRecords === recordsThroughPage;
	}
	return count.totalRecords < proof.totalRecords && count.totalRecords <= recordsThroughPage;
}
