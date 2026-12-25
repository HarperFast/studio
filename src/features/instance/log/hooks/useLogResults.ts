import { useEffect, useState } from 'react';
import { logKey } from './mergeReadLogs';
import { useLogViewport } from './useLogViewport';

export function useLogResults(options: Omit<Parameters<typeof useLogViewport>[0], 'expandedKeys'>) {
	const { loading, queryKey } = options;
	const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
	// Cleared before the new query's first render reaches the viewport: the streamed lines of the old one are still
	// in `incoming` then, and an expanded one would be retained as if it belonged to the new query.
	const [expandedFor, setExpandedFor] = useState(queryKey);
	if (expandedFor !== queryKey) {
		setExpandedFor(queryKey);
		setExpandedKeys(new Set());
	}
	const view = useLogViewport({ ...options, expandedKeys });
	const { logs } = view;
	useEffect(() => {
		if (loading) { return; }
		setExpandedKeys(current => {
			if (!current.size) { return current; }
			const present = new Set(logs.map(logKey));
			return [...current].every(key => present.has(key))
				? current
				: new Set([...current].filter(key => present.has(key)));
		});
	}, [logs, loading]);
	return { ...view, expandedKeys, setExpandedKeys, loading };
}
