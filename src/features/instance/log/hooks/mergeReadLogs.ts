import { ReadLogItem } from '@/integrations/api/instance/status/getReadLog';

export const LIVE_LOG_BUFFER_FLOOR = 2000;
type Identity = { id: string; references: number };
const identities = new Map<string, Map<string, Identity>>();
const keys = new WeakMap<ReadLogItem, string>();
const occurrences = new WeakMap<ReadLogItem, number>();
const copies = new WeakMap<ReadLogItem, { index: number; entry: ReadLogItem }>();
let nextIdentity = 0;
const collected = new FinalizationRegistry<{
	metadata: string;
	message: string;
	identity: Identity;
}>(({ metadata, message, identity }) => {
	identity.references--;
	if (identity.references) { return; }
	const messages = identities.get(metadata);
	if (messages?.get(message) !== identity) { return; }
	messages.delete(message);
	if (!messages.size) { identities.delete(metadata); }
});

function contentKey(entry: ReadLogItem): string {
	const cached = keys.get(entry);
	if (cached !== undefined) { return cached; }
	const metadata = JSON.stringify([
		entry.timestamp,
		entry.node ?? '',
		entry.thread ?? '',
		entry.level,
		entry.tags ?? [],
	]);
	// Harper trims the newest line of a read, and no other line of it or of the stream.
	const message = entry.message?.trim();
	let messages = identities.get(metadata);
	if (!messages) { identities.set(metadata, messages = new Map()); }
	let identity = messages.get(message);
	if (!identity) {
		identity = { id: `event-${++nextIdentity}`, references: 0 };
		messages.set(message, identity);
	}
	identity.references++;
	collected.register(entry, { metadata, message, identity });
	keys.set(entry, identity.id);
	return identity.id;
}

export function logKey(entry: ReadLogItem): string {
	return `${contentKey(entry)}:${occurrences.get(entry) ?? 0}`;
}

function occurrence(entry: ReadLogItem, index: number): ReadLogItem {
	if ((occurrences.get(entry) ?? 0) === index) { return entry; }
	const cached = copies.get(entry);
	if (cached?.index === index) { return cached.entry; }
	const copy = { ...entry };
	copies.set(entry, { index, entry: copy });
	occurrences.set(copy, index);
	contentKey(copy);
	return copy;
}

/**
 * Newest first with stable ties; the tail wins overlaps, and repeats of a line are kept.
 *
 * A read's entry is the tail's when their text is the same. Two lines can share a key and differ in the space around
 * them, so only the read's newest, which Harper trims, may stand for one with other text.
 */
export function mergeReadLogs(snapshot: ReadLogItem[], live: ReadLogItem[], limit: number): ReadLogItem[] {
	const counts = new Map<string, number>();
	const numbered = (entry: ReadLogItem) => {
		const key = contentKey(entry);
		const index = counts.get(key) ?? 0;
		counts.set(key, index + 1);
		return occurrence(entry, index);
	};
	const unpaired = new Map<string, ReadLogItem[]>();
	for (const entry of live) {
		const key = contentKey(entry);
		const candidates = unpaired.get(key);
		if (candidates) { candidates.push(entry); }
		else { unpaired.set(key, [entry]); }
	}
	const merged = live.map(numbered);
	const onlyRead: ReadLogItem[] = [];
	// Oldest first, as the tail arrives, so that a line keeps its number when it moves from one to the other.
	for (let row = snapshot.length - 1; row >= 0; row--) {
		const entry = snapshot[row];
		const candidates = unpaired.get(contentKey(entry)) ?? [];
		let pair = candidates.findIndex(({ message }) => message === entry.message);
		if (pair < 0 && row === 0) { pair = candidates.length - 1; }
		if (pair < 0) { onlyRead.push(numbered(entry)); }
		else { candidates.splice(pair, 1); }
	}
	for (const entry of onlyRead.reverse()) { merged.push(entry); }
	merged.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
	return limit > 0 && merged.length > limit ? merged.slice(0, limit) : merged;
}
