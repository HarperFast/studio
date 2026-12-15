import { ReactNode } from 'react';

/** The search a page under test reads with `useSearch`; set it before rendering. */
export const routerSearch: { current: Record<string, unknown> } = { current: {} };

/** `@tanstack/react-router` for pages rendered without a router: links as plain anchors, with their params filled in. */
export function Link({ children, to, params, search, className }: {
	children: ReactNode;
	to: string;
	params?: Record<string, string>;
	search?: Record<string, string>;
	className?: string;
}) {
	const path = to.replace(/\$(\w+)/g, (_, name: string) => params?.[name] ?? '');
	const query = search ? `?${new URLSearchParams(search)}` : '';
	return <a href={`${path}${query}`} className={className}>{children}</a>;
}

export const useSearch = () => routerSearch.current;
