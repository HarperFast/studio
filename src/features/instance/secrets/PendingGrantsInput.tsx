/**
 * A local, API-free grants collector for the Add-secret flow: the secret doesn't exist yet, so
 * grants can't be persisted with grant_secret (as the edit flow's live SecretGrantsEditor does) —
 * they're gathered here and submitted in the initial set_secret call. It shares GrantedApplications
 * and ComponentGrantCombobox with SecretGrantsEditor, so the two read the same.
 */
import { useCallback } from 'react';
import { ComponentGrantCombobox } from './ComponentGrantCombobox';
import { GrantedApplications } from './GrantedApplications';

export function PendingGrantsInput({
	grants,
	onChange,
	components,
	disabled,
}: {
	grants: string[];
	onChange: (next: string[]) => void;
	/** Component names the cluster reports, offered as picker suggestions (empty → free text). */
	components: string[];
	disabled?: boolean;
}) {
	const add = useCallback((target: string) => {
		if (!grants.includes(target)) {
			onChange([...grants, target]);
		}
	}, [grants, onChange]);

	const remove = useCallback((target: string) => {
		onChange(grants.filter((granted) => granted !== target));
	}, [grants, onChange]);

	return (
		<GrantedApplications
			description="Only these applications will be able to read the secret. Optional — you can grant more after creating it."
			grants={grants}
			onRemove={remove}
			removeLabel="Remove"
			disabled={disabled}
		>
			<ComponentGrantCombobox
				components={components}
				granted={grants}
				onAdd={add}
				disabled={disabled}
				actionLabel="Add"
				// Submitting the Add-secret form blurs this field first; commit-on-blur keeps a typed-but-
				// not-added name from being silently dropped. add() no-ops on empty/duplicate.
				commitOnBlur
			/>
		</GrantedApplications>
	);
}
