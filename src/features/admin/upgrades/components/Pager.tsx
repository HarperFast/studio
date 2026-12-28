import { Button } from '@/components/ui/button';
import { useState } from 'react';

export const LIST_PAGE_SIZE = 25;
export const REPORT_PAGE_SIZE = 10;

/** Central manager answers these lists whole, so they page here. A new `view` (filter or search) starts at page one. */
export function usePaged<T>(rows: T[], pageSize: number, view = '') {
	const [state, setState] = useState({ view, page: 0 });
	const pages = Math.max(1, Math.ceil(rows.length / pageSize));
	const page = state.view === view ? Math.min(state.page, pages - 1) : 0;
	if (state.view !== view || state.page !== page) { setState({ view, page }); }
	return {
		page,
		pages,
		pageSize,
		total: rows.length,
		visible: rows.slice(page * pageSize, (page + 1) * pageSize),
		setPage: (next: number) => setState({ view, page: next }),
	};
}

export function Pager({ label, paged }: { label: string; paged: ReturnType<typeof usePaged<unknown>> }) {
	const { page, pages, pageSize, total, setPage } = paged;
	if (pages <= 1) { return null; }
	const first = page * pageSize + 1;
	const last = Math.min(total, first + pageSize - 1);
	return (
		<nav aria-label={`${label} pages`} className="flex flex-wrap items-center justify-end gap-2 text-sm">
			<span className="text-muted-foreground" aria-live="polite">{first}–{last} of {total}</span>
			<Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
			<Button variant="outline" size="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
				Next
			</Button>
		</nav>
	);
}
