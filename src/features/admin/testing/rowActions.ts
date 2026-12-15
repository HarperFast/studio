import { act, fireEvent, screen, within } from '@testing-library/react';

/** Picks `action` from the row menu named `menu`. Radix opens a menu on pointerdown, which jsdom has no class for. */
export async function chooseRowAction(menu: string, action: string) {
	window.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;
	const trigger = await screen.findByRole('button', { name: menu });
	await act(async () => {
		fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
	});
	await act(async () => {
		fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: `${action}…` }));
	});
}
