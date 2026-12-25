import { badgeVariants } from '@/components/ui/badgeVariants';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Rgb = number[];
type Variables = Record<string, string>;

/** WCAG AA for text under 24px, or under 18.66px bold. */
const AA = 4.5;
const SURFACES = ['bg-card', 'bg-background', 'bg-popover'];
const NEUTRAL_TEXT = /^(muted-foreground|foreground|white|black)/;
const srcDir = path.dirname(fileURLToPath(import.meta.url));
const themes = readThemes();
const sources = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
	.filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
	.map((file) => ({ file, text: readFileSync(path.join(srcDir, file), 'utf8') }));

// Text whose tint is on a parent element is not measured: a class string doesn't say what is around it.
describe('text contrast', () => {
	it.each([
		['#4b5eec', '#4b5eec'],
		['hsl(151.07, 49.12%, 55.29%)', '#55c58f'],
		['oklch(57.7% 0.245 27.325)', '#e7000b'],
		['oklch(80.8% 0.114 19.571)', '#ffa2a2'],
	])('reads %s as a browser does', (value, hex) => {
		const channels = parseColor(value, {}).map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0'));
		expect(`#${channels.join('')}`).toBe(hex);
	});

	it('colored text clears AA on the tint or fill in the same class string', () => {
		const chips = sources.flatMap(({ file, text }) =>
			text.split(/['"`\n]/)
				.filter((classes) => Object.values(themes).some((variables) => isChip(classes, variables)))
				.map((classes) => ({ file, classes }))
		);
		expect(chips.map(({ file }) => path.basename(file))).toEqual(
			expect.arrayContaining(['ClusterHome.tsx', 'MethodBadge.tsx', 'StatusBadge.tsx']),
		);
		expect(chips.flatMap(({ file, classes }) => failures(classes, file))).toEqual([]);
	});

	it('method badges clear AA on the selected endpoint', () => {
		const [, selectedRow] = sourceOf('EndpointList.tsx').match(/op\.id === selectedId \? '([^']+)'/) ?? [];
		expect(selectedRow).toContain('bg-');
		const badges = sourceOf('MethodBadge.tsx').split("'").filter((classes) => isChip(classes, themes.light));
		expect(badges).toHaveLength(5);
		expect(badges.flatMap((classes) => failures(classes, 'MethodBadge', [`bg-background ${selectedRow}`]))).toEqual([]);
	});

	it.each(['default', 'secondary', 'warning', 'success', 'destructive', 'outline'] as const)(
		'the %s badge clears AA',
		(variant) => {
			expect(failures(badgeVariants({ variant }))).toEqual([]);
		},
	);

	it('--destructive clears AA as text, at every opacity it is used at', () => {
		const used = new Set(
			sources.flatMap(({ text }) => text.match(/(?<!disabled:)\btext-destructive\b(?!-)(?:\/\d+)?/g) ?? []),
		);
		expect(used).toContain('text-destructive');
		expect([...used].flatMap((classes) => failures(classes))).toEqual([]);
	});
});

function failures(classes: string, label = classes, surfaces = SURFACES) {
	return Object.entries(themes).flatMap(([theme, variables]) =>
		surfaces.map((surface) => ({ surface, ratio: contrast(classes, variables, surface) }))
			.filter(({ ratio }) => ratio < AA)
			.map(({ surface, ratio }) => `${label}: ${ratio.toFixed(2)} on ${surface} in ${theme} mode (${classes})`)
	);
}

/** `surface` lists the backgrounds behind the element, outermost first. */
function contrast(classes: string, variables: Variables, surface: string) {
	const page = surface.split(/\s+/).reduce((behind, name) => over(colorOf(name, 'bg-', variables), behind), [1, 1, 1]);
	const fill = over(pick(classes, 'bg-', variables), page);
	const [lighter, darker] = [luminance(over(pick(classes, 'text-', variables), fill)), luminance(fill)]
		.sort((a, b) => b - a);
	return (lighter + 0.05) / (darker + 0.05);
}

/** Colored text on its own background, or any text on a `destructive` one. */
function isChip(classes: string, variables: Variables) {
	const [text, background] = [pick(classes, 'text-', variables), pick(classes, 'bg-', variables)];
	return !!text && !!background && (!NEUTRAL_TEXT.test(text.name) || background.name === 'destructive');
}

function sourceOf(name: string) {
	return sources.find(({ file }) => path.basename(file) === name)?.text ?? '';
}

/** The color a class string sets in a theme. Only `dark:` is a theme; hover and the like are other states. */
function pick(classes: string, prefix: string, variables: Variables) {
	const names = classes.split(/\s+/);
	const colors = (start: string) => names.map((name) => colorOf(name, start, variables)).filter((color) => !!color);
	return (variables === themes.dark ? colors(`dark:${prefix}`).at(-1) : undefined) ?? colors(prefix).at(-1);
}

function colorOf(name: string, prefix: string, variables: Variables) {
	const [, color, percent] = name.startsWith(prefix)
		? name.slice(prefix.length).match(/^([\w-]+)(?:\/(\d+))?$/) ?? []
		: [];
	const value = color && variables[`--color-${color}`];
	return value
		? { name: color, rgb: parseColor(value, variables), alpha: percent ? Number(percent) / 100 : 1 }
		: undefined;
}

function over(color: { rgb: Rgb; alpha: number } | undefined, behind: Rgb) {
	return color ? color.rgb.map((channel, i) => channel * color.alpha + behind[i] * (1 - color.alpha)) : behind;
}

function luminance(rgb: Rgb) {
	const [r, g, b] = rgb.map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function readThemes(): Record<'light' | 'dark', Variables> {
	const tailwind = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8');
	const index = readFileSync(path.join(srcDir, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
	const declarations = (css: string): Variables =>
		Object.fromEntries(
			[...css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)].map(([, name, value]) => [name, value.trim()]),
		);
	const block = (selector: string) => {
		const start = index.indexOf(`\n${selector} {`);
		if (start < 0) {
			throw new Error(`index.css has no ${selector} block`);
		}
		return declarations(index.slice(start, index.indexOf('\n}', start)));
	};
	const light = { ...declarations(tailwind), ...block('@theme inline'), ...block(':root') };
	return { light, dark: { ...light, ...block('.dark') } };
}

function parseColor(value: string, variables: Variables): Rgb {
	const reference = value.match(/^var\((--[\w-]+)\)$/)?.[1];
	if (reference) {
		return parseColor(variables[reference], variables);
	}
	const numbers = (value.match(/-?[\d.]+/g) ?? []).map(Number);
	if (/^#[0-9a-f]{6}$/i.test(value)) {
		return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
	}
	if (value.startsWith('hsl(')) {
		const [hue, saturation, lightness] = [numbers[0], numbers[1] / 100, numbers[2] / 100];
		return [0, 8, 4].map((offset) => {
			const k = (offset + hue / 30) % 12;
			return lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
		});
	}
	if (value.startsWith('oklch(')) {
		return fromOklch(numbers[0] / 100, numbers[1], numbers[2] * Math.PI / 180);
	}
	throw new Error(`Teach this test to read ${value}`);
}

/** https://www.w3.org/TR/css-color-4/#color-conversion-code */
function fromOklch(lightness: number, chroma: number, hue: number): Rgb {
	const [a, b] = [chroma * Math.cos(hue), chroma * Math.sin(hue)];
	const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	].map((linear) => {
		const channel = Math.min(1, Math.max(0, linear));
		return channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
	});
}
