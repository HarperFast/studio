/**
 * Local oxlint JS plugin, written to the ESLint v9 rule API: code under `src/features/<X>/` may
 * import another feature only through the modules that feature lists as public. Everything else in
 * a feature is its own to rename or delete. See AGENTS.md, "Imports — a feature reaches another
 * feature only through its public modules".
 */
import { posix } from 'node:path';

const FEATURES_DIR = 'src/features';
// tsconfig.app.json maps `@/*` to `src/*`.
const ALIAS = '@/';
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/;
// vitest calls that name a module path. Mocking another feature's internal module couples a test
// to that internal exactly as importing it does.
const VI_MODULE_CALLS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock']);

/**
 * @param {string} repoPath a `/`-separated path relative to the repo root, without a query string
 * @returns {{ feature: string, module: string } | null} `module` is extensionless, and a directory's
 *   `index` is named by the directory itself (`hooks/index.ts` is `hooks`; the feature root's is `index`)
 */
export function locateInFeatures(repoPath) {
	if (!repoPath.startsWith(`${FEATURES_DIR}/`)) {
		return null;
	}
	const [feature, ...rest] = repoPath.slice(FEATURES_DIR.length + 1).split('/');
	const module = rest.join('/').replace(SOURCE_EXTENSION, '').replace(/(?:^|\/)index$/, '');
	return { feature, module: module || 'index' };
}

/**
 * @param {string} importerRepoPath the importing file, relative to the repo root
 * @param {string} specifier the module specifier as written
 * @returns {string | null} the target relative to the repo root, or null for packages
 */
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

/**
 * @param {{ groups?: string[][], public?: Record<string, string[]> }} options
 */
export function compileOptions(options) {
	const ownerOf = new Map();
	for (const group of options.groups ?? []) {
		for (const feature of group) {
			ownerOf.set(feature, group[0]);
		}
	}
	const publicModules = new Map(
		Object.entries(options.public ?? {}).map(([feature, modules]) => [feature, new Set(modules)]),
	);
	return {
		ownerOf: (feature) => ownerOf.get(feature) ?? feature,
		isPublic: (feature, module) => publicModules.get(feature)?.has(module) ?? false,
	};
}

/**
 * @returns {{ feature: string, module: string } | null} the other feature's internal module that
 *   `specifier` reaches, or null when the import is allowed
 */
export function findViolation(importerRepoPath, specifier, compiled) {
	const importer = locateInFeatures(importerRepoPath);
	// A file sitting directly in src/features belongs to no feature.
	if (!importer || !importerRepoPath.slice(FEATURES_DIR.length + 1).includes('/')) {
		return null;
	}
	const resolved = resolveSpecifier(importerRepoPath, specifier);
	const target = resolved && locateInFeatures(resolved);
	if (!target || compiled.ownerOf(target.feature) === compiled.ownerOf(importer.feature)) {
		return null;
	}
	return compiled.isPublic(target.feature, target.module) ? null : target;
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
		const importerRepoPath = posix.relative(
			context.cwd.replaceAll('\\', '/'),
			context.filename.replaceAll('\\', '/'),
		);
		if (!locateInFeatures(importerRepoPath)) {
			return {};
		}
		const compiled = compileOptions(context.options[0] ?? {});
		const check = (node) => {
			const specifier = stringValue(node);
			const violation = specifier && findViolation(importerRepoPath, specifier, compiled);
			if (violation) {
				context.report({ node, messageId: 'internal', data: { specifier, ...violation } });
			}
		};
		return {
			ImportDeclaration: (node) => check(node.source),
			ExportNamedDeclaration: (node) => node.source && check(node.source),
			ExportAllDeclaration: (node) => check(node.source),
			ImportExpression: (node) => check(node.source),
			TSImportType: (node) => check(node.source ?? node.argument?.literal),
			CallExpression(node) {
				const { callee } = node;
				if (
					callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'vi'
					&& callee.property.type === 'Identifier' && VI_MODULE_CALLS.has(callee.property.name)
				) {
					check(node.arguments[0]);
				}
			},
		};
	},
};

export default {
	meta: { name: 'feature-boundaries' },
	rules: { 'no-internal-imports': rule },
};
