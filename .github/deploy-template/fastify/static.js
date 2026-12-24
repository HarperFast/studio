import fastifyStatic from '@fastify/static';
import { stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const root = join(import.meta.dirname, '../web');

// `text/html;q=0` is an explicit refusal, not a request for HTML, so substring matching won't do.
const wantsHtml = (accept) =>
	accept.toLowerCase().split(',').some((range) => {
		const [type, ...params] = range.split(';').map((part) => part.trim());
		if (type !== 'text/html' && type !== 'application/xhtml+xml') { return false; }
		const quality = params.find((param) => param.startsWith('q='));
		return !quality || Number(quality.slice(2)) > 0;
	});

// The Harper Fabric iOS app (HarperFast/studio-mobile) signs in through an ASWebAuthenticationSession whose https
// callback must be on a domain associated with the app. Apple does not say which service that association needs,
// so the app is listed under both.
const iosAppId = '4979PWC2QY.fast.harper.fabric';
const appleAppSiteAssociation = JSON.stringify({
	applinks: { details: [{ appIDs: [iosAppId], components: [{ '/': '/app/oauth/callback' }] }] },
	webcredentials: { apps: [iosAppId] },
});

// The deploy puts these next to the files they are copies of, for `preCompressed` to choose from. Requested by
// name, one would go out as compressed bytes with no `content-encoding`.
const isCompressedCopy = (path) => /\.(?:br|gz)$/i.test(path);

async function isFile(path) {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

// An HTML document can be framed and must not be pinned in a cache; a hashed asset is neither.
function sendDocument(reply, file, maxAge) {
	reply.header('Content-Security-Policy', "frame-ancestors 'none'");
	reply.header('X-Frame-Options', 'DENY');
	return reply.sendFile(file, { maxAge, immutable: false });
}

export default async (fastify) => {
	// `serve: false` decorates `reply.sendFile` without registering routes. Routing must not be a
	// snapshot of the files present at boot: deploys land a new `web/` with `restart=false`, so a
	// per-file route table 404s every newly hashed bundle until something restarts the component.
	fastify.register(fastifyStatic, { root, serve: false, preCompressed: true });

	// A route rather than a file: `@fastify/static` ignores dotfile paths, and Apple needs JSON with no extension.
	fastify.get('/.well-known/apple-app-site-association', function(req, reply) {
		return reply.type('application/json').header('Cache-Control', 'public, max-age=3600').send(appleAppSiteAssociation);
	});

	fastify.get('/', function(req, reply) {
		return sendDocument(reply, 'index.html', '1m');
	});

	// A route, not `setNotFoundHandler`: Harper owns that handler here — see AGENTS.md.
	fastify.get('/*', async function(req, reply) {
		const relative = req.params['*'] ?? '';
		const absolute = resolve(root, relative);
		const contained = absolute === root || absolute.startsWith(root + sep);
		if (contained && !isCompressedCopy(relative) && await isFile(absolute)) {
			return relative.endsWith('.html')
				? sendDocument(reply, relative, relative === 'index.html' ? '1m' : 0)
				: reply.sendFile(relative, { maxAge: '30d', immutable: true });
		}

		reply.code(404);
		return wantsHtml(String(req.headers.accept ?? ''))
			? sendDocument(reply, '404.html', 0)
			: reply.send({ error: 'Not found' });
	});
};
