// Self-contained: Node runs this file by type stripping, which cannot resolve this repo's
// extensionless imports.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants, gunzip, gzip } from 'node:zlib';

type Format = {
	extension: string;
	compress: (body: Buffer) => Promise<Buffer>;
	decompress: (body: Buffer) => Promise<Buffer>;
};

type Totals = { files: number; originalBytes: number; copyBytes: Record<string, number> };

/** Below this a copy saves less than one network packet, and two thousand tiny icon chunks would each get two. */
export const MIN_BYTES = 1024;

/** Names what to leave out, so a new kind of text file gets copies instead of silently shipping raw. */
const ALREADY_COMPRESSED = new Set([
	'.avif',
	'.gif',
	'.ico',
	'.jpeg',
	'.jpg',
	'.mp4',
	'.png',
	'.webm',
	'.webp',
	'.woff',
	'.woff2',
]);

/** Enough to keep zlib's four threads busy without holding the whole build in memory. */
const FILES_AT_ONCE = 4;

const brotliAsync = promisify(brotliCompress);
const unbrotliAsync = promisify(brotliDecompress);
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const FORMATS: Format[] = [
	{
		extension: '.br',
		compress: (body) => brotliAsync(body, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
		decompress: (body) => unbrotliAsync(body, { rejectGarbageAfterEnd: true }),
	},
	{
		extension: '.gz',
		compress: (body) => gzipAsync(body, { level: constants.Z_BEST_COMPRESSION }),
		decompress: (body) => gunzipAsync(body, { rejectGarbageAfterEnd: true }),
	},
];

function isCopy(file: string): boolean {
	return FORMATS.some(({ extension }) => file.toLowerCase().endsWith(extension));
}

async function forEachWorthCopying(
	root: string,
	files: string[],
	visit: (file: string, body: Buffer) => Promise<void>,
) {
	const queue = files.filter((file) => !isCopy(file) && !ALREADY_COMPRESSED.has(extname(file).toLowerCase())).values();
	await Promise.all(Array.from({ length: FILES_AT_ONCE }, async () => {
		for (const file of queue) {
			const body = await readFile(join(root, file));
			if (body.length >= MIN_BYTES) { await visit(file, body); }
		}
	}));
}

async function listFiles(root: string): Promise<string[]> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

function emptyTotals(): Totals {
	return { files: 0, originalBytes: 0, copyBytes: Object.fromEntries(FORMATS.map(({ extension }) => [extension, 0])) };
}

export async function compressDirectory(root: string): Promise<Totals> {
	const files = await listFiles(root);
	const leftovers = files.filter(isCopy);
	if (leftovers.length > 0) {
		throw new Error(
			`${root} already holds .br or .gz files, which only this script may add. Build again, or take them out of public/:\n`
				+ leftovers.join('\n'),
		);
	}
	const totals = emptyTotals();
	await forEachWorthCopying(root, files, async (file, body) => {
		totals.files++;
		totals.originalBytes += body.length;
		await Promise.all(FORMATS.map(async ({ extension, compress }) => {
			const copy = await compress(body);
			totals.copyBytes[extension] += copy.length;
			await writeFile(join(root, file + extension), copy);
		}));
	});
	return totals;
}

export async function findCopyProblems(root: string): Promise<{ problems: string[]; totals: Totals }> {
	const files = await listFiles(root);
	const unclaimed = new Set(files.filter(isCopy));
	const totals = emptyTotals();
	const problems: string[] = [];
	await forEachWorthCopying(root, files, async (file, body) => {
		totals.files++;
		totals.originalBytes += body.length;
		await Promise.all(FORMATS.map(async ({ extension, decompress }) => {
			const name = file + extension;
			if (!unclaimed.delete(name)) {
				problems.push(`${name}: missing`);
				return;
			}
			const copy = await readFile(join(root, name));
			totals.copyBytes[extension] += copy.length;
			const decoded = await decompress(copy).catch(() => undefined);
			if (!decoded) { problems.push(`${name}: does not decompress`); }
			else if (!decoded.equals(body)) { problems.push(`${name}: does not match ${file}`); }
		}));
	});
	for (const name of unclaimed) { problems.push(`${name}: its original is missing, or is too small to have one`); }
	if (totals.files === 0) { problems.push('no file in it is worth compressing, so this is not a Studio build'); }
	return { problems: problems.sort(), totals };
}

function describeTotals({ files, originalBytes, copyBytes }: Totals): string {
	const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
	const copies = Object.entries(copyBytes).map(([extension, bytes]) => `${megabytes(bytes)} as ${extension}`);
	const added = Object.values(copyBytes).reduce((sum, bytes) => sum + bytes, 0);
	return `${files} files, ${megabytes(originalBytes)}: ${copies.join(', ')}. The copies add ${megabytes(added)}.`;
}

if (import.meta.main) {
	const [command, root] = process.argv.slice(2);
	if ((command !== 'compress' && command !== 'check') || !root) {
		console.error('usage: node precompress.ts compress|check <directory>');
		process.exit(2);
	}
	const startedAt = performance.now();
	const seconds = () => `${((performance.now() - startedAt) / 1000).toFixed(1)} s`;
	if (command === 'compress') {
		const totals = await compressDirectory(root);
		console.log(`Compressed in ${seconds()}: ${describeTotals(totals)}`);
	} else {
		const { problems, totals } = await findCopyProblems(root);
		if (problems.length > 0) {
			console.error(`::error::${root} cannot be deployed: its compressed copies have problems (${problems.length})`);
			console.error(problems.join('\n'));
			process.exit(1);
		}
		console.log(`Checked in ${seconds()}: ${describeTotals(totals)}`);
	}
}
