import { expect, type Page } from '@playwright/test';
import { clusterPath, type Operation, Refusal } from './mockStudio';
import { chunkLoads, monacoEditor } from './monaco';

/** `files` holds each file's text by `<application>/<file>`; `packages`, the package an imported application came from. */
export function applicationsOnDisk(files: Record<string, string>, packages: Record<string, string> = {}) {
	const disk = { files, readOnly: false };
	const timestamp = '2026-12-01T00:00:00.000Z';
	const pathOf = ({ project, file }: Operation) => `${project}/${file}`;
	const encodingOf = ({ encoding }: Operation) => (encoding ?? 'utf8') as BufferEncoding;
	const denied = (call: string, operation: Operation) =>
		new Refusal(500, `EACCES: permission denied, ${call} '/home/harperdb/hdb/components/${pathOf(operation)}'`);
	const answers = {
		get_components: () => {
			const applications = new Set(Object.keys(disk.files).map(path => path.split('/')[0]));
			return {
				name: 'components',
				entries: [...applications].map(name => ({
					name,
					entries: Object.entries(disk.files)
						.filter(([path]) => path.startsWith(`${name}/`))
						.map(([path, text]) => ({
							name: path.slice(name.length + 1),
							mtime: timestamp,
							size: Buffer.byteLength(text),
						})),
					...(packages[name] && { package: packages[name] }),
					status: { status: 'healthy', message: 'All components loaded successfully' },
				})),
			};
		},
		get_component_file: (operation: Operation) => {
			const text = disk.files[pathOf(operation)];
			return text === undefined
				? new Refusal(500, `Component file not found '${pathOf(operation)}'`)
				: {
					message: Buffer.from(text).toString(encodingOf(operation)),
					size: Buffer.byteLength(text),
					birthtime: timestamp,
					mtime: timestamp,
				};
		},
		set_component_file: (operation: Operation) => {
			if (disk.readOnly) {
				return denied('open', operation);
			}
			disk.files[pathOf(operation)] = Buffer.from(String(operation.payload), encodingOf(operation)).toString();
			return { message: `Successfully set component: ${operation.file}`, replicated: [] };
		},
		drop_component: (operation: Operation) => {
			if (disk.readOnly) {
				return denied('unlink', operation);
			}
			delete disk.files[pathOf(operation)];
			return { message: `Successfully dropped: ${pathOf(operation)}`, replicated: [] };
		},
	};
	return Object.assign(disk, { answers });
}

/** A file with unsaved edits has a star after its name. */
export const treeRow = (page: Page, name: string | RegExp) =>
	page.getByRole('tree', { name: 'Applications file tree' }).getByRole('button', { name, exact: true });

export async function openFile(page: Page, file: string, shows: string) {
	const editor = monacoEditor(page.getByRole('main'));
	await page.goto(`${clusterPath}/apps?open=${file}`);
	await expect(editor).toContainText(shows, chunkLoads);
	return editor;
}
