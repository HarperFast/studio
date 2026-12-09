/**
 * @vitest-environment jsdom
 */
import { EditTableRowModal } from '@/features/instance/databases/modals/EditTableRowModal';
import { RECORD_LITERAL_LANGUAGE_ID } from '@/lib/monaco/recordLiteralLanguage';
import { MAX_WORKER_MODEL_CHARS } from '@/lib/monaco/workerLimits';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Monaco can't load in jsdom; stub the editor with a <textarea> that exposes the value and
// language it was given, is read-only when told, and forwards edits through `onChange` so a
// test can drive typing/pasting.
//
// The stub also reproduces the two @monaco-editor/react behaviours this modal has to survive,
// because both of them have caused bugs here:
//   - a `value` pushed into a READ-ONLY editor goes in with `setValue`, which fires `onChange`
//     exactly like a keystroke (the writable path suppresses the event; that one does not), and
//   - the change subscription is refreshed in an effect declared AFTER the one that pushes the
//     value, so that programmatic change is reported through the PREVIOUS render's handler.
vi.mock('@/lib/monaco/MonacoEditor', () => ({
	Editor: (
		{ value, language, options, onChange }: {
			value?: string;
			language?: string;
			options?: { readOnly?: boolean };
			onChange?: (value: string | undefined) => void;
		},
	) => {
		const subscribed = useRef(onChange);
		const shown = useRef(value);
		// The editor owns its buffer, as Monaco does — a typed edit survives re-renders, and the
		// `value` prop is *pushed* into it rather than driving it every render. Without this the
		// stub could never hold text that differs from the prop, which is the state every
		// unsaved-draft case in this file is about.
		const [buffer, setBuffer] = useState(value ?? '');
		useEffect(() => {
			if (shown.current === value) {
				return;
			}
			const pushedIntoReadOnlyEditor = Boolean(options?.readOnly);
			shown.current = value;
			setBuffer(value ?? '');
			if (pushedIntoReadOnlyEditor) {
				subscribed.current?.(value ?? '');
			}
		}, [value, options?.readOnly]);
		useEffect(() => {
			subscribed.current = onChange;
		});
		return (
			<textarea
				data-testid="editor"
				data-language={language}
				data-readonly={String(Boolean(options?.readOnly))}
				readOnly={Boolean(options?.readOnly)}
				value={buffer}
				onChange={event => {
					setBuffer(event.target.value);
					onChange?.(event.target.value);
				}}
			/>
		);
	},
}));
vi.mock('@/hooks/useMonacoTheme', () => ({ useMonacoTheme: () => 'light' }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), loading: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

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
});

const noop = () => {};
const row = { name: 'Ada Lovelace', city: 'London', id: 'abc-123' };

function modal(overrides: Record<string, unknown> = {}) {
	const props = {
		canEditRecords: true,
		canDeleteRecords: true,
		canReplaceRecords: true,
		setIsModalOpen: noop,
		isModalOpen: true,
		primaryKey: 'email',
		syntheticAttributes: [],
		data: [row],
		onSaveChanges: noop,
		onReplaceRecord: noop,
		onDeleteRecord: noop,
		isUpdateTableRecordsPending: false,
		isDeleteTableRecordsPending: false,
		encoding: 'cbor' as const,
		...overrides,
	};
	return <EditTableRowModal {...props} />;
}

function renderModal(overrides: Record<string, unknown> = {}) {
	return render(modal(overrides));
}

function saveButton() {
	return screen.getByRole('button', { name: /Save Changes/i });
}

/** Renders the modal on a row addressable by its primary key, which is what the removal check
 * needs: an edit is only recognised as the same record when its primary-key value matches. */
function renderAddressableModal(overrides: Record<string, unknown> = {}) {
	return renderModal({ primaryKey: 'id', ...overrides });
}

function edit(json: string) {
	fireEvent.change(screen.getByTestId('editor'), { target: { value: json } });
}

describe('EditTableRowModal', () => {
	it('warns, goes read-only, and hides write actions when the primary key is missing', () => {
		renderModal({ missingPrimaryKey: true });

		expect(screen.getByText('This record has no primary key value')).toBeTruthy();
		expect(screen.queryByText(/It may have been deleted/)).toBeNull();
		// The banner names the missing primary-key attribute.
		expect(screen.getByText('email')).toBeTruthy();
		expect(screen.getByRole('heading').textContent).toContain('View');
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		// No way to save or delete a row that can't be addressed.
		expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
		expect(screen.queryByRole('button', { name: /Delete Record/i })).toBeNull();
	});

	it("warns and hides write actions when the record can't be loaded by its primary key", () => {
		renderModal({ recordUnavailable: true });

		expect(screen.getByText("This record couldn't be loaded")).toBeTruthy();
		expect(screen.getByText(/It may have been deleted since the table loaded/)).toBeTruthy();
		expect(screen.getByText('email')).toBeTruthy();
		expect(screen.getByRole('heading').textContent).toContain('View');
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
		expect(screen.queryByRole('button', { name: /Delete Record/i })).toBeNull();
	});

	it('says why the record failed to load, rather than that nothing is stored under its key', () => {
		renderModal({ recordReadError: "Harper didn't answer in CBOR, so the record's types couldn't be read" });

		expect(screen.getByText("This record couldn't be loaded")).toBeTruthy();
		expect(screen.getByText(/didn't answer in CBOR/)).toBeTruthy();
		expect(screen.queryByText(/Nothing is stored under/)).toBeNull();
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
		expect(screen.queryByRole('button', { name: /Delete Record/i })).toBeNull();
	});

	it('holds a record that is being reloaded read-only until the reloaded record arrives', () => {
		const { rerender } = renderAddressableModal({ reloadPending: true });

		expect(screen.getByText("A cache action on this record hasn't finished")).toBeTruthy();
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: /Delete Record/i }) as HTMLButtonElement).disabled).toBe(true);

		rerender(modal({ primaryKey: 'id', data: [{ ...row, city: 'Paris' }] }));

		expect(screen.queryByText("A cache action on this record hasn't finished")).toBeNull();
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('false');
		expect(screen.queryByText('This record changed while you were editing it')).toBeNull();
	});

	it('holds a record whose cache action went unanswered read-only until the user reloads it', () => {
		const onReload = vi.fn();
		renderAddressableModal({ reloadUnconfirmed: true, onReload });

		expect(screen.getByText("Harper didn't confirm the cache action on this record")).toBeTruthy();
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: /Delete Record/i }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: /Reload Record/i }));
		expect(onReload).toHaveBeenCalledTimes(1);
	});

	it('shows a row whose key the grid may have rounded read-only, with its own explanation', () => {
		renderModal({ keyTooLarge: true });

		expect(screen.getByText("This record's key is too large to look up")).toBeTruthy();
		expect(screen.queryByText("This record couldn't be loaded")).toBeNull();
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
		expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
		expect(screen.queryByRole('button', { name: /Delete Record/i })).toBeNull();
	});

	it('does not throw when Delete Record is clicked before the record has loaded', () => {
		// The parent passes `data={searchByIdData?.data}`, which is undefined while the
		// record fetch is in flight — but the Delete Record button renders regardless. Clicking
		// it then used to do an unguarded `data[0]` and throw an unhandled
		// "Cannot read properties of undefined (reading '0')" (RUM, browse table view).
		const onDeleteRecord = vi.fn();
		renderModal({ data: undefined, onDeleteRecord });

		const deleteButton = screen.getByRole('button', { name: /Delete Record/i });
		expect(() => fireEvent.click(deleteButton)).not.toThrow();
		// Nothing to delete without a loaded record, so the delete is a no-op.
		expect(onDeleteRecord).not.toHaveBeenCalled();
	});

	it('lets a normal row be edited and deleted', () => {
		renderModal();

		expect(screen.queryByText('This record has no primary key value')).toBeNull();
		expect(screen.getByRole('heading').textContent).toContain('Edit');
		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('false');
		expect(screen.getByRole('button', { name: /Save Changes/i })).toBeTruthy();
		expect(screen.getByRole('button', { name: /Delete Record/i })).toBeTruthy();
	});

	it('offers Find Similar only when the parent has a vector to search by', () => {
		const onFindSimilar = vi.fn();
		const { rerender } = renderModal();
		expect(screen.queryByRole('button', { name: /Find Similar/i })).toBeNull();
		rerender(modal({ onFindSimilar }));
		fireEvent.click(screen.getByRole('button', { name: /Find Similar/i }));
		expect(onFindSimilar).toHaveBeenCalledOnce();
	});

	it.each([
		['a save', { isUpdateTableRecordsPending: true }],
		['a delete', { isDeleteTableRecordsPending: true }],
	])('disables Find Similar while %s is in flight', (_, pending) => {
		renderModal({ onFindSimilar: vi.fn(), ...pending });
		expect((screen.getByRole('button', { name: /Find Similar/i }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('shows a vector on one line rather than one number per line', () => {
		renderAddressableModal({ data: [{ id: 'a', embedding: [0.25, -1.5e-7, 3] }] });
		expect((screen.getByTestId('editor') as HTMLTextAreaElement).value).toContain('"embedding": [0.25, -1.5e-7, 3]');
	});

	it('edits with the worker-free record literal language, so no language worker can OOM', () => {
		renderModal();
		expect(screen.getByTestId('editor').getAttribute('data-language')).toBe(RECORD_LITERAL_LANGUAGE_ID);
	});

	it('saves the parsed record when the edited JSON is valid', () => {
		const onSaveChanges = vi.fn();
		renderModal({ onSaveChanges });

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '[{"name":"Grace"}]' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(onSaveChanges).toHaveBeenCalledWith([{ name: 'Grace' }]);
		expect(toast.error).not.toHaveBeenCalled();
	});

	// `update` only takes a list of records, and the editor opens on an array of one — but an edit
	// that drops the brackets still means that record, so it must not go out as a bare object.
	it('saves a de-bracketed record as the one-record list the operation expects', () => {
		const onSaveChanges = vi.fn();
		renderModal({ onSaveChanges });

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '{"name":"Grace"}' } });
		fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

		expect(onSaveChanges).toHaveBeenCalledWith([{ name: 'Grace' }]);
	});

	// Regression for the large-paste path: nothing validates the buffer as it is typed, so a
	// malformed oversized paste reaches Save — which must catch it and surface a toast rather than
	// throw an uncaught SyntaxError.
	it('shows an error and does not save an oversized, malformed record', () => {
		const onSaveChanges = vi.fn();
		renderModal({ onSaveChanges });

		const oversizedMalformed = `[{"blob":"${'x'.repeat(MAX_WORKER_MODEL_CHARS)}`; // unterminated
		fireEvent.change(screen.getByTestId('editor'), { target: { value: oversizedMalformed } });
		fireEvent.click(saveButton());

		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	// Regression for #1600: Save used to be gated on a validity flag, so a malformed edit left a
	// dead button and — since the worker-free language draws no squiggles — nothing said why.
	it('keeps Save clickable on a malformed record and reports where the syntax breaks', () => {
		const onSaveChanges = vi.fn();
		renderModal({ onSaveChanges });

		fireEvent.change(screen.getByTestId('editor'), {
			target: { value: '[\n    {\n        "name" "Grace"\n    }\n]' },
		});

		expect(saveButton().hasAttribute('disabled')).toBe(false);

		fireEvent.click(saveButton());

		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(
			"This record isn't valid",
			{ description: expect.stringContaining('Line 3') },
		);
	});

	// The reported symptom: the flag lived outside the dialog's contents, so an abandoned malformed
	// draft kept Save disabled after the modal was closed and re-opened on the same row — with the
	// stored record, which looks perfectly valid, back on screen.
	it('does not carry an abandoned draft into the next open of the same row', () => {
		const onSaveChanges = vi.fn();
		const setIsModalOpen = vi.fn();
		const { rerender } = renderModal({ onSaveChanges, setIsModalOpen });

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '[{"name": "Grace' } }); // unterminated
		rerender(modal({ onSaveChanges, setIsModalOpen, isModalOpen: false }));
		rerender(modal({ onSaveChanges, setIsModalOpen }));

		expect(saveButton().hasAttribute('disabled')).toBe(false);
		// The draft went with the dialog, so Save has nothing of the user's to persist.
		fireEvent.click(saveButton());
		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(setIsModalOpen).toHaveBeenCalledWith(false);
	});

	// The modal instance is reused across rows; opening a different record must not carry the
	// previous row's draft (which would otherwise be saved for the new row).
	it('resets the draft when a different record is opened', () => {
		const onSaveChanges = vi.fn();
		const setIsModalOpen = vi.fn();
		const { rerender } = renderAddressableModal({ onSaveChanges, setIsModalOpen, data: [{ id: 'a', name: 'A' }] });

		// Edit the first row, then open a different row without touching it.
		fireEvent.change(screen.getByTestId('editor'), { target: { value: '[{"name":"edited A"}]' } });
		rerender(modal({ primaryKey: 'id', onSaveChanges, setIsModalOpen, data: [{ id: 'b', name: 'B' }] }));
		fireEvent.click(saveButton());

		// The stale "edited A" draft was discarded, so Save just closes rather than persisting it.
		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(setIsModalOpen).toHaveBeenCalledWith(false);
	});

	it('explains a failed lookup as one, with a reload, not as a record missing under its key', () => {
		const onReload = vi.fn();
		renderAddressableModal({ recordReadError: 'Request failed with status 502', onReload });

		expect(screen.queryByText("This record couldn't be loaded")).not.toBeNull();
		expect(screen.queryByText('Request failed with status 502')).not.toBeNull();
		expect(screen.queryByText(/recreate the table/)).toBeNull();
		expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /Reload Record/i }));
		expect(onReload).toHaveBeenCalledTimes(1);
	});

	// A refetch under an open editor -- a cache action, focus, another writer -- used to replace the draft with the
	// stored record. The draft is the user's, so it stays, and Save waits for them to choose between the two.
	describe('when the open record changes while a draft is unsaved', () => {
		const draft = '[{"id":"a","name":"edited A"}]';
		const changed = [{ id: 'a', name: 'A (changed elsewhere)' }];
		const keepButton = () => screen.getByRole('button', { name: 'Keep My Changes' });
		const reloadButton = () => screen.getByRole('button', { name: /Reload Record/i });
		const warning = () => screen.queryByText('This record changed while you were editing it');

		it('keeps the draft in the editor and holds Save', () => {
			const onSaveChanges = vi.fn();
			const { rerender } = renderAddressableModal({ onSaveChanges, data: [{ id: 'a', name: 'A' }] });

			edit(draft);
			rerender(modal({ primaryKey: 'id', onSaveChanges, data: changed }));

			expect(warning()).not.toBeNull();
			expect((screen.getByTestId('editor') as HTMLTextAreaElement).value).toBe(draft);
			expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
			// Typing more doesn't answer the question.
			edit('[{"id":"a","name":"edited A again"}]');
			expect(warning()).not.toBeNull();
			expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
		});

		it('saves the draft once the user keeps it', () => {
			const onSaveChanges = vi.fn();
			const { rerender } = renderAddressableModal({ onSaveChanges, data: [{ id: 'a', name: 'A' }] });

			edit(draft);
			rerender(modal({ primaryKey: 'id', onSaveChanges, data: changed }));
			fireEvent.click(keepButton());
			fireEvent.click(saveButton());

			expect(warning()).toBeNull();
			expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'a', name: 'edited A' }]);
		});

		it('shows the stored record and drops the draft on Reload', () => {
			const onSaveChanges = vi.fn();
			const setIsModalOpen = vi.fn();
			const { rerender } = renderAddressableModal({ onSaveChanges, setIsModalOpen, data: [{ id: 'a', name: 'A' }] });

			edit(draft);
			rerender(modal({ primaryKey: 'id', onSaveChanges, setIsModalOpen, data: changed }));
			fireEvent.click(reloadButton());

			expect(warning()).toBeNull();
			expect(JSON.parse((screen.getByTestId('editor') as HTMLTextAreaElement).value)).toEqual(changed);
			fireEvent.click(saveButton());
			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(setIsModalOpen).toHaveBeenCalledWith(false);
		});

		it('leaves the question to the cache-action alert while the record waits on a reread', () => {
			const { rerender } = renderAddressableModal({ data: [{ id: 'a', name: 'A' }] });

			edit(draft);
			rerender(modal({ primaryKey: 'id', data: changed, reloadUnconfirmed: true }));

			expect(warning()).toBeNull();
			expect(screen.queryByText("Harper didn't confirm the cache action on this record")).not.toBeNull();
		});

		it('stops warning when the stored record is back to the one the draft was typed over', () => {
			const original = [{ id: 'a', name: 'A' }];
			const { rerender } = renderAddressableModal({ data: original });

			edit(draft);
			rerender(modal({ primaryKey: 'id', data: changed }));
			rerender(modal({ primaryKey: 'id', data: [...original] }));

			expect(warning()).toBeNull();
			expect((screen.getByTestId('editor') as HTMLTextAreaElement).value).toBe(draft);
			expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
		});
	});

	it('explains an emptied editor rather than closing as if there were nothing to save', () => {
		const onSaveChanges = vi.fn();
		const setIsModalOpen = vi.fn();
		renderModal({ onSaveChanges, setIsModalOpen });

		fireEvent.change(screen.getByTestId('editor'), { target: { value: '' } });
		fireEvent.click(saveButton());

		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(setIsModalOpen).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	// #1643: `update` merges what it is sent onto the stored record, so a deleted attribute used to
	// come back on the next read while the editor claimed the save had worked. Removing one needs
	// `put`, which replaces the record — so the modal routes those saves there instead.
	describe('an edit that removes an attribute', () => {
		it('replaces the record instead of sending an update that would keep the attribute', () => {
			const onSaveChanges = vi.fn();
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onSaveChanges, onReplaceRecord });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).toHaveBeenCalledWith([{ name: 'Ada Lovelace', id: 'abc-123' }]);
			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(toast.error).not.toHaveBeenCalled();
		});

		// No confirmation any more: a `put` is one atomic write that keeps `__createdtime__`, so there
		// is nothing left to warn about. The earlier delete-then-insert needed the prompt because it
		// could leave the record deleted.
		it('refuses over JSON, whose copy of the record may already have lost types it would write back', () => {
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onReplaceRecord, encoding: 'json' });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledWith("Attributes can't be removed over this connection", expect.anything());
		});

		it('saves without asking for confirmation', () => {
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onReplaceRecord });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).toHaveBeenCalledTimes(1);
			expect(screen.queryByRole('alertdialog')).toBeNull();
		});

		// The gate: `put` arrived in Harper 5.3.0, so on an older instance the removal is impossible
		// rather than merely awkward. Refusing with an explanation beats sending an `update` that
		// would report success and silently keep the attribute — the original bug.
		it('refuses and explains when the instance predates the put operation', () => {
			const onSaveChanges = vi.fn();
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onSaveChanges, onReplaceRecord, canReplaceRecords: false });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledTimes(1);
		});

		// A replace is last-writer-wins over the whole record, so it must never reach a record the
		// user only lightly touched. The editor's JSON is free text, so a pasted batch can mix the
		// two — one removal used to send every record in it through `put`.
		it('refuses a batch where only some records drop an attribute', () => {
			const onSaveChanges = vi.fn();
			const onReplaceRecord = vi.fn();
			renderAddressableModal({
				onSaveChanges,
				onReplaceRecord,
				data: [row, { id: 'def-456', name: 'Grace Hopper', rank: 'Rear Admiral' }],
			});

			// First record drops `city`; second only changes a value.
			edit('[{"name":"Ada Lovelace","id":"abc-123"},{"id":"def-456","name":"Grace","rank":"Admiral"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledTimes(1);
		});

		// Every record being a deliberate rewrite is safe: there is no untouched record to clobber.
		it('replaces a batch where every record drops an attribute', () => {
			const onReplaceRecord = vi.fn();
			renderAddressableModal({
				onReplaceRecord,
				data: [row, { id: 'def-456', name: 'Grace Hopper', rank: 'Rear Admiral' }],
			});

			edit('[{"name":"Ada Lovelace","id":"abc-123"},{"id":"def-456","name":"Grace Hopper"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).toHaveBeenCalledTimes(1);
			expect(toast.error).not.toHaveBeenCalled();
		});

		// `put` needs insert as well as update, so an update-only role would get a 403. Telling that
		// user to upgrade their instance sends them somewhere that cannot help.
		it('explains a permission block differently from a version block', () => {
			renderAddressableModal({ canReplaceRecords: false, replaceBlockedReason: 'permission' });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/permission/i);
		});

		it('names the release only when the version is genuinely too old', () => {
			renderAddressableModal({ canReplaceRecords: false, replaceBlockedReason: 'version' });

			edit('[{"name":"Ada Lovelace","id":"abc-123"}]');
			fireEvent.click(saveButton());

			expect((vi.mocked(toast.error).mock.calls[0][1] as { description: string }).description)
				.toMatch(/5\.3\.0/);
		});
	});

	// The primary key identifies the record, so editing it isn't an edit to that record: `update`
	// either skips it silently (reported as success — the #1643 failure again) or, if the new key
	// exists, patches a record the user never opened.
	describe('an edit that changes the primary key', () => {
		it('refuses a save that deleted the primary key', () => {
			const onSaveChanges = vi.fn();
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onSaveChanges, onReplaceRecord });

			edit('[{"name":"Ada Lovelace","city":"London"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/is missing from the save/i);
		});

		it('refuses a save that changed the primary key to another value', () => {
			const onSaveChanges = vi.fn();
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onSaveChanges, onReplaceRecord });

			edit('[{"id":"def-456","name":"Ada Lovelace","city":"London"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/is missing from the save/i);
		});

		// Checked ahead of the removal routing, so a payload that does both is refused for the key
		// rather than replacing a record under a key the user never opened.
		it('refuses a key change even when the edit also removes an attribute', () => {
			const onReplaceRecord = vi.fn();
			renderAddressableModal({ onReplaceRecord });

			edit('[{"id":"def-456","name":"Ada Lovelace"}]');
			fireEvent.click(saveButton());

			expect(onReplaceRecord).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledTimes(1);
		});

		// Regression: the check is keyed on the LOADED keys, so a stored row with no primary-key value
		// (#1199) can't refuse the whole batch. An earlier rule flagged every keyless edited record and
		// blocked this valid edit.
		it('still saves when a co-loaded record has no primary-key value', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({
				onSaveChanges,
				data: [row, { name: 'keyless row' }],
			});

			edit('[{"id":"abc-123","name":"Ada L","city":"Paris"},{"name":"keyless row"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).toHaveBeenCalledTimes(1);
			expect(toast.error).not.toHaveBeenCalled();
		});

		it('refuses an added record naming a key the editor never loaded', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ onSaveChanges });

			edit('[{"id":"abc-123","name":"Ada Lovelace","city":"London"},{"id":"def-456","name":"Grace"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/didn't load/i);
		});

		it('refuses a pasted record that has no primary key at all', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ onSaveChanges });

			edit('[{"id":"abc-123","name":"Ada Lovelace","city":"London"},{"name":"brand new"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/adds a record with no id/i);
		});

		it('still saves an ordinary edit that leaves the primary key alone', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ onSaveChanges });

			edit('[{"id":"abc-123","name":"Ada L","city":"Paris"}]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).toHaveBeenCalledTimes(1);
			expect(toast.error).not.toHaveBeenCalled();
		});
	});

	// The differ indexes edited records by primary key, which would throw on a null element. It
	// never sees one: the shared parser rejects a non-object entry first. Pinned because the crash
	// would be an unhandled TypeError in a click handler, not a toast.
	it('rejects an array containing a non-object before routing the save', () => {
		const onSaveChanges = vi.fn();
		const onReplaceRecord = vi.fn();
		renderAddressableModal({ onSaveChanges, onReplaceRecord });

		edit('[null]');
		fireEvent.click(saveButton());

		expect(onSaveChanges).not.toHaveBeenCalled();
		expect(onReplaceRecord).not.toHaveBeenCalled();
		expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/isn't valid/i);
	});

	// Delete and Save are cross-disabled in both directions. A delete that landed while a `put` was
	// still in flight would be undone by the replace re-creating the record, so neither action may
	// start while the other is going.
	it('disables Delete Record while a save is in flight', () => {
		renderModal({ isUpdateTableRecordsPending: true });

		expect(screen.getByRole('button', { name: /Delete Record/i }).hasAttribute('disabled')).toBe(true);
	});

	it.each([
		['a save', { isUpdateTableRecordsPending: true }],
		['a delete', { isDeleteTableRecordsPending: true }],
	])('locks the editor while %s is in flight, since settling closes the dialog', (_, pending) => {
		renderAddressableModal({ data: [{ id: 'abc-123', name: 'Ada' }], ...pending });

		expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
	});

	it('disables Save Changes while a delete is in flight', () => {
		renderModal({ isDeleteTableRecordsPending: true });

		expect(saveButton().hasAttribute('disabled')).toBe(true);
	});

	// The editor is opened from the grid's page of records, so it can also step through them. The
	// parent owns where the record sits and what the neighbours are; the modal owns the draft, which
	// is why the step goes through it rather than straight to the parent.
	describe('stepping through the result set', () => {
		const navigation = (overrides: Record<string, unknown> = {}) => ({
			position: 21,
			total: 1234,
			hasPrevious: true,
			hasNext: true,
			onPrevious: noop,
			onNext: noop,
			...overrides,
		});
		const previousButton = () => screen.getByRole('button', { name: 'Previous record' });
		const nextButton = () => screen.getByRole('button', { name: 'Next record' });
		const discardQuestion = () => screen.queryByRole('alertdialog', { name: 'Discard your unsaved changes?' });

		it('has no navigation when the caller has no result set to step through', () => {
			renderModal();

			expect(screen.queryByRole('button', { name: 'Next record' })).toBeNull();
		});

		it('says where the record sits in the result set', () => {
			renderModal({ recordNavigation: navigation() });

			expect(screen.getByText(/^Record 21 of 1,234$/)).toBeTruthy();
		});

		it('marks an estimated total as an estimate rather than stating it', () => {
			renderModal({ recordNavigation: navigation({ isTotalEstimated: true }) });

			expect(screen.getByText(/^Record 21 of ~1,234$/)).toBeTruthy();
		});

		// A filtered list is only ever counted by the whole table's count, so there is no honest
		// total to show — the position still is one.
		it('shows the position alone when the size of the result set is unknown', () => {
			renderModal({ recordNavigation: navigation({ total: undefined }) });

			expect(screen.getByText(/^Record 21$/)).toBeTruthy();
		});

		it('steps to the neighbouring records', () => {
			const onPrevious = vi.fn();
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onPrevious, onNext }) });

			fireEvent.click(previousButton());
			fireEvent.click(nextButton());

			expect(onPrevious).toHaveBeenCalledTimes(1);
			expect(onNext).toHaveBeenCalledTimes(1);
		});

		it.each(
			[
				['ArrowLeft', 'previous'],
				['ArrowUp', 'previous'],
				['ArrowRight', 'next'],
				['ArrowDown', 'next'],
			] as const,
		)('%s steps to the %s record outside the editor', (key, direction) => {
			const onPrevious = vi.fn();
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onPrevious, onNext }) });

			fireEvent.keyDown(screen.getByRole('dialog'), { key });

			expect(onPrevious).toHaveBeenCalledTimes(direction === 'previous' ? 1 : 0);
			expect(onNext).toHaveBeenCalledTimes(direction === 'next' ? 1 : 0);
		});

		it('leaves arrow keys to the editor while it is focused', () => {
			const onPrevious = vi.fn();
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onPrevious, onNext }) });

			fireEvent.keyDown(screen.getByTestId('editor'), { key: 'ArrowRight' });

			expect(onPrevious).not.toHaveBeenCalled();
			expect(onNext).not.toHaveBeenCalled();
		});

		it('offers no step past either end of the result set', () => {
			const onPrevious = vi.fn();
			const onNext = vi.fn();
			renderModal({
				recordNavigation: navigation({ hasPrevious: false, hasNext: false, onPrevious, onNext }),
			});

			expect(previousButton().hasAttribute('disabled')).toBe(true);
			expect(nextButton().hasAttribute('disabled')).toBe(true);
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' });
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
			expect(onPrevious).not.toHaveBeenCalled();
			expect(onNext).not.toHaveBeenCalled();
		});

		// Leaving mid-write would leave the user watching a record that isn't the one being written.
		it('waits out a save before stepping away', () => {
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }), isUpdateTableRecordsPending: true });

			expect(nextButton().hasAttribute('disabled')).toBe(true);
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
			expect(onNext).not.toHaveBeenCalled();
		});

		it('waits out a delete before stepping away', () => {
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }), isDeleteTableRecordsPending: true });

			expect(nextButton().hasAttribute('disabled')).toBe(true);
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
			expect(onNext).not.toHaveBeenCalled();
		});

		// The next record replaces the editor's contents, so an unsaved draft would go with it —
		// silently, the way Escape used to before it was blocked for the same reason.
		it('asks before a step discards unsaved edits, and stays put when refused', () => {
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }) });

			edit('[{"name":"Grace"}]');
			fireEvent.click(nextButton());
			expect(discardQuestion()).not.toBeNull();
			fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));

			expect(discardQuestion()).toBeNull();
			expect(onNext).not.toHaveBeenCalled();
			expect((screen.getByTestId('editor') as HTMLTextAreaElement).value).toBe('[{"name":"Grace"}]');
		});

		it('steps once the discard is confirmed', () => {
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }) });

			edit('[{"name":"Grace"}]');
			fireEvent.click(nextButton());
			fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));

			expect(onNext).toHaveBeenCalledTimes(1);
			expect(discardQuestion()).toBeNull();
		});

		it('asks once for the arrow keys too, and Escape answers no without closing the editor', () => {
			const onNext = vi.fn();
			const setIsModalOpen = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }), setIsModalOpen });

			edit('[{"name":"Grace"}]');
			fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
			const question = discardQuestion()!;
			// The question's own keys stay with it rather than stepping the record behind it.
			fireEvent.keyDown(question, { key: 'ArrowRight' });
			fireEvent.keyDown(question, { key: 'Escape' });

			expect(discardQuestion()).toBeNull();
			expect(onNext).not.toHaveBeenCalled();
			expect(setIsModalOpen).not.toHaveBeenCalled();
		});

		// A refetch of the record keeps the draft the question is about, so the question stands. A Reload drops that
		// draft, and a yes must not step on the strength of edits that are already gone.
		it('keeps the question through a refetch, and drops it with the draft', () => {
			const onNext = vi.fn();
			const recordNavigation = navigation({ onNext });
			const { rerender } = renderAddressableModal({ recordNavigation, data: [{ id: 'a', name: 'A' }] });

			edit('[{"id":"a","name":"edited A"}]');
			fireEvent.click(nextButton());
			expect(discardQuestion()).not.toBeNull();
			rerender(modal({ primaryKey: 'id', recordNavigation, data: [{ id: 'a', name: 'A, saved elsewhere' }] }));
			expect(discardQuestion()).not.toBeNull();

			fireEvent.click(screen.getByRole('button', { name: /Reload Record/i }));
			expect(discardQuestion()).toBeNull();
			// Edits typed after that are a new draft, which the old question never asked about.
			edit('[{"id":"a","name":"edited again"}]');
			expect(discardQuestion()).toBeNull();
			expect(onNext).not.toHaveBeenCalled();
		});

		it('does not ask when there is nothing to discard', () => {
			const onNext = vi.fn();
			renderModal({ recordNavigation: navigation({ onNext }) });

			fireEvent.click(nextButton());

			expect(discardQuestion()).toBeNull();
			expect(onNext).toHaveBeenCalledTimes(1);
		});

		// The record arriving after a step is a different record, not this one changing underfoot —
		// the warning for that would be describing something that never happened.
		it('does not warn about a changed record when the user stepped to another one', () => {
			const recordNavigation = navigation();
			const { rerender } = renderModal({ recordNavigation, data: [{ id: 'a', name: 'A' }] });

			edit('[{"id":"a","name":"edited A"}]');
			fireEvent.click(nextButton());
			fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));
			rerender(modal({ recordNavigation, data: [{ id: 'b', name: 'B' }] }));

			expect(screen.queryByText('This record changed while you were editing it')).toBeNull();
		});
	});

	// Monaco is expensive to mount, so swapping it for the loading logo on every step made the whole
	// dialog flash. The logo belongs to the first record of an open dialog; after that the editor
	// stays put and empties while the next record is fetched.
	describe('while the next record loads', () => {
		const loadingLogo = () => screen.queryByAltText('HDB Dog Logo Loading');

		it('shows the loading logo before the first record arrives', () => {
			renderModal({ data: undefined });

			expect(loadingLogo()).toBeTruthy();
			expect(screen.queryByTestId('editor')).toBeNull();
		});

		it('keeps the editor mounted and empties it once a record has been shown', () => {
			const { rerender } = renderModal();

			rerender(modal({ data: undefined }));

			expect(loadingLogo()).toBeNull();
			const editor = screen.getByTestId('editor') as HTMLTextAreaElement;
			expect(editor.value).toBe('');
			// Nothing typed into an empty buffer could survive the record that is about to replace it.
			expect(editor.getAttribute('data-readonly')).toBe('true');
		});

		it('puts the loaded record back in the same editor', () => {
			const { rerender } = renderModal();

			rerender(modal({ data: undefined }));
			rerender(modal({ data: [{ id: 'b', name: 'B' }] }));

			const editor = screen.getByTestId('editor') as HTMLTextAreaElement;
			expect(editor.value).toContain('"name": "B"');
			expect(editor.getAttribute('data-readonly')).toBe('false');
		});

		// The logo is per open dialog, not per session: a fresh open with nothing loaded yet is the
		// first record again.
		it('shows the logo again the next time the dialog is opened', () => {
			const { rerender } = renderModal();

			rerender(modal({ isModalOpen: false }));
			rerender(modal({ data: undefined }));

			expect(loadingLogo()).toBeTruthy();
		});
	});

	// The stub above reports a programmatic value push the way the real editor does. None of it is
	// the user editing anything, so none of it may read as an unsaved edit.
	describe('a value the component pushed into the editor', () => {
		it('is not an unsaved edit when the editor is emptied for the next record', () => {
			const { rerender } = renderAddressableModal({ data: [{ id: 'a', name: 'A' }] });

			// Stepping: the editor empties and goes read-only, then the next record lands.
			rerender(modal({ primaryKey: 'id', data: undefined }));
			rerender(modal({ primaryKey: 'id', data: [{ id: 'b', name: 'B' }] }));

			expect(screen.queryByText('This record changed while you were editing it')).toBeNull();
			// Nothing of the user's is pending, so Save has nothing to send.
			const onSaveChanges = vi.fn();
			const setIsModalOpen = vi.fn();
			rerender(modal({ primaryKey: 'id', data: [{ id: 'b', name: 'B' }], onSaveChanges, setIsModalOpen }));
			fireEvent.click(saveButton());
			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(setIsModalOpen).toHaveBeenCalledWith(false);
		});

		// The phantom is transient — the arriving record resets the draft — so catch it in the window
		// it lives in: while the next record is still loading, there is nothing to discard, so a
		// further step must not stop to ask (Escape is refused on the same flag).
		it('leaves nothing to discard while the next record is still loading', () => {
			const onNext = vi.fn();
			const recordNavigation = {
				position: 1,
				total: 3,
				hasPrevious: true,
				hasNext: true,
				onPrevious: noop,
				onNext,
			};
			const { rerender } = renderAddressableModal({ recordNavigation, data: [{ id: 'a', name: 'A' }] });

			rerender(modal({ primaryKey: 'id', recordNavigation, data: undefined }));
			fireEvent.click(screen.getByRole('button', { name: 'Next record' }));

			expect(screen.queryByRole('alertdialog')).toBeNull();
			expect(onNext).toHaveBeenCalledTimes(1);
		});

		// The echo is recognised by "we just pushed this", not by "the text matches the record": a
		// user who undoes an edit back to the stored record types that text deliberately. Save then
		// has nothing to write, but the abandoned "Grace" edit must not go out either.
		it('does not swallow an edit that restores the stored record exactly', () => {
			const onSaveChanges = vi.fn();
			const setIsModalOpen = vi.fn();
			renderAddressableModal({ onSaveChanges, setIsModalOpen });
			const stored = (screen.getByTestId('editor') as HTMLTextAreaElement).value;

			edit('[{"id":"abc-123","name":"Grace"}]');
			edit(stored); // undone
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(toast.error).not.toHaveBeenCalled();
			expect(setIsModalOpen).toHaveBeenCalledWith(false);
		});

		it('is not an unsaved edit in a read-only editor', () => {
			const { rerender } = renderAddressableModal({ canEditRecords: false, data: [{ id: 'a', name: 'A' }] });

			rerender(modal({ primaryKey: 'id', canEditRecords: false, data: [{ id: 'a', name: 'A (changed)' }] }));
			rerender(modal({ primaryKey: 'id', canEditRecords: false, data: [{ id: 'b', name: 'B' }] }));

			expect(screen.queryByText('This record changed while you were editing it')).toBeNull();
		});
	});

	// The warning is about the STORED record moving under an open editor. Pointing the editor at a
	// different record is not that, whatever state the draft is in — it discards nothing that
	// belonged to the record arriving.
	it('does not warn about a changed record when the editor moved to a different one', () => {
		const { rerender } = renderAddressableModal({ data: [{ id: 'a', name: 'A' }] });

		edit('[{"id":"a","name":"edited A"}]');

		// Asserted in the loading window too: the warning used to appear here and then clear itself
		// when the record landed, which is a banner that flashes on every step rather than no banner.
		rerender(modal({ primaryKey: 'id', data: undefined }));
		expect(screen.queryByText('This record changed while you were editing it')).toBeNull();

		rerender(modal({ primaryKey: 'id', data: [{ id: 'b', name: 'B' }] }));
		expect(screen.queryByText('This record changed while you were editing it')).toBeNull();
	});

	// The editor hides `__createdtime__`/`__updatedtime__` and read-only synthetic attributes, so
	// their absence from the edited JSON must never read as the user having removed them.
	it('does not treat the attributes it hides from the editor as removed', () => {
		const onSaveChanges = vi.fn();
		const onReplaceRecord = vi.fn();
		renderAddressableModal({
			onSaveChanges,
			onReplaceRecord,
			data: [{ id: 'abc-123', name: 'Ada', owner: { id: 'o-1' }, __createdtime__: 1, __updatedtime__: 2 }],
			syntheticAttributes: ['owner'],
		});

		edit('[{"id":"abc-123","name":"Ada Lovelace"}]');
		fireEvent.click(saveButton());

		expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', name: 'Ada Lovelace' }]);
		expect(onReplaceRecord).not.toHaveBeenCalled();
	});

	describe('values JSON cannot carry', () => {
		const typed = {
			id: 'abc-123',
			name: 'Ada',
			when: new Date('2024-01-02T03:04:05.678Z'),
			lookup: new Map<unknown, unknown>([[1, 'one']]),
			hash: new Uint8Array([0xde, 0xad]),
			big: 2n ** 70n,
		};
		const editorText = () => (screen.getByTestId('editor') as HTMLTextAreaElement).value;
		const editText = (from: string, to: string) => {
			expect(editorText()).toContain(from);
			edit(editorText().replace(from, to));
		};

		it('shows each one in a form that reads back as the same value', () => {
			renderAddressableModal({ data: [typed], encoding: 'cbor' });

			expect(editorText()).toContain('"when": new Date("2024-01-02T03:04:05.678Z")');
			expect(editorText()).toContain('"lookup": new Map([\n');
			expect(editorText()).toContain('[1, "one"]');
			expect(editorText()).toContain('"hash": Uint8Array.fromHex("dead")');
			expect(editorText()).toContain('"big": 1180591620717411303424n');
		});

		it('sends only the attribute that changed, leaving the others as stored', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ data: [typed], encoding: 'cbor', onSaveChanges });

			editText('"name": "Ada"', '"name": "Ada Lovelace"');
			fireEvent.click(saveButton());

			expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', name: 'Ada Lovelace' }]);
		});

		it('saves an edited Map as a Map', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ data: [typed], encoding: 'cbor', onSaveChanges });

			editText('[1, "one"]', '[1, "uno"]');
			fireEvent.click(saveButton());

			expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', lookup: new Map([[1, 'uno']]) }]);
		});

		it('writes nothing for an edit that changes no value', () => {
			const onSaveChanges = vi.fn();
			const setIsModalOpen = vi.fn();
			renderAddressableModal({ data: [typed], encoding: 'cbor', onSaveChanges, setIsModalOpen });

			editText('Uint8Array.fromHex("dead")', 'new Uint8Array([222, 173])');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(setIsModalOpen).toHaveBeenCalledWith(false);
		});

		it('refuses a changed value that JSON would store as something else, when the write is JSON', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ data: [{ id: 'abc-123', name: 'Ada' }], encoding: 'json', onSaveChanges });

			editText('"name": "Ada"', '"name": "Ada",\n        "seen": new Date(0)');
			fireEvent.click(saveButton());

			expect(onSaveChanges).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledWith("seen can't be saved over this connection", expect.anything());
		});

		it('still saves a JSON value when the write is JSON', () => {
			const onSaveChanges = vi.fn();
			renderAddressableModal({ data: [{ id: 'abc-123', name: 'Ada' }], encoding: 'json', onSaveChanges });

			editText('"name": "Ada"', '"name": "Grace"');
			fireEvent.click(saveButton());

			expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', name: 'Grace' }]);
		});

		describe('a stored object or array over JSON', () => {
			const nested = { id: 'abc-123', name: 'Ada', settings: { label: 'home', theme: {} } };

			it('refuses an edit inside it, which would store the copy JSON already converted', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [nested], encoding: 'json', onSaveChanges });

				editText('"label": "home"', '"label": "work"');
				fireEvent.click(saveButton());

				expect(onSaveChanges).not.toHaveBeenCalled();
				expect(toast.error).toHaveBeenCalledWith("settings can't be edited over this connection", expect.anything());
			});

			it('still saves an edit to another attribute, or setting it to null', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [nested], encoding: 'json', onSaveChanges });

				editText('"name": "Ada"', '"name": "Grace"');
				fireEvent.click(saveButton());
				expect(onSaveChanges).toHaveBeenLastCalledWith([{ id: 'abc-123', name: 'Grace' }]);

				edit('{"id": "abc-123", "name": "Grace", "settings": null}');
				fireEvent.click(saveButton());
				expect(onSaveChanges).toHaveBeenLastCalledWith([{ id: 'abc-123', name: 'Grace', settings: null }]);
			});

			it('saves an edit inside it over CBOR, which read it unchanged', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [nested], encoding: 'cbor', onSaveChanges });

				editText('"label": "home"', '"label": "work"');
				fireEvent.click(saveButton());

				expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', settings: { label: 'work', theme: {} } }]);
			});
		});

		describe('a Blob attribute', () => {
			const withBlob = {
				id: 'abc-123',
				name: 'Ada',
				notes: Uint8Array.from(new TextEncoder().encode('hello')),
				city: 'London',
			};

			it('shows text it holds as a string', () => {
				renderAddressableModal({ data: [withBlob], encoding: 'cbor', blobAttributes: ['notes'] });

				expect(editorText()).toContain('"notes": "hello"');
			});

			it('leaves it out of an edit to another attribute', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [withBlob], encoding: 'cbor', blobAttributes: ['notes'], onSaveChanges });

				editText('"name": "Ada"', '"name": "Grace"');
				fireEvent.click(saveButton());

				expect(onSaveChanges).toHaveBeenCalledWith([{ id: 'abc-123', name: 'Grace' }]);
			});

			it('refuses an edit to it, which would change its content type', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [withBlob], encoding: 'cbor', blobAttributes: ['notes'], onSaveChanges });

				editText('"notes": "hello"', '"notes": "goodbye"');
				fireEvent.click(saveButton());

				expect(onSaveChanges).not.toHaveBeenCalled();
				expect(toast.error).toHaveBeenCalledWith("notes can't be edited here", expect.anything());
			});

			it('refuses clearing it while removing another attribute, as an edit to it is refused', () => {
				const onReplaceRecord = vi.fn();
				renderAddressableModal({ data: [withBlob], encoding: 'cbor', blobAttributes: ['notes'], onReplaceRecord });

				editText('"notes": "hello"', '"notes": null');
				editText(',\n        "city": "London"', '');
				fireEvent.click(saveButton());

				expect(onReplaceRecord).not.toHaveBeenCalled();
				expect(toast.error).toHaveBeenCalledWith("notes can't be edited here", expect.anything());
			});

			it('refuses removing another attribute, which would rewrite it', () => {
				const onReplaceRecord = vi.fn();
				renderAddressableModal({ data: [withBlob], encoding: 'cbor', blobAttributes: ['notes'], onReplaceRecord });

				editText(',\n        "city": "London"', '');
				fireEvent.click(saveButton());

				expect(onReplaceRecord).not.toHaveBeenCalled();
				expect(toast.error).toHaveBeenCalledWith('Removing an attribute would reset notes', expect.anything());
			});
		});

		describe('a record the text form cannot hold', () => {
			it('opens one holding a value with no literal read-only, and still offers Delete', () => {
				renderAddressableModal({ data: [{ id: 'abc-123', tags: new Set(['a']) }], encoding: 'cbor' });

				expect(screen.getByText('This record can only be viewed here')).toBeTruthy();
				expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('true');
				expect(editorText()).toContain('"tags": /* a Set value */');
				expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
				expect(screen.getByRole('button', { name: /Delete Record/i })).toBeTruthy();
			});

			it('opens one keyed by a BigInt for editing and deleting', () => {
				renderAddressableModal({ data: [{ id: 2n ** 54n + 1n, name: 'Ada' }], encoding: 'cbor' });

				expect(screen.queryByText('This record can only be viewed here')).toBeNull();
				expect(screen.getByTestId('editor').getAttribute('data-readonly')).toBe('false');
				expect(editorText()).toContain('18014398509481985n');
				expect(screen.getByRole('button', { name: /Delete Record/i })).toBeTruthy();
			});

			it('saves an edit to one keyed by a BigInt under that same key', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [{ id: 2n ** 54n + 1n, name: 'Ada' }], encoding: 'cbor', onSaveChanges });

				edit(editorText().replace('"Ada"', '"Ada Lovelace"'));
				fireEvent.click(saveButton());

				expect(onSaveChanges).toHaveBeenCalledWith([{ id: 2n ** 54n + 1n, name: 'Ada Lovelace' }]);
			});

			it('refuses an edit that turns its BigInt key into the number with the same digits', () => {
				const onSaveChanges = vi.fn();
				renderAddressableModal({ data: [{ id: 2n ** 54n + 1n, name: 'Ada' }], encoding: 'cbor', onSaveChanges });

				edit(editorText().replace('18014398509481985n', '18014398509481985'));
				fireEvent.click(saveButton());

				expect(onSaveChanges).not.toHaveBeenCalled();
				expect(toast.error).toHaveBeenCalledWith("This record's id is missing from the save", expect.anything());
			});

			it('opens one keyed by a value that is not a string or a number with no write actions', () => {
				renderAddressableModal({ data: [{ id: new Uint8Array([1]), name: 'Ada' }], encoding: 'cbor' });

				expect(screen.getByText(/holds binary data rather than a string, a number or a BigInt/)).toBeTruthy();
				expect(screen.queryByRole('button', { name: /Save Changes/i })).toBeNull();
				expect(screen.queryByRole('button', { name: /Delete Record/i })).toBeNull();
			});
		});
	});
});
