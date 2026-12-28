/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
	Outlet: () => <div>Authentication form</div>,
	Link: ({ children }: PropsWithChildren) => <a>{children}</a>,
}));
import { ThemeProvider } from '@/hooks/useTheme';
import { AuthLayout } from './AuthLayout';

afterEach(() => {
	document.documentElement.classList.remove('dark');
});

const readArtwork = (container: HTMLElement) =>
	[...container.querySelectorAll('.sign-in-artwork img')].map(image => ({
		src: image.getAttribute('src'),
		width: Number(image.getAttribute('width')),
		height: Number(image.getAttribute('height')),
		fetchPriority: image.getAttribute('fetchpriority'),
	}));

function webpSize(src: string) {
	const file = readFileSync(path.resolve(import.meta.dirname, '../../../public', `.${src}`));
	const format = file.toString('latin1', 8, 16);
	if (format === 'WEBPVP8X') {
		return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 };
	}
	expect(format).toBe('WEBPVP8 ');
	return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
}

describe('shared cloud authentication layout', () => {
	it('shows only the chosen theme’s artwork, at the size of its files', async () => {
		const { container } = render(
			<ThemeProvider>
				<AuthLayout />
			</ThemeProvider>,
		);
		for (const theme of ['Light', 'Dark']) {
			fireEvent.click(screen.getByTitle(theme));
			const name = theme.toLowerCase();
			await waitFor(() =>
				expect(readArtwork(container)).toEqual([
					{
						src: `/auth/fabric-globe-${name}.webp`,
						...webpSize(`/auth/fabric-globe-${name}.webp`),
						fetchPriority: null,
					},
					{
						src: `/auth/fabric-platform-${name}.webp`,
						...webpSize(`/auth/fabric-platform-${name}.webp`),
						fetchPriority: 'high',
					},
				])
			);
		}
	});

	it('renders the active authentication form in the shared account card', () => {
		render(<AuthLayout />);
		expect(screen.getByRole('heading', { name: /One runtime\.\s*Endless possibilities\./ })).toBeTruthy();
		expect(screen.getByRole('region', { name: 'Account access' }).textContent).toContain('Authentication form');
	});
});
