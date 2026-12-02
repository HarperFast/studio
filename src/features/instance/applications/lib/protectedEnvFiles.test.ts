import type { DirectoryEntry } from '@/features/instance/applications/context/directoryEntry';
import type { FileEntry } from '@/features/instance/applications/context/fileEntry';
import { getComponentFile } from '@/integrations/api/instance/applications/getComponentFile';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { protectedMoveRefusal, readEnvFilesBeforeMoving, readFileToMove } from './protectedEnvFiles';

vi.mock('@/integrations/api/instance/applications/getComponentFile', () => ({ getComponentFile: vi.fn() }));

function file(path: string, flags: Partial<FileEntry> = {}): FileEntry {
	return { name: path.split('/').pop()!, path, project: path.split('/')[0], ...flags };
}

function folder(path: string, entries: Array<DirectoryEntry | FileEntry>): DirectoryEntry {
	return { ...file(path), entries };
}

describe('protectedMoveRefusal', () => {
	it('refuses a protected .env file and says why', () => {
		expect(protectedMoveRefusal(file('my-app/.env', { protected: true }))).toBe(
			".env is a protected .env file. Harper keeps its values on the instance and never sends them, so Studio can't "
				+ 'copy them, and renaming or moving the file would lose them.',
		);
	});

	it('refuses a folder that holds one at any depth, and names it', () => {
		const config = folder('my-app/config', [
			file('my-app/config/app.yaml'),
			folder('my-app/config/prod', [file('my-app/config/prod/.env.production', { protected: true })]),
		]);

		expect(protectedMoveRefusal(config)).toBe(
			'config holds a protected .env file, config/prod/.env.production. Harper keeps its values on the instance and '
				+ "never sends them, so Studio can't copy them, and renaming or moving the folder would lose them.",
		);
	});

	it.each([
		['an .env file Harper did not flag, as before 5.2', file('my-app/.env')],
		['a template it never flags', file('my-app/.env.example')],
		['a folder of unflagged files', folder('my-app/config', [file('my-app/config/.env'), file('my-app/config/a.js')])],
		['an empty folder', folder('my-app/empty', [])],
	])('allows %s', (_, entry) => {
		expect(protectedMoveRefusal(entry)).toBeUndefined();
	});
});

describe('readFileToMove', () => {
	const request = {
		entityId: 'ins-1',
		entityType: 'instance',
		project: 'my-app',
		file: '.env',
		encoding: 'base64',
	} as unknown as Parameters<typeof readFileToMove>[0];

	beforeEach(() => {
		vi.mocked(getComponentFile).mockReset();
	});

	it('throws when Harper answers with the masked rendering of a protected file', async () => {
		vi.mocked(getComponentFile).mockResolvedValue({
			project: 'my-app',
			file: '.env',
			birthtime: '',
			size: 20,
			protected: true,
			keys: ['API_KEY'],
			message: 'API_KEY=********\n',
		});

		await expect(readFileToMove(request)).rejects.toThrow(
			'my-app/.env is a protected .env file. Harper keeps its values on the instance and never sends them, so Studio '
				+ "can't copy them. It wasn't moved.",
		);
		expect(getComponentFile).toHaveBeenCalledWith(request);
	});

	it('reads only the files Harper could protect before a batch moves, and stops at a protected one', async () => {
		vi.mocked(getComponentFile).mockImplementation(async ({ file }) => ({
			project: 'my-app',
			file: file!,
			birthtime: '',
			size: 20,
			message: 'masked',
			protected: file === 'config/.env.production',
		}));

		await expect(readEnvFilesBeforeMoving(request, [
			{ from: 'my-app/index.js' },
			{ from: 'my-app/.env.example' },
			{ from: 'my-app/.env' },
			{ from: 'my-app/config/.env.production' },
		], () => false)).rejects.toThrow('my-app/config/.env.production is a protected .env file.');
		expect(vi.mocked(getComponentFile).mock.calls.map(([{ project, file }]) => `${project}/${file}`)).toEqual([
			'my-app/.env',
			'my-app/config/.env.production',
		]);
	});

	it('hands back the contents of any other file', async () => {
		const contents = { project: 'my-app', file: '.env', birthtime: '', size: 12, message: 'QVBJX0tFWT1yZWFs' };
		vi.mocked(getComponentFile).mockResolvedValue(contents);

		await expect(readFileToMove(request)).resolves.toBe(contents);
	});
});
