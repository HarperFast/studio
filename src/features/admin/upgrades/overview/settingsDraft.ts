import type { UpgradeSettingValue } from '@/features/admin/upgrades/upgradesAdminApi';

export type SettingDraft = string | boolean;

/** A value this editor can change; anything else central manager sends is shown and left as it is. */
export const isEditable = (value: unknown): value is UpgradeSettingValue =>
	value === null || ['string', 'number', 'boolean'].includes(typeof value);

export function toDraft(value: UpgradeSettingValue): SettingDraft {
	if (typeof value === 'boolean') { return value; }
	return value == null ? '' : String(value);
}

/**
 * The settings a save sends: only those changed, each in the type it was read as, since the route changes only the
 * fields it names. An empty text box clears a setting to `null`; central manager refuses that where `null` is not
 * allowed, and the refusal is shown as it sends it. `errors` holds the boxes that cannot be sent as they are.
 */
export function settingsChanges(
	original: Record<string, unknown>,
	drafts: Record<string, SettingDraft>,
): { changes: Record<string, UpgradeSettingValue>; errors: Record<string, string> } {
	const changes: Record<string, UpgradeSettingValue> = {};
	const errors: Record<string, string> = {};
	for (const [key, before] of Object.entries(original)) {
		const draft = drafts[key];
		if (draft === undefined || !isEditable(before)) { continue; }
		if (typeof before === 'boolean') {
			if (draft !== before) { changes[key] = draft; }
			continue;
		}
		const text = String(draft).trim();
		if (typeof before === 'number') {
			const number = Number(text);
			if (text === '' || !Number.isFinite(number)) {
				errors[key] = 'Needs a number.';
			} else if (number !== before) {
				changes[key] = number;
			}
			continue;
		}
		const value = text === '' ? null : text;
		if (value !== before) { changes[key] = value; }
	}
	return Object.keys(errors).length ? { changes: {}, errors } : { changes, errors };
}
