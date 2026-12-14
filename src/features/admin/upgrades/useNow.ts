import { useEffect, useState } from 'react';

/** The time, again every `intervalMs`, so a status read against it changes on an open page. */
export function useNow(intervalMs = 60_000) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}
