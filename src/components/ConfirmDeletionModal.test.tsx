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

	describe('when the name must be typed', () => {
		const terminateButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Terminate' });
		const typeName = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });

		it('keeps the destructive button disabled until the exact name is typed', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, deletionConfirmed });
			expect(screen.getByText(/To confirm, type/).textContent).toBe('To confirm, type prod-east below.');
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

		it('asks for the name as it reads, whatever whitespace is stored around or inside it', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, nameOfThingBeingDeleted: '  my  cluster ', deletionConfirmed });
			expect(screen.getByText(/To confirm, type/).textContent).toBe('To confirm, type my  cluster below.');

			typeName('my cluster');
			expect(terminateButton().disabled).toBe(true);
			typeName('my  cluster');
			expect(terminateButton().disabled).toBe(false);
			fireEvent.click(terminateButton());
			expect(deletionConfirmed).toHaveBeenCalledTimes(1);
		});

		it('confirms on Enter only once the name matches, and ignores a held Enter', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, deletionConfirmed });
			const input = screen.getByRole('textbox');

			typeName('prod');
			fireEvent.keyDown(input, { key: 'Enter' });
			expect(deletionConfirmed).not.toHaveBeenCalled();

			typeName('prod-east');
			fireEvent.keyDown(input, { key: 'Enter' });
			fireEvent.keyDown(input, { key: 'Enter', repeat: true });
			expect(deletionConfirmed).toHaveBeenCalledTimes(1);
		});

		it('stays disabled while the deletion is pending, even with the name typed', () => {
			const deletionConfirmed = vi.fn();
			renderModal({ requireTypedName: true, deletionPending: true, deletionConfirmed });
			typeName('prod-east');
			expect(terminateButton().disabled).toBe(true);
			fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
			expect(deletionConfirmed).not.toHaveBeenCalled();
		});

		it('still lets a whitespace-only name be typed', () => {
			renderModal({ requireTypedName: true, nameOfThingBeingDeleted: '   ' });
			typeName('');
			expect(terminateButton().disabled).toBe(true);
			typeName('   ');
			expect(terminateButton().disabled).toBe(false);
		});

		it('never enables when there is no name to type', () => {
			renderModal({ requireTypedName: true, nameOfThingBeingDeleted: undefined });
			expect(terminateButton().disabled).toBe(true);
			typeName('');
			expect(terminateButton().disabled).toBe(true);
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
