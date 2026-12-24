#!/usr/bin/env node
/**
 * Exercises `fastify/static.js` the way central-manager does: behind Harper's own not-found
 * handler, against a real `web/` build. Nothing in CI loads the deploy template, so this is the
 * only check that a deployed Studio still serves what it should.
 *
 * Run it from `.github/deploy-template` on a fresh `pnpm build --mode prod`, compressed as a deploy
 * does, with fastify pinned to the major Harper 5.x embeds and `@fastify/static` from the template's
 * own package.json:
 *
 *   find ../../web/assets -name '*.js.map' -delete
 *   node ../actions/studio-deploy/precompress.ts compress ../../web
 *   npm i --no-save fastify@5 && node verify-static.mjs
 *
 * Pass a build directory as argv[1] to test one other than `web/`.
 */
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';

const build = resolve(process.argv[2] ?? join(import.meta.dirname, '../../web'));
// `static.js` serves `<template>/web` — the shape `mv web deploy/` produces.
const served = join(import.meta.dirname, 'web');
const staged = !existsSync(served);
if (staged) { symlinkSync(build, served); }
process.on('exit', () => {
	if (staged) {
		try {
			unlinkSync(served);
		} catch {}
	}
});

let Fastify, staticRoutes;
try {
	({ default: Fastify } = await import('fastify'));
	({ default: staticRoutes } = await import('./fastify/static.js'));
} catch (error) {
	console.error(`cannot load fastify from ${import.meta.dirname}: ${error.message}`);
	console.error('run `npm i --no-save fastify@5` in this directory first');
	process.exit(2);
}

const app = Fastify();
// Harper owns the instance's not-found handler and cascades unmatched requests back to core.
app.register(function(instance, options, done) {
	instance.setNotFoundHandler((req, reply) => reply.code(404).type('text/plain').send('Not found\n'));
	done();
});
try {
	await app.register(staticRoutes);
	await app.ready();
} catch (error) {
	console.error(`could not start the template: ${error.message}`);
	if (String(error.code) === 'FST_ERR_PLUGIN_VERSION_MISMATCH') {
		console.error('@fastify/static rejected this fastify — install fastify@5, the major Harper 5.x embeds');
	}
	process.exit(2);
}

const html = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
const shell = await app.inject({ method: 'GET', url: '/' });
const asset = shell.body.match(/assets\/[\w.-]+\.js/)?.[0];
if (!asset) {
	console.error(`no hashed asset found in the app shell — is ${build} a real build?`);
	process.exit(2);
}
if (!existsSync(join(build, `${asset}.br`))) {
	console.error(`${build} has no compressed copies — run the precompress command in this file's header first`);
	process.exit(2);
}

// A deploy lands a new web/ without restarting the component, so routing must read disk per
// request rather than snapshot it at registration. The name is unique per run: a fixture left
// behind by an interrupted run would already exist at boot and pass this check for the wrong
// reason.
const afterBoot = `assets/deployed-after-boot-${process.pid}-${Date.now()}.js`;
const compressedAfterBoot = afterBoot.replace('deployed', 'compressed');
const compressedSource = Buffer.from('console.log(1);\n'.repeat(100));
const fixtures = {
	[afterBoot]: 'console.log(1)',
	[compressedAfterBoot]: compressedSource,
	[`${compressedAfterBoot}.br`]: brotliCompressSync(compressedSource),
	[`${compressedAfterBoot}.gz`]: gzipSync(compressedSource),
};
process.on('exit', () => {
	for (const file of Object.keys(fixtures)) { rmSync(join(build, file), { force: true }); }
});
for (const [file, body] of Object.entries(fixtures)) { writeFileSync(join(build, file), body); }

const results = [];
function parseJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
const decoders = { br: brotliDecompressSync, gzip: gunzipSync };
function decodedBody(response) {
	const encoding = response.headers['content-encoding'];
	try {
		return encoding ? decoders[encoding](response.rawPayload) : response.rawPayload;
	} catch {
		return undefined;
	}
}
async function expect(label, options, wanted) {
	const response = await app.inject(options);
	const actual = {
		status: response.statusCode,
		type: String(response.headers['content-type']).split(';')[0],
		frameGuard: response.headers['x-frame-options'] ?? '-',
		cache: response.headers['cache-control'] ?? '-',
		encoding: response.headers['content-encoding'] ?? '-',
		vary: response.headers.vary ?? '-',
		length: response.headers['content-length'] ?? '-',
	};
	const failed = Object.entries(wanted).filter(([key, value]) => {
		if (key === 'json') { return !isDeepStrictEqual(parseJson(response.body), value); }
		if (key === 'file') { return !decodedBody(response)?.equals(readFileSync(join(build, value))); }
		return String(actual[key]) !== String(value);
	});
	results.push({ label, actual, failed });
}

await expect('app shell is guarded and short-cached', { method: 'GET', url: '/', headers: html }, {
	status: 200,
	frameGuard: 'DENY',
	cache: 'public, max-age=60',
});
await expect('/index.html is guarded too', { method: 'GET', url: '/index.html', headers: html }, {
	status: 200,
	frameGuard: 'DENY',
	cache: 'public, max-age=60',
});
await expect('hashed asset is immutable', { method: 'GET', url: `/${asset}`, headers: { accept: '*/*' } }, {
	status: 200,
	cache: 'public, max-age=2592000, immutable',
});
await expect(
	'asset deployed after boot is served',
	{ method: 'GET', url: `/${afterBoot}`, headers: { accept: '*/*' } },
	{
		status: 200,
	},
);
await expect(
	'Apple app site association is JSON',
	{ method: 'GET', url: '/.well-known/apple-app-site-association', headers: { accept: '*/*' } },
	{
		status: 200,
		type: 'application/json',
		cache: 'public, max-age=3600',
		// Not imported from static.js: the check must not compare the constant with itself.
		json: {
			applinks: {
				details: [{ appIDs: ['4979PWC2QY.fast.harper.fabric'], components: [{ '/': '/app/oauth/callback' }] }],
			},
			webcredentials: { apps: ['4979PWC2QY.fast.harper.fabric'] },
		},
	},
);
await expect('unknown path gets the page', { method: 'GET', url: '/organizations', headers: html }, {
	status: 404,
	type: 'text/html',
	frameGuard: 'DENY',
});
await expect('xhtml-only client gets the page', {
	method: 'GET',
	url: '/foo',
	headers: { accept: 'application/xhtml+xml' },
}, {
	status: 404,
	type: 'text/html',
});
await expect('non-HTML client gets JSON', { method: 'GET', url: '/foo', headers: { accept: 'application/json' } }, {
	status: 404,
	type: 'application/json',
});
await expect('q=0 is a refusal, not a request', {
	method: 'GET',
	url: '/foo',
	headers: { accept: 'application/json, text/html;q=0' },
}, {
	status: 404,
	type: 'application/json',
});
await expect('media type casing is not significant', { method: 'GET', url: '/foo', headers: { accept: 'TEXT/HTML' } }, {
	status: 404,
	type: 'text/html',
});
await expect('the page itself is never cached hard', { method: 'GET', url: '/404.html', headers: html }, {
	status: 200,
	frameGuard: 'DENY',
	cache: 'public, max-age=0',
});
await expect('traversal is refused', { method: 'GET', url: '/../../../../etc/passwd', headers: html }, {
	status: 404,
	type: 'text/html',
});
await expect('directory path is refused', { method: 'GET', url: '/assets/', headers: html }, {
	status: 404,
	type: 'text/html',
});
await expect('HEAD is answered', { method: 'HEAD', url: '/nope', headers: html }, { status: 404 });
await expect('POST cascades to Harper', { method: 'POST', url: '/nope', headers: html }, {
	status: 404,
	type: 'text/plain',
});

const chrome = 'gzip, deflate, br, zstd';
const immutable = 'public, max-age=2592000, immutable';
const get = (url, encodings, headers = { accept: '*/*' }) => ({
	method: 'GET',
	url,
	headers: encodings === undefined ? headers : { ...headers, 'accept-encoding': encodings },
});

for (
	const [label, encodings, encoding] of [
		['br wins when a browser offers it', chrome, 'br'],
		['gzip when br is not offered', 'gzip, deflate', 'gzip'],
		['raw when nothing is offered', undefined, '-'],
		['raw when only identity is offered', 'identity', '-'],
		['a refused br falls back to gzip', 'br;q=0, gzip', 'gzip'],
		['raw when br and gzip are refused', 'br;q=0, gzip;q=0', '-'],
		['raw when everything is refused', 'identity, *;q=0', '-'],
		['the client can prefer gzip to br', 'br;q=0.5, gzip;q=1', 'gzip'],
	]
) {
	await expect(label, get(`/${asset}`, encodings), {
		status: 200,
		type: 'application/javascript',
		cache: immutable,
		encoding,
		// Also on the raw answer, or a shared cache could hand it to a client that takes br, or the reverse.
		vary: 'accept-encoding',
		file: asset,
	});
}
await expect('HEAD describes the br copy', { ...get(`/${asset}`, chrome), method: 'HEAD' }, {
	status: 200,
	type: 'application/javascript',
	encoding: 'br',
	length: readFileSync(join(build, `${asset}.br`)).length,
});
await expect('a file with no copy is served raw', get(`/${afterBoot}`, chrome), {
	status: 200,
	encoding: '-',
	file: afterBoot,
});
await expect('a copy deployed after boot is served', get(`/${compressedAfterBoot}`, chrome), {
	status: 200,
	cache: immutable,
	encoding: 'br',
	file: compressedAfterBoot,
});
for (const url of ['/', '/index.html']) {
	await expect(`${url} is compressed and still guarded`, get(url, chrome, html), {
		status: 200,
		type: 'text/html',
		frameGuard: 'DENY',
		cache: 'public, max-age=60',
		encoding: 'br',
		file: 'index.html',
	});
}
for (const [url, status] of [['/404.html', 200], ['/organizations', 404]]) {
	await expect(`${url} is compressed and still guarded`, get(url, chrome, html), {
		status,
		type: 'text/html',
		frameGuard: 'DENY',
		cache: 'public, max-age=0',
		encoding: 'br',
		file: '404.html',
	});
}
for (const extension of ['.br', '.gz', '.BR']) {
	await expect(`a copy has no URL of its own (${extension})`, get(`/${asset}${extension}`, chrome), {
		status: 404,
		type: 'application/json',
		encoding: '-',
	});
}

const isCopy = (file) => file.endsWith('.br') || file.endsWith('.gz');
const files = readdirSync(build, { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
	.map((entry) => relative(build, join(entry.parentPath, entry.name)).split(sep).join('/'));
for (const [encodings, encoding, extension] of [[chrome, 'br', '.br'], ['gzip', 'gzip', '.gz'], [undefined, '-', '']]) {
	const wrong = [];
	let compressed = 0;
	for (const file of files.filter((name) => !isCopy(name))) {
		const response = await app.inject(get(`/${encodeURI(file)}`, encodings));
		const hasCopy = extension !== '' && files.includes(file + extension);
		if (hasCopy) { compressed++; }
		const right = response.statusCode === 200
			&& (response.headers['content-encoding'] ?? '-') === (hasCopy ? encoding : '-')
			&& decodedBody(response)?.equals(readFileSync(join(build, file)));
		if (!right) { wrong.push(file); }
	}
	results.push({
		label: `the whole build decodes, asked for ${encodings === chrome ? 'as Chrome' : encodings ?? 'raw'}`,
		detail: `${files.filter((name) => !isCopy(name)).length} files, ${compressed} sent compressed`,
		failed: wrong.length === 0 ? [] : [['every file intact, not', wrong.slice(0, 5).join(', ')]],
	});
}

// Over a socket, because `inject` resolves the `/.` before the route can see it.
await app.listen({ port: 0, host: '127.0.0.1' });
const dotted = await new Promise((done, fail) => {
	const options = { host: '127.0.0.1', port: app.server.address().port, path: `/${asset}.br/.` };
	httpGet(options, (response) => done(response.resume())).on('error', fail);
});
results.push({
	label: 'nor under a longer spelling of it (.br/.)',
	detail: `${dotted.statusCode} ${dotted.headers['content-type']}`,
	failed: dotted.statusCode === 404 ? [] : [['status', 404]],
});

await app.close();

for (const { label, actual, detail: summary, failed } of results) {
	const detail = summary
		?? `${actual.status} ${actual.type} guard=${actual.frameGuard} cache=${actual.cache} encoding=${actual.encoding}`;
	if (failed.length === 0) {
		console.log(`ok    ${label.padEnd(42)} ${detail}`);
	} else {
		console.log(`FAIL  ${label.padEnd(42)} ${detail}`);
		for (const [key, value] of failed) {
			console.log(`        expected ${key}=${key === 'json' ? JSON.stringify(value) : value}`);
		}
	}
}

const failures = results.filter((result) => result.failed.length > 0).length;
console.log(
	failures === 0 ? `\nall ${results.length} checks passed` : `\n${failures} of ${results.length} checks FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
