/**
 * The path without `.` or empty segments: the file the instance resolves it to, since Harper joins the project and file
 * with `path.join` (harper `v5.4.1:components/operations.ts:1742`). Harper refuses any file containing `..`
 * (`components/operationsValidation.ts:114`), so that never needs resolving.
 */
export function plainPath(path: string): string {
	return path.split('/').filter((segment) => segment !== '' && segment !== '.').join('/');
}
