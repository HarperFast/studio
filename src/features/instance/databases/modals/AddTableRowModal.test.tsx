/**
 * @vitest-environment jsdom
 */
import { AddTableRowModal } from '@/features/instance/databases/modals/AddTableRowModal';
import type { InstanceTable } from '@/integrations/api/api.patch';
import { UNREADABLE_WRITE_MESSAGE } from '@/integrations/api/instance/database/incompleteWrite';
import {
	CONFIRMED_BY_READ_BACK,
	READ_BACK_TIMEOUT_MS,
	settleByReadBack,
} from '@/integrations/api/instance/database/readBackWrite';
import { UnconfirmedWriteError, WriteNotAppliedError } from '@/integrations/api/unansweredWrite';
import { RECORD_LITERAL_LANGUAGE_ID } from '@/lib/monaco/recordLiteralLanguage';
import { MAX_WORKER_MODEL_CHARS } from '@/lib/monaco/workerLimits';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { mutate, insertState, isSyntheticAttribute, client, preloadRecordCodec, searchById, searchByBigIntKey } = vi
	.hoisted(() => ({
		insertState: { isPending: false },
		mutate: vi.fn((
			_params: { records: Record<string, unknown>[]; encoding: string; readBack?: () => Promise<unknown> },
		) => new Promise<unknown>(() => {})),
		searchById: vi.fn(),
		searchByBigIntKey: vi.fn(),
		preloadRecordCodec: vi.fn(),
		client: { defaults: { baseURL: 'https://ins-1.example.com:9925/' } },
		isSyntheticAttribute: vi.fn((..._args: unknown[]) => false),
	}));

// Monaco can't load in jsdom; stub the editor with a <textarea> that exposes the language it was
// given and forwards edits (including a pasted bulk array) through `onChange`.
vi.mock('@/lib/monaco/MonacoEditor', () => ({
	Editor: (
		{ value, language, onChange, options }: {
			value?: string;
			language?: string;
			onChange?: (value: string | undefined) => void;
			options?: { readOnly?: boolean };
		},
	) => (
		<textarea
			data-testid="editor"
			data-language={language}
			readOnly={options?.readOnly}
			value={value ?? ''}
			onChange={event => onChange?.(event.target.value)}
		/>
	),
}));
vi.mock('@/hooks/useMonacoTheme', () => ({ useMonacoTheme: () => 'light' }));
vi.mock('sonner', () => ({
	toast: { error: vi.fn(), loading: vi.fn(), success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@/config/useInstanceClient', () => ({
	useInstanceClientIdParams: () => ({ instanceClient: client, entityId: 'entity-1', entityType: 'instance' }),
}));
vi.mock('@/integrations/api/instance/database/recordEncoding', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/recordEncoding')>(),
	preloadRecordCodec,
}));
vi.mock('@/integrations/api/instance/database/getSearchById', async (importOriginal) => ({
	...await importOriginal<typeof import('@/integrations/api/instance/database/getSearchById')>(),
	searchById,
	searchByBigIntKey,
}));
vi.mock('@/integrations/api/instance/database/insertTableRecords', () => ({
	useInsertTableRecords: () => ({ mutateAsync: mutate, isPending: insertState.isPending }),
}));
vi.mock(
	'@/features/instance/databases/functions/relationshipAttributes',
	() => ({ isSyntheticAttribute }),
);

beforeAll(() => {
	// Radix Dialog relies on DOM APIs jsdom doesn't implement.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
	window.matchMedia ??= ((query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addEventListener() {},
		removeEventListener() {},
		addListener() {},
		removeListener() {},
		dispatchEvent() {
			return false;
		},
	})) as unknown as typeof window.matchMedia;
	if (typeof window.PointerEvent === 'undefined') {
		window.PointerEvent = class extends MouseEvent {} as typeof PointerEvent;
	}
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	client.defaults.baseURL = DIRECT_URL;
});

const DIRECT_URL = 'https://ins-1.example.com:9925/';
const PROXIED_URL = 'https://cm.example.com/Cluster/cluster-1/operation';

const instanceTable = {
	schema: 'dev',
	name: 'dog',
	primary_key: 'id',
	audit: false,
	schema_defined: true,
	db_size: 0,
	sources: [],
	table_size: 0,
	db_audit_size: 0,
	attributes: [
		{ attribute: 'id', type: 'ID', is_primary_key: true },
		{ attribute: 'name', type: 'String' },
		{ attribute: 'age', type: 'Int' },
	],
} as unknown as InstanceTable;

const noop = () => {};

function renderModal(overrides: Record<string, unknown> = {}) {
	return render(
		<AddTableRowModal
			isModalOpen
			instanceTable={instanceTable}
			setIsModalOpen={noop}
			refreshTable={noop}
			{...overrides}
		/>,
	);
}

describe('AddTableRowModal', () => {
	it("leaves the schema's declared relationships out of the sample record", () => {
		const declared = [{ attribute: 'name', relatedTableName: 'Owner', isToMany: false, from: 'ownerId' }];
		isSyntheticAttribute.mockImplementation((...args: unknown[]) =>
			(args[2] as typeof declared | undefined)?.some((relationship) =>
				relationship.attribute === (args[0] as { attribute: string }).attribute
			) ?? false
		);
		renderModal({ schemaRelationships: declared });

		const sample = JSON.parse((screen.getByTestId('editor') as HTMLTextAreaElement).value);
		expect(Object.keys(sample)).toEqual(['age']);
	});

	it('edits with the worker-free record language, so no language worker can OOM', () => {
		renderModal();
		expect(screen.getByTestId('editor').getAttribute('data-language')).toBe(RECORD_LITERAL_LANGUAGE_ID);
	});

	it('inserts the parsed records when the JSON is valid', () => {
		renderModal();

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '[{"name":"Rex"},{"name":"Fido"}]' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(mutate).toHaveBeenCalledTimes(1);
		expect(mutate.mock.calls[0][0]).toMatchObject({ records: [{ name: 'Rex' }, { name: 'Fido' }], encoding: 'cbor' });
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('loads the CBOR codec as it opens, so Save never waits on it, and only on a direct connection', () => {
		preloadRecordCodec.mockClear();
		renderModal();
		expect(preloadRecordCodec).toHaveBeenCalledTimes(1);
		cleanup();

		preloadRecordCodec.mockClear();
		client.defaults.baseURL = PROXIED_URL;
		renderModal();
		expect(preloadRecordCodec).not.toHaveBeenCalled();
	});

	it('clears its progress toast when the insert fails, even after the dialog has closed', async () => {
		let fail = (_error: Error) => {};
		mutate.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
		vi.mocked(toast.loading).mockReturnValueOnce('adding');
		const { unmount } = renderModal();

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"name":"Rex"}' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
		unmount();
		fail(new Error('refused'));

		await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('adding'));
	});

	it('lists skipped keys as text, whatever type they arrive as', async () => {
		mutate.mockReturnValueOnce(Promise.resolve({ inserted_hashes: [], skipped_hashes: [5, { id: 6 }] }));
		renderModal();

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '[{"id":5},{"id":6}]' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(await screen.findByText('5')).toBeTruthy();
	});

	it('settles its toast even when a skipped key cannot be turned into text', async () => {
		vi.mocked(toast.loading).mockReturnValueOnce('adding');
		mutate.mockReturnValueOnce(Promise.resolve({ inserted_hashes: [], skipped_hashes: [Object.create(null)] }));
		renderModal();

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"id":5}' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(await screen.findByText('(unreadable key)')).toBeTruthy();
		expect(toast.warning).toHaveBeenCalledWith('Warning!', expect.objectContaining({ id: 'adding' }));
	});

	it('locks the editor while the insert is in flight, since success closes the dialog', () => {
		renderModal();
		expect((screen.getByTestId('editor') as HTMLTextAreaElement).readOnly).toBe(false);
		cleanup();

		insertState.isPending = true;
		try {
			renderModal();
			expect((screen.getByTestId('editor') as HTMLTextAreaElement).readOnly).toBe(true);
		} finally {
			insertState.isPending = false;
		}
	});

	it('closes on success, but not once it has closed, so a reopened dialog keeps its draft', async () => {
		const setIsModalOpen = vi.fn();
		const insert = () => {
			let succeed = (_response: unknown) => {};
			mutate.mockReturnValueOnce(new Promise((resolve) => (succeed = resolve)));
			const view = renderModal({ setIsModalOpen });
			fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"name":"Rex"}' } });
			fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
			return { view, succeed: () => succeed({ inserted_hashes: ['1'], skipped_hashes: [] }) };
		};

		insert().succeed();
		await vi.waitFor(() => expect(setIsModalOpen).toHaveBeenCalledWith(false));
		cleanup();
		setIsModalOpen.mockClear();
		vi.mocked(toast.success).mockClear();

		const late = insert();
		late.view.unmount();
		late.succeed();
		await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
		expect(setIsModalOpen).not.toHaveBeenCalled();
	});

	it.each([
		{},
		null,
		{ message: 'inserted' },
		{ inserted_hashes: ['1'], skipped_hashes: 'none' },
		{ inserted_hashes: [], skipped_hashes: [] },
		{ inserted_hashes: [{}], skipped_hashes: [] },
	])(
		'warns that the insert may not have landed when its answer lists no records (%o)',
		async (answer) => {
			const setIsModalOpen = vi.fn();
			mutate.mockReturnValueOnce(Promise.resolve(answer));
			vi.mocked(toast.loading).mockReturnValueOnce('adding');
			renderModal({ setIsModalOpen });

			fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"name":"Rex"}' } });
			fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

			await vi.waitFor(() =>
				expect(toast.warning).toHaveBeenCalledWith('Warning!', {
					id: 'adding',
					description: UNREADABLE_WRITE_MESSAGE,
				})
			);
			expect(toast.success).not.toHaveBeenCalled();
			expect(setIsModalOpen).not.toHaveBeenCalled();
		},
	);

	describe('a record sent without its key', () => {
		const insert = (value: string, answer: unknown) => {
			const setIsModalOpen = vi.fn();
			mutate.mockReturnValueOnce(Promise.resolve(answer));
			vi.mocked(toast.loading).mockReturnValueOnce('adding');
			renderModal({ setIsModalOpen });
			fireEvent.change(screen.getByTestId('editor'), { target: { value } });
			fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
			return setIsModalOpen;
		};

		// Harper 5 reports the generated key of a keyless insert as null (JSON) or undefined (CBOR).
		it.each([null, undefined])('counts as added when Harper reports its generated key as %s', async (key) => {
			const setIsModalOpen = insert('{"name":"Rex"}', { inserted_hashes: [key], skipped_hashes: [] });

			await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Success!', expect.anything()));
			expect(toast.warning).not.toHaveBeenCalled();
			expect(setIsModalOpen).toHaveBeenCalledWith(false);
		});

		it('still warns when a record sent with its key comes back without one', async () => {
			insert('{"id":"a","name":"Rex"}', { inserted_hashes: [null], skipped_hashes: [] });

			await vi.waitFor(() =>
				expect(toast.warning).toHaveBeenCalledWith('Warning!', { id: 'adding', description: UNREADABLE_WRITE_MESSAGE })
			);
		});

		it('warns when more keys are missing than records were sent without one', async () => {
			insert('[{"name":"Rex"},{"id":"b","name":"Fido"}]', { inserted_hashes: [null, null], skipped_hashes: [] });

			await vi.waitFor(() =>
				expect(toast.warning).toHaveBeenCalledWith('Warning!', { id: 'adding', description: UNREADABLE_WRITE_MESSAGE })
			);
			expect(toast.success).not.toHaveBeenCalled();
		});
	});

	describe('an insert whose outcome is unknown', () => {
		const submit = (value: string, overrides: Record<string, unknown> = {}) => {
			renderModal(overrides);
			fireEvent.change(screen.getByTestId('editor'), { target: { value } });
			fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
			return mutate.mock.calls[0][0];
		};

		it('reads keyed records back by key, briefly, and judges them against what was sent', async () => {
			searchById.mockResolvedValueOnce({ data: [{ id: 'a', name: 'Rex', __createdtime__: 1 }] });
			const { readBack } = submit('{"id":"a","name":"Rex"}');

			await expect(readBack?.()).resolves.toEqual({ kind: 'applied' });
			expect(searchById).toHaveBeenCalledWith(
				client,
				{ databaseName: 'dev', tableName: 'dog', ids: ['a'], encoding: 'cbor' },
				{ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true },
			);
		});

		it('counts a stored record holding more than was sent as unsettled, since the insert may have skipped it', async () => {
			searchById.mockResolvedValueOnce({ data: [{ id: 'a', name: 'Rex', balance: 500, __createdtime__: 1 }] });
			const { readBack } = submit('{"id":"a","name":"Rex"}');

			await expect(readBack?.()).resolves.toEqual({ kind: 'inconclusive' });
		});

		it('reads a BigInt key back with an exact search, since search_by_id refuses one', async () => {
			searchByBigIntKey.mockResolvedValueOnce({ data: [{ id: 9007199254740993n, __createdtime__: 1 }] });
			const bigIntKeyed = {
				...instanceTable,
				attributes: [{ attribute: 'id', type: 'BigInt', is_primary_key: true }, { attribute: 'name', type: 'String' }],
			};
			const { readBack } = submit('{"id": 9007199254740993n}', { instanceTable: bigIntKeyed });

			await expect(readBack?.()).resolves.toEqual({ kind: 'applied' });
			expect(searchByBigIntKey).toHaveBeenCalledWith(
				client,
				{ databaseName: 'dev', tableName: 'dog', primaryKey: 'id', key: 9007199254740993n },
				{ timeout: READ_BACK_TIMEOUT_MS, skipGatewayRetry: true },
			);
			expect(searchById).not.toHaveBeenCalled();
		});

		// Harper refuses a BigInt in an ID or String column, so that write was answered.
		it("doesn't read back a BigInt key on a table whose ID key can't hold one", () => {
			expect(submit('{"id": 9007199254740993n}').readBack).toBeUndefined();
		});

		it("doesn't read back when a record has no key to look it up by", () => {
			expect(submit('[{"id":"a"},{"name":"Rex"}]').readBack).toBeUndefined();
		});

		it('closes and reports success when the read-back finds the records', async () => {
			const setIsModalOpen = vi.fn();
			mutate.mockReturnValueOnce(Promise.resolve(CONFIRMED_BY_READ_BACK));
			vi.mocked(toast.loading).mockReturnValueOnce('adding');
			submit('[{"id":"a"},{"id":"b"}]', { setIsModalOpen });

			await vi.waitFor(() => expect(setIsModalOpen).toHaveBeenCalledWith(false));
			expect(toast.success).toHaveBeenCalledWith('Success!', expect.objectContaining({ id: 'adding' }));
			expect(toast.warning).not.toHaveBeenCalled();
		});

		it.each([
			['may have landed', () => new UnconfirmedWriteError("Harper's answer couldn't be read")],
			['did not land', () => new WriteNotAppliedError("The record wasn't added", 'It is not stored.')],
		])('refreshes the table behind the dialog when the insert %s', async (_case, error) => {
			const refreshTable = vi.fn();
			mutate.mockReturnValueOnce(Promise.reject(error()));
			submit('{"id":"a"}', { refreshTable });

			await vi.waitFor(() => expect(refreshTable).toHaveBeenCalledTimes(1));
		});

		it("doesn't refetch after a refused insert, or after a read-back that failed too", async () => {
			const refreshTable = vi.fn();
			const unreadable = await settleByReadBack(
				() => Promise.reject(new UnconfirmedWriteError("Harper's answer couldn't be read")),
				() => Promise.reject(new Error('Network Error')),
				{ title: '', message: '' },
			).catch((caught: unknown) => caught);
			vi.mocked(toast.loading).mockReturnValueOnce('first').mockReturnValueOnce('second');

			mutate.mockReturnValueOnce(Promise.reject(unreadable));
			submit('{"id":"a"}', { refreshTable });
			await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('first'));
			cleanup();

			mutate.mockReturnValueOnce(Promise.reject(new Error('Harper refused the record')));
			renderModal({ refreshTable });
			fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"id":"a"}' } });
			fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
			await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('second'));

			expect(refreshTable).not.toHaveBeenCalled();
		});
	});

	// Regression for the reported crash vector: a large bulk-insert array pasted into "Add row".
	// It stays on the worker-free language (no OOM), and a malformed one is caught at submit time
	// rather than throwing an uncaught SyntaxError.
	it('does not insert an oversized, malformed bulk paste, and shows an error', () => {
		renderModal();

		const oversizedMalformed = `[{"name":"${'x'.repeat(MAX_WORKER_MODEL_CHARS)}`; // unterminated
		fireEvent.change(screen.getByTestId('editor'), { target: { value: oversizedMalformed } });
		expect(screen.getByTestId('editor').getAttribute('data-language')).toBe(RECORD_LITERAL_LANGUAGE_ID);

		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(mutate).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	// Regression for #1600: Save used to be gated on a validity flag, so a malformed record left a
	// dead button and — since the worker-free language draws no squiggles — nothing said why.
	it('keeps Save clickable on a malformed record and reports where the syntax breaks', () => {
		renderModal();

		fireEvent.change(screen.getByTestId('editor'), {
			target: { value: '[\n    {\n        "name" "Rex"\n    }\n]' },
		});
		const save = screen.getByRole('button', { name: /Save Changes/i });
		expect(save.hasAttribute('disabled')).toBe(false);

		fireEvent.click(save);

		expect(mutate).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(
			"This record isn't valid",
			{ description: expect.stringContaining('Line 3') },
		);
	});

	// The one gate left on this button, and the sample record on screen explains it: there is
	// nothing to insert until the user edits it.
	it('disables Save only until the sample record is edited', () => {
		renderModal();

		expect(screen.getByRole('button', { name: /Save Changes/i }).hasAttribute('disabled')).toBe(true);

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"name":"Rex"}' } });

		expect(screen.getByRole('button', { name: /Save Changes/i }).hasAttribute('disabled')).toBe(false);
	});

	describe('values JSON cannot carry', () => {
		const typedTable = {
			...instanceTable,
			attributes: [
				{ attribute: 'id', type: 'ID', is_primary_key: true },
				{ attribute: 'born', type: 'Date' },
				{ attribute: 'chip', type: 'BigInt' },
				{ attribute: 'photo', type: 'Bytes' },
				{ attribute: 'notes', type: 'Blob' },
			],
		} as unknown as InstanceTable;
		const save = () => fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
		const edit = (value: string) => fireEvent.change(screen.getByTestId('editor'), { target: { value } });

		it('inserts a literal Date, Map, binary value and BigInt as those types, over CBOR', () => {
			renderModal();
			edit(
				'{"born": new Date("2020-01-02T03:04:05.000Z"), "tags": new Map([["a", 1]]), "raw": Uint8Array.fromHex("0aff"), "big": 9007199254740993n}',
			);
			save();

			expect(toast.error).not.toHaveBeenCalled();
			const { records, encoding } = mutate.mock.calls[0][0];
			expect(encoding).toBe('cbor');
			expect(records[0].born).toEqual(new Date('2020-01-02T03:04:05.000Z'));
			expect(records[0].tags).toEqual(new Map([['a', 1]]));
			expect(Array.from(records[0].raw as Uint8Array)).toEqual([0x0a, 0xff]);
			expect(records[0].big).toBe(9007199254740993n);
		});

		it('fills the sample with the types themselves on a direct connection', () => {
			renderModal({ instanceTable: typedTable });
			const sample = (screen.getByTestId('editor') as HTMLTextAreaElement).value;

			expect(sample).toMatch(/"born": new Date\("\d{4}-\d\d-\d\dT[^"]+Z"\)/);
			expect(sample).toContain('"chip": 0n');
			expect(sample).toContain('"photo": Uint8Array.fromHex("")');
			expect(sample).toContain('"notes": null');
			expect(screen.getByText(/Write a Date, Map, binary value or BigInt/)).toBeTruthy();
		});

		it('fills the sample with JSON Harper coerces, and refuses literal types, through the proxy', () => {
			client.defaults.baseURL = PROXIED_URL;
			renderModal({ instanceTable: typedTable });
			const sample = JSON.parse((screen.getByTestId('editor') as HTMLTextAreaElement).value);

			expect(sample).toMatchObject({ chip: 0, photo: null, notes: null });
			expect(new Date(sample.born).toISOString()).toBe(sample.born);
			expect(screen.queryByText(/Write a Date, Map, binary value or BigInt/)).toBeNull();

			edit('[{"name": "Rex"}, {"name": "Fido", "born": new Date("2020-01-02T03:04:05.000Z")}]');
			save();

			expect(mutate).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledWith("born can't be saved over this connection", expect.anything());
		});

		it('inserts JSON as JSON through the proxy', () => {
			client.defaults.baseURL = PROXIED_URL;
			renderModal();
			edit('{"name": "Rex"}');
			save();

			expect(toast.error).not.toHaveBeenCalled();
			expect(mutate.mock.calls[0][0]).toMatchObject({ records: [{ name: 'Rex' }], encoding: 'json' });
		});

		it('refuses binary in a Blob attribute, which Studio could only label as text', () => {
			renderModal({ instanceTable: typedTable });
			edit('{"notes": Uint8Array.fromHex("0aff")}');
			save();

			expect(mutate).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledWith("notes can't take binary here", expect.anything());
		});

		it("doesn't read back a record that sets a Blob, which the read can't compare", () => {
			renderModal({ instanceTable: typedTable });
			edit('[{"id": "a", "name": "Rex"}]');
			save();
			edit('[{"id": "b", "notes": "hello"}]');
			save();

			expect(mutate.mock.calls[0][0].readBack).toBeTypeOf('function');
			expect(mutate.mock.calls[1][0].readBack).toBeUndefined();
		});

		it('inserts text into a Blob attribute', () => {
			renderModal({ instanceTable: typedTable });
			edit('{"notes": "hello", "photo": Uint8Array.fromHex("0aff")}');
			save();

			expect(toast.error).not.toHaveBeenCalled();
			expect(mutate.mock.calls[0][0].records[0].notes).toBe('hello');
		});
	});
});
