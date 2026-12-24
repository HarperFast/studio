import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const config = JSON.parse(readFileSync('.oxlintrc.toasts.json', 'utf8')) as { overrides: { files: string[] }[] };
const allowed = config.overrides.flatMap(({ files }) => files).filter((file) => !file.startsWith('**/'));

it('lists only files that still use a toast, so a converted file cannot go back to one', () => {
	const converted = allowed.filter((file) => !existsSync(file) || !/from 'sonner'/.test(readFileSync(file, 'utf8')));
	expect(converted).toEqual([]);
});
