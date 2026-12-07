import { isAbsolute, posix, relative, resolve } from 'node:path';

const FEATURES_DIR = 'src/features';
const ALIAS = '@/';
const FEATURE_ALIAS = `${ALIAS}features/`;
// This file sits in tools/oxlint-plugins, so the repo it guards is two levels up.
const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SOURCE_EXTENSION = /\.(?:d\.[cm]?ts|[cm]?[jt]sx?)$/;
// Mocking another feature's internal module couples a test to it exactly as importing it does.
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

// Not relative to cwd, which an editor or a run from a subdirectory moves. A file outside this repo
// (the test's fixture trees) is placed by the last src/features in its path.
function repoPathOf(filename) {
	const fromRoot = relative(REPO_ROOT, filename);
	if (!fromRoot.startsWith('..') && !isAbsolute(fromRoot)) {
		return fromRoot.replaceAll('\\', '/');
	}
	const path = filename.replaceAll('\\', '/');
	return path.slice(path.lastIndexOf(`/${FEATURES_DIR}/`) + 1);
}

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

// `vi` is vitest's unless the file declares its own: vitest's global has no definition here, and
// `import { vi } from 'vitest'` is the only definition that still means vitest.
function isVitest(sourceCode, node) {
	for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
		const variable = scope.set.get('vi');
		if (variable) {
			return variable.defs.every((def) => def.type === 'ImportBinding' && def.parent.source.value === 'vitest');
		}
	}
	return true;
}

function isViModuleCall(sourceCode, node) {
	const { callee } = node;
	if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.object.name !== 'vi') {
		return false;
	}
	const name = callee.computed
		? stringValue(callee.property)
		: callee.property.type === 'Identifier' && callee.property.name;
	return VI_MODULE_CALLS.has(name) && isVitest(sourceCode, callee.object);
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
		const importerRepoPath = repoPathOf(context.filename);
		const importer = locateInFeatures(importerRepoPath);
		if (!importer || !importerRepoPath.slice(FEATURES_DIR.length + 1).includes('/')) {
			return {};
		}
		const compiled = compileOptions(context.options[0] ?? {});
		const importerOwner = compiled.ownerOf(importer.feature);
		const checked = new WeakSet();
		const check = (node) => {
			if (!node || checked.has(node)) {
				return;
			}
			checked.add(node);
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
		// A string naming another feature's module by alias is a module path wherever it sits, so a path
		// kept in a map or a constant for a `vi.doMock` loop is checked too. Relative paths are checked only
		// where they are imported or mocked.
		const checkAliasString = (node) => stringValue(node)?.startsWith(FEATURE_ALIAS) && check(node);
		return {
			ImportDeclaration: (node) => check(node.source),
			ExportNamedDeclaration: (node) => check(node.source),
			ExportAllDeclaration: (node) => check(node.source),
			ImportExpression: (node) => check(node.source),
			TSImportType: (node) => check(node.source ?? node.argument?.literal),
			CallExpression: (node) => isViModuleCall(context.sourceCode, node) && check(node.arguments[0]),
			Literal: checkAliasString,
			TemplateLiteral: checkAliasString,
		};
	},
};

export default {
	meta: { name: 'feature-boundaries' },
	rules: { 'no-internal-imports': rule },
};
