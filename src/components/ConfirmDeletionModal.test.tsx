/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDeletionModal } from './ConfirmDeletionModal';

afterEach(() => cleanup());

type ModalProps = Parameters<typeof ConfirmDeletionModal>[0];

function modal(props: Partial<ModalProps> = {}) {
	return (
		<ConfirmDeletionModal
			typeOfThingBeingDeleted="cluster"
			nameOfThingBeingDeleted="prod-east"
			transitiveVerb="Terminate"
			presentParticiple="Terminating"
			isModalOpen
			setIsModalOpen={vi.fn()}
			deletionConfirmed={vi.fn()}
			deletionPending={false}
			{...props}
		/>
	);
}

function renderModal(props: Partial<ModalProps> = {}) {
	return render(modal(props));
}

function dataLossWarning() {
	return screen.queryByText('Warning')?.closest('div') ?? null;
}

describe(ConfirmDeletionModal, () => {
	it('names what will be permanently lost', () => {
		renderModal();
		expect(dataLossWarning()?.textContent).toContain(
			'By terminating cluster prod-east you will lose the data stored in it permanently.',
		);
	});

	it('styles the data-loss warning as destructive, not as a caution', () => {
		renderModal();
		const classes = dataLossWarning()?.className.split(/\s+/) ?? [];
		expect(classes).toEqual(expect.arrayContaining(['border-destructive', 'bg-destructive/10', 'text-foreground']));
		expect(classes.some((name) => name.includes('amber'))).toBe(false);
	});

	it('omits the warning when the caller says nothing is lost', () => {
		renderModal({ hideDataLossWarning: true });
		expect(dataLossWarning()).toBeNull();
	});

	it('shows what blocks the deletion in place of the warning and the prompt, and cannot be confirmed', () => {
		const deletionConfirmed = vi.fn();
		const { rerender } = renderModal({
			requireTypedName: true,
			deletionConfirmed,
			confirmBlockedBy: <p>Stop it first</p>,
		});
		const terminate = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Terminate' });

		expect(screen.getByText('Stop it first')).toBeTruthy();
		expect(dataLossWarning()).toBeNull();
		expect(screen.queryByRole('textbox')).toBeNull();
		expect(terminate().disabled).toBe(true);
		fireEvent.click(terminate());
		expect(deletionConfirmed).not.toHaveBeenCalled();

		rerender(modal({ requireTypedName: true, deletionConfirmed }));
		expect(screen.queryByText('Stop it first')).toBeNull();
		fireEvent.change(screen.getByRole('textbox'), { target: { value: 'prod-east' } });
		expect(terminate().disabled).toBe(false);
	});

	describe('when the name must be typed', () => {
		const terminateButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Terminate' });
		const typeName = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });

		it('keeps the destructive button disabled until the exact name is typed', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, deletionConfirmed });
			expect(screen.getByRole('textbox', { name: 'To confirm, type prod-east below.' })).toBeTruthy();
			expect(terminateButton().disabled).toBe(true);

			for (const nearMiss of ['prod-eas', 'prod-east-2', 'Prod-East', 'prod east']) {
				typeName(nearMiss);
				expect(terminateButton().disabled).toBe(true);
			}

			typeName('  prod-east ');
			expect(terminateButton().disabled).toBe(false);
			fireEvent.click(terminateButton());
			expect(deletionConfirmed).toHaveBeenCalledTimes(1);
		});

		it.each([
			['spaces around and inside it', '  my  cluster '],
			['a line break inside it', 'my\r\ncluster'],
			['a tab inside it', 'my\tcluster'],
		])('asks for the name with its whitespace collapsed when the stored name has %s', (_which, storedName) => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, nameOfThingBeingDeleted: storedName, deletionConfirmed });
			expect(screen.getByText(/To confirm, type/).textContent).toBe('To confirm, type my cluster below.');

			typeName('mycluster');
			expect(terminateButton().disabled).toBe(true);
			typeName('my cluster');
			expect(terminateButton().disabled).toBe(false);
			typeName('my  cluster');
			expect(terminateButton().disabled).toBe(false);
			fireEvent.click(terminateButton());
			expect(deletionConfirmed).toHaveBeenCalledTimes(1);
		});

		it('does not confirm on an Enter keypress in the field, only on a click', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, deletionConfirmed });

			typeName('prod-east');
			fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
			expect(deletionConfirmed).not.toHaveBeenCalled();

			fireEvent.click(terminateButton());
			expect(deletionConfirmed).toHaveBeenCalledTimes(1);
		});

		it('stays disabled while the deletion is pending, even with the name typed', () => {
			renderModal({ requireTypedName: true, deletionPending: true });
			typeName('prod-east');
			expect(terminateButton().disabled).toBe(true);
		});

		it.each(['   ', '\r\n', ' \t '])(
			'still lets a whitespace-only name (%j) be confirmed with any spacing',
			(storedName) => {
				renderModal({ requireTypedName: true, nameOfThingBeingDeleted: storedName });
				typeName('');
				expect(terminateButton().disabled).toBe(true);
				typeName(' ');
				expect(terminateButton().disabled).toBe(false);
				typeName('x');
				expect(terminateButton().disabled).toBe(true);
			},
		);

		it.each([undefined, ''])('never enables when there is no name to type (%j)', (storedName) => {
			renderModal({ requireTypedName: true, nameOfThingBeingDeleted: storedName });
			expect(terminateButton().disabled).toBe(true);
			for (const typed of ['', ' ', 'x']) {
				typeName(typed);
				expect(terminateButton().disabled).toBe(true);
			}
		});

		it('starts empty again when the modal is reopened', () => {
			const { rerender } = renderModal({ requireTypedName: true });
			typeName('prod-east');
			expect(terminateButton().disabled).toBe(false);

			rerender(modal({ requireTypedName: true, isModalOpen: false }));
			rerender(modal({ requireTypedName: true, isModalOpen: true }));
			expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
			expect(terminateButton().disabled).toBe(true);
		});
	});

	it('asks for no typed name unless the caller requires one', () => {
		renderModal();
		expect(screen.queryByRole('textbox')).toBeNull();
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Terminate' }).disabled).toBe(false);
	});
});
