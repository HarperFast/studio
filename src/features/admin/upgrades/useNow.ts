import { useEffect, useState } from 'react';

/** So a status read against the clock changes on a page left open. */
export function useNow(intervalMs = 60_000) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}
