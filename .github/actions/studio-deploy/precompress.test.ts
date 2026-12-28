import { execFile } from 'node:child_process';
import { access, appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compressDirectory, findCopyProblems, MIN_BYTES } from './precompress';

const script = join(import.meta.dirname, 'precompress.ts');
const run = promisify(execFile);
const source = 'export const harper = "studio";\n'.repeat(100);
let web = '';

beforeEach(async () => {
	web = await mkdtemp(join(tmpdir(), 'precompress-'));
	await mkdir(join(web, 'assets'));
	await writeFile(join(web, 'index.html'), `<!doctype html>${source}`);
	await writeFile(join(web, 'assets/app.js'), source);
});

afterEach(async () => {
	if (web) { await rm(web, { recursive: true, force: true }); }
	web = '';
});

const problemsIn = async (root: string) => (await findCopyProblems(root)).problems;

describe('compressDirectory', () => {
	it('writes a br and a gz of each file, in every folder, that decode to the original', async () => {
		const totals = await compressDirectory(web);

		for (const file of ['index.html', 'assets/app.js']) {
			const original = await readFile(join(web, file));
			expect(brotliDecompressSync(await readFile(join(web, `${file}.br`)))).toEqual(original);
			expect(gunzipSync(await readFile(join(web, `${file}.gz`)))).toEqual(original);
		}
		expect(totals.files).toBe(2);
		expect(await problemsIn(web)).toEqual([]);
	});

	it('skips files too small to gain from it, and ones that are already compressed', async () => {
		await writeFile(join(web, 'assets/icon.js'), 'x'.repeat(MIN_BYTES - 1));
		await writeFile(join(web, 'assets/logo.PNG'), source);
		await writeFile(join(web, 'assets/just-enough.css'), 'x'.repeat(MIN_BYTES));

		await compressDirectory(web);

		const copied = (await readdir(join(web, 'assets'))).filter((name) => name.endsWith('.br'));
		expect(copied.sort()).toEqual(['app.js.br', 'just-enough.css.br']);
		expect(await problemsIn(web)).toEqual([]);
	});

	it('compresses a kind of text file nobody listed', async () => {
		await writeFile(join(web, 'site.webmanifest'), source);

		await compressDirectory(web);

		await expect(access(join(web, 'site.webmanifest.br'))).resolves.toBeUndefined();
	});

	it('refuses a folder that already holds copies, which may belong to another build', async () => {
		await compressDirectory(web);

		await expect(compressDirectory(web)).rejects.toThrow(/already holds \.br or \.gz files[\s\S]*app\.js\.br/);
	});

	it("refuses a file of the build's own that the template would not serve, however it is spelled", async () => {
		await writeFile(join(web, 'sample.json.GZ'), source);

		await expect(compressDirectory(web)).rejects.toThrow(/sample\.json\.GZ/);
	});
});

describe('findCopyProblems', () => {
	beforeEach(async () => {
		await compressDirectory(web);
	});

	it.each(['br', 'gz'])('reports a missing .%s', async (extension) => {
		await rm(join(web, `assets/app.js.${extension}`));

		expect(await problemsIn(web)).toEqual([`assets/app.js.${extension}: missing`]);
	});

	it('reports copies of an older version of the file', async () => {
		await writeFile(join(web, 'assets/app.js'), source.replace('studio', 'fabric'));

		expect(await problemsIn(web)).toEqual([
			'assets/app.js.br: does not match assets/app.js',
			'assets/app.js.gz: does not match assets/app.js',
		]);
	});

	it('reports a copy cut short', async () => {
		await writeFile(join(web, 'assets/app.js.gz'), gzipSync(source).subarray(0, 40));

		expect(await problemsIn(web)).toEqual(['assets/app.js.gz: does not decompress']);
	});

	it.each(['br', 'gz'])(
		'reports a .%s with bytes added after its end, which some browsers reject',
		async (extension) => {
			await appendFile(join(web, `assets/app.js.${extension}`), 'junk');

			expect(await problemsIn(web)).toEqual([`assets/app.js.${extension}: does not decompress`]);
		},
	);

	it('reports copies whose original is gone or has shrunk below the limit', async () => {
		await rm(join(web, 'assets/app.js'));
		await writeFile(join(web, 'index.html'), 'short');
		await writeFile(join(web, 'big.css'), source);
		await writeFile(join(web, 'big.css.br'), await readFile(join(web, 'assets/app.js.br')));
		await writeFile(join(web, 'big.css.gz'), gzipSync(source));

		expect((await problemsIn(web)).map((problem) => problem.split(':')[0])).toEqual([
			'assets/app.js.br',
			'assets/app.js.gz',
			'index.html.br',
			'index.html.gz',
		]);
	});

	it('does not pass a folder with nothing to check', async () => {
		await rm(web, { recursive: true });
		await mkdir(web);

		expect(await problemsIn(web)).toHaveLength(1);
	});
});

/** What the deploy runs. A run that did nothing would exit 0, so these check it did the work. */
describe('the command line', () => {
	it('compresses a folder, then passes it', async () => {
		expect((await run(process.execPath, [script, 'compress', web])).stdout).toMatch(/^Compressed in .+: 2 files/);
		expect((await run(process.execPath, [script, 'check', web])).stdout).toMatch(/^Checked in .+: 2 files/);
	});

	it('exits 1 and names the file when a copy is missing', async () => {
		await expect(run(process.execPath, [script, 'check', web])).rejects.toMatchObject({
			code: 1,
			stderr: expect.stringContaining('assets/app.js.br: missing'),
		});
	});

	it.each([[[]], [['compress']], [['verify', '.']]])('exits 2 on %j', async (args) => {
		await expect(run(process.execPath, [script, ...args])).rejects.toMatchObject({ code: 2 });
	});
});
