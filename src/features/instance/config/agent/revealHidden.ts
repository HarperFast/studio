/**
 * Everything that could change how a text reads without showing: control characters, direction changes, zero-width and
 * other ignorable characters, blanks that aren't a plain space, private or unassigned code points, and four or more
 * combining marks in a row, which can be drawn over the lines around them. Tabs and line ends lay the text out, so they
 * stay.
 */
const HIDDEN =
	/(?!\r\n)(?![\t\n])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}|\p{M}{4,}/gu;

export type RevealedPart = { text: string } | { codes: string[] };

function codePoint(character: string): string {
	return `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function revealHidden(text: string): RevealedPart[] {
	const parts: RevealedPart[] = [];
	let from = 0;
	for (const { 0: found, index } of text.matchAll(HIDDEN)) {
		const codes = Array.from(found, codePoint);
		const previous = parts.at(-1);
		if (index > from) {
			parts.push({ text: text.slice(from, index) }, { codes });
		} else if (previous && 'codes' in previous) {
			// Not as arguments: a run of these can be longer than a call may have.
			for (const code of codes) {
				previous.codes.push(code);
			}
		} else {
			parts.push({ codes });
		}
		from = index + found.length;
	}
	if (from < text.length) {
		parts.push({ text: text.slice(from) });
	}
	return parts;
}

export function hasHidden(text: string): boolean {
	return text.search(HIDDEN) !== -1;
}
