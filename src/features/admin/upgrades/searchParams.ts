/** What the Exceptions and Releases pages read from their URL, so another page can link to a filtered list. */
export const EXCEPTION_VIEWS = ['overdue', 'active', 'ended', 'all'] as const;
export type ExceptionView = (typeof EXCEPTION_VIEWS)[number];

export const RELEASE_VIEWS = ['all', 'recommended', 'paused'] as const;
export type ReleaseView = (typeof RELEASE_VIEWS)[number];

const oneOf = <T extends string>(choices: readonly T[], value: unknown): T | undefined =>
	choices.find((choice) => choice === value);

export function validateExceptionsSearch(search: Record<string, unknown>): {
	show?: ExceptionView;
	exception?: string;
} {
	return {
		show: oneOf(EXCEPTION_VIEWS, search.show),
		exception: typeof search.exception === 'string' && search.exception ? search.exception : undefined,
	};
}

export function validateReleasesSearch(search: Record<string, unknown>): { state?: ReleaseView } {
	return { state: oneOf(RELEASE_VIEWS, search.state) };
}
