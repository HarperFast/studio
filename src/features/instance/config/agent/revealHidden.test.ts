import { hasHidden, revealHidden } from '@/features/instance/config/agent/revealHidden';
import { describe, expect, it } from 'vitest';

describe('revealHidden', () => {
	it.each([
		['a direction override', 'report\u202Esj.exe', ['U+202E']],
		['a direction isolate', 'a\u2066b\u2069c', ['U+2066', 'U+2069']],
		['a zero-width space', 'rm\u200B-rf', ['U+200B']],
		['a byte order mark', '\uFEFFa', ['U+FEFF']],
		['a Hangul filler', 'a\u3164b', ['U+3164']],
		['a no-break space', 'a\u00A0b', ['U+00A0']],
		['an empty braille cell', 'a\u2800b', ['U+2800']],
		['an escape', 'a\u001B[2Kb', ['U+001B']],
		['a carriage return alone, which hides what is before it in a terminal', 'safe\rrm', ['U+000D']],
		['a line separator', 'a\u2028b', ['U+2028']],
		['a tag character', 'a\u{E0041}b', ['U+E0041']],
		['a private use character', 'a\uE000b', ['U+E000']],
		['a lone surrogate', 'a\uD800b', ['U+D800']],
	])('draws %s as its code', (_, text, codes) => {
		expect(hasHidden(text)).toBe(true);
		expect(revealHidden(text).flatMap((part) => 'codes' in part ? part.codes : [])).toEqual(codes);
	});

	it('draws a pile of combining marks, which can cover the lines around it', () => {
		expect(hasHidden(`a${'\u0301'.repeat(4)}`)).toBe(true);
		expect(hasHidden('Vie\u0323\u0302t')).toBe(false);
	});

	it.each(['plain text', 'line one\nline two\r\n\tindented', '日本語 العربية עברית', 'const a = "é";'])(
		'leaves %j alone',
		(text) => {
			expect(hasHidden(text)).toBe(false);
			expect(revealHidden(text)).toEqual([{ text }]);
		},
	);

	it('survives a pile longer than a call may have arguments', () => {
		const [pile] = revealHidden('\u200b' + '\u0301'.repeat(1_000_000));
		expect('codes' in pile && pile.codes.length).toBe(1_000_001);
	});

	it('keeps every visible character, in order', () => {
		expect(revealHidden('a\u200B\u200Cb\u202Ec')).toEqual([
			{ text: 'a' },
			{ codes: ['U+200B', 'U+200C'] },
			{ text: 'b' },
			{ codes: ['U+202E'] },
			{ text: 'c' },
		]);
	});
});
