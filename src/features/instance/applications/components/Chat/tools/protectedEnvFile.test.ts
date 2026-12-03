import { authStore } from '@/features/auth/store/authStore';
import { getComponentFile, GetComponentFileResponse } from '@/integrations/api/instance/applications/getComponentFile';
import { setComponentFile } from '@/integrations/api/instance/applications/setComponentFile';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteParams } from '../types/executeParams';
import { execute as readFile } from './getComponentFile/execute';
import { execute as writeFile } from './setComponentFile/execute';

vi.mock('@/integrations/api/instance/applications/getComponentFile', () => ({ getComponentFile: vi.fn() }));
vi.mock('@/integrations/api/instance/applications/setComponentFile', () => ({ setComponentFile: vi.fn() }));
vi.mock('@/lib/events/listener', () => ({ emitToListeners: vi.fn() }));

const instanceClientParams = { entityType: 'instance', entityId: 'ins-1' } as ExecuteParams['instanceClientParams'];

function write(path: string, payload = 'FOO=bar\n') {
	return writeFile({ input: { path, payload, encoding: 'utf8' }, instanceClientParams, baseURL: null, params: {} });
}

function read(path: string) {
	return readFile({ input: { path }, instanceClientParams, baseURL: null, params: {} });
}

// What Harper 5.2+ answers for a protected file (harper `v5.4.2:components/operations.ts:1707`).
const masked: GetComponentFileResponse = {
	project: 'app',
	file: '.env',
	protected: true,
	keys: ['API_KEY', 'DB_URL'],
	message: 'API_KEY=********\nDB_URL=********\n',
	size: 52,
	birthtime: '2026-11-01T00:00:00.000Z',
	mtime: '2026-11-02T00:00:00.000Z',
};

const raw: GetComponentFileResponse = {
	project: 'app',
	file: '.env',
	message: 'API_KEY=secret\nDB_URL=postgres://db\n',
	size: 36,
	birthtime: '2026-11-01T00:00:00.000Z',
};

function harperError(status: number, error: string) {
	const config = { method: 'post', data: { operation: 'get_component_file' } } as never;
	return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
		status,
		statusText: '',
		data: { error },
		headers: {},
		config,
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(setComponentFile).mockResolvedValue({ message: 'Successfully set component: .env' });
});

describe("the assistant's setComponentFile tool on a .env file", () => {
	it.each([
		['app/.env', '.env'],
		['app/.env.local', '.env.local'],
		['app/config/.ENV.production', 'config/.ENV.production'],
		['app/.env/.', '.env'],
		['app/./.env', '.env'],
		['app/config//.env/', 'config/.env'],
	])('refuses to write %s when the instance protects it, and writes nothing', async (path, file) => {
		vi.mocked(getComponentFile).mockResolvedValue(masked);

		const output = await write(path, 'API_KEY=********\nDB_URL=********\nFOO=bar\n');

		expect(output.success).toBe(false);
		expect(output.message).toMatch(/^Refused: .* is a protected \.env file/);
		expect(output.message).toContain('.env editor');
		expect(setComponentFile).not.toHaveBeenCalled();
		expect(getComponentFile).toHaveBeenCalledWith(
			expect.objectContaining({ entityId: 'ins-1', project: 'app', file }),
		);
	});

	it('writes it as before on a Harper that returns the raw text (before 5.2)', async () => {
		vi.mocked(getComponentFile).mockResolvedValue(raw);

		const output = await write('app/.env', 'API_KEY=secret\nDB_URL=postgres://db\nFOO=bar\n');

		expect(output.success).toBe(true);
		expect(setComponentFile).toHaveBeenCalledWith(
			expect.objectContaining({
				project: 'app',
				file: '.env',
				payload: 'API_KEY=secret\nDB_URL=postgres://db\nFOO=bar\n',
			}),
		);
	});

	it('creates one that is not there yet, which has no values to lose', async () => {
		vi.mocked(getComponentFile).mockRejectedValue(harperError(500, "Component file not found 'app/.env'"));

		const output = await write('app/.env');

		expect(output.success).toBe(true);
		expect(setComponentFile).toHaveBeenCalledWith(expect.objectContaining({ project: 'app', file: '.env' }));
	});

	it.each([
		['a refused read', () => harperError(403, 'This operation is not authorized')],
		['a failed read', () => new AxiosError('Network Error', AxiosError.ERR_NETWORK)],
	])('refuses when it cannot tell, after %s', async (_, failure) => {
		vi.mocked(getComponentFile).mockRejectedValue(failure());

		const output = await write('app/.env');

		expect(output.success).toBe(false);
		expect(output.message).toMatch(/^Refused: couldn't check whether app\/\.env is a protected \.env file/);
		expect(setComponentFile).not.toHaveBeenCalled();
	});

	it.each([
		['found nothing', () => Promise.reject(harperError(500, "Component file not found 'app/.env'"))],
		['returned the raw text', () => Promise.resolve(raw)],
	])('writes nothing when the instance was signed out of while the read %s', async (_, answer) => {
		let signOuts = 3;
		const generation = vi.spyOn(authStore, 'getSignOutGeneration').mockImplementation(() => signOuts);
		vi.mocked(getComponentFile).mockImplementation(() => {
			signOuts = 4;
			return answer();
		});

		const output = await write('app/.env');

		expect(output.success).toBe(false);
		expect(output.message).toBe(
			'Refused: Studio was signed out of the instance while it checked app/.env, so nothing was written.',
		);
		expect(setComponentFile).not.toHaveBeenCalled();
		expect(generation).toHaveBeenCalledWith('ins-1');
	});

	it.each(['app/resources.js', 'app/.env.example', 'app/config/.env.template', 'app/env'])(
		'writes %s without reading it first, since Harper never protects that name',
		async (path) => {
			const output = await write(path);

			expect(output.success).toBe(true);
			expect(getComponentFile).not.toHaveBeenCalled();
			expect(setComponentFile).toHaveBeenCalledOnce();
		},
	);
});

describe("the assistant's getComponentFile tool on a .env file", () => {
	it('says a protected file comes back as a masked rendering, ahead of the text', async () => {
		vi.mocked(getComponentFile).mockResolvedValue(masked);

		const output = await read('app/.env');

		expect(output.success).toBe(true);
		expect(output.data).toEqual(masked);
		expect(output.note).toMatch(/^app\/\.env is a protected \.env file/);
		expect(output.note).toContain(
			"masked rendering of its key names, with every value shown as ********, not the file's contents",
		);
		expect(output.note).toContain('Writing that text back would replace every value');
		expect(Object.keys(output)).toEqual(['success', 'note', 'data']);
	});

	it('adds nothing to a file Harper returns whole', async () => {
		vi.mocked(getComponentFile).mockResolvedValue(raw);

		const output = await read('app/.env');

		expect(output).toEqual({ success: true, data: raw });
	});

	it.each([['app/.env/.', '.env'], ['app/./.env', '.env'], ['app/config//.env/', 'config/.env']])(
		'reads %s by its plain name',
		async (path, file) => {
			vi.mocked(getComponentFile).mockResolvedValue(masked);

			const output = await read(path);

			expect(getComponentFile).toHaveBeenCalledWith(expect.objectContaining({ project: 'app', file }));
			expect(output.note).toMatch(/is a protected \.env file/);
		},
	);
});
