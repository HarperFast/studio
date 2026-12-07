// See AGENTS.md, "Imports — a feature reaches another feature only through its public modules".
import { posix } from 'node:path';

const FEATURES_DIR = 'src/features';
// tsconfig.app.json maps `@/*` to `src/*`.
const ALIAS = '@/';
const SOURCE_EXTENSION = /\.(?:d\.[cm]?ts|[cm]?[jt]sx?)$/;
// vitest calls that name a module path. Mocking another feature's internal module couples a test
// to that internal exactly as importing it does.
const VI_MODULE_CALLS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock']);

/**
 * A directory's `index` is named by the directory (`hooks/index.ts` is `hooks`), and the feature
 * root's is `index`, so a public entry means the same module however it is imported.
 *
 * @returns {{ feature: string, module: string } | null}
 */
export function locateInFeatures(repoPath) {
	const path = repoPath.replace(/\/+$/, '');
	if (!path.startsWith(`${FEATURES_DIR}/`)) {
		return null;
	}
	const [feature, ...rest] = path.slice(FEATURES_DIR.length + 1).split('/');
	const module = rest.join('/').replace(SOURCE_EXTENSION, '').replace(/(?:^|\/)index$/, '');
	return { feature, module: module || 'index' };
}

/** @returns {string | null} null for a package import */
export function resolveSpecifier(importerRepoPath, specifier) {
	const path = specifier.split('?')[0];
	if (path.startsWith(ALIAS)) {
		return posix.join('src', path.slice(ALIAS.length));
	}
	if (path === '.' || path === '..' || path.startsWith('./') || path.startsWith('../')) {
		return posix.join(posix.dirname(importerRepoPath), path);
	}
	return null;
}

// oxlint hands every file the same frozen options object (one miss over all of src/features), so
// this compiles once per run.
const compiledByOptions = new WeakMap();

function compileOptions(options) {
	let compiled = compiledByOptions.get(options);
	if (!compiled) {
		const ownerOf = new Map();
		for (const group of options.groups ?? []) {
			for (const feature of group) {
				ownerOf.set(feature, group[0]);
			}
		}
		const publicModules = new Map(
			Object.entries(options.public ?? {}).map(([feature, modules]) => [feature, new Set(modules)]),
		);
		compiled = {
			ownerOf: (feature) => ownerOf.get(feature) ?? feature,
			isPublic: (feature, module) => publicModules.get(feature)?.has(module) ?? false,
		};
		compiledByOptions.set(options, compiled);
	}
	return compiled;
}

function stringValue(node) {
	if (node?.type === 'Literal' && typeof node.value === 'string') {
		return node.value;
	}
	if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
		return node.quasis[0].value.cooked;
	}
	return null;
}

function isViModuleCall({ callee }) {
	if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.object.name !== 'vi') {
		return false;
	}
	const name = callee.computed
		? stringValue(callee.property)
		: callee.property.type === 'Identifier' && callee.property.name;
	return VI_MODULE_CALLS.has(name);
}

const rule = {
	meta: {
		type: 'problem',
		docs: { description: "Forbid importing another feature's internal modules" },
		schema: [{
			type: 'object',
			additionalProperties: false,
			properties: {
				groups: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2 } },
				public: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
			},
		}],
		messages: {
			internal: "'{{specifier}}' is internal to the {{feature}} feature. Use one of its public modules, "
				+ "promote this one to src/lib or src/components, or add '{{module}}' to {{feature}}'s public list "
				+ 'in .oxlintrc.json.',
		},
	},
	create(context) {
		// Found from the file's own path rather than relative to cwd, so a run from a subdirectory or an
		// editor still checks it.
		const filename = context.filename.replaceAll('\\', '/');
		const importerRepoPath = filename.slice(filename.lastIndexOf(`/${FEATURES_DIR}/`) + 1);
		const importer = locateInFeatures(importerRepoPath);
		// A file sitting directly in src/features belongs to no feature.
		if (!importer || !importerRepoPath.slice(FEATURES_DIR.length + 1).includes('/')) {
			return {};
		}
		const compiled = compileOptions(context.options[0] ?? {});
		const importerOwner = compiled.ownerOf(importer.feature);
		const check = (node) => {
			const specifier = stringValue(node);
			const resolved = specifier && resolveSpecifier(importerRepoPath, specifier);
			const target = resolved && locateInFeatures(resolved);
			if (
				target && compiled.ownerOf(target.feature) !== importerOwner
				&& !compiled.isPublic(target.feature, target.module)
			) {
				context.report({ node, messageId: 'internal', data: { specifier, ...target } });
			}
		};
		return {
			ImportDeclaration: (node) => check(node.source),
			ExportNamedDeclaration: (node) => node.source && check(node.source),
			ExportAllDeclaration: (node) => check(node.source),
			ImportExpression: (node) => check(node.source),
			TSImportType: (node) => check(node.source ?? node.argument?.literal),
			CallExpression: (node) => isViModuleCall(node) && check(node.arguments[0]),
		};
	},
};

export default {
	meta: { name: 'feature-boundaries' },
	rules: { 'no-internal-imports': rule },
};
