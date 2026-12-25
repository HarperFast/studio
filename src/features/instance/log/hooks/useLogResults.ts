import { useEffect, useState } from 'react';
import { logKey } from './mergeReadLogs';
import { useLogViewport } from './useLogViewport';

/** What `LogResults` renders: the reading position, and which entries are expanded until they leave the log. */
export function useLogResults(options: Omit<Parameters<typeof useLogViewport>[0], 'expandedKeys'>) {
	const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
	const view = useLogViewport({ ...options, expandedKeys });
	const { logs } = view;
	const { loading } = options;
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
