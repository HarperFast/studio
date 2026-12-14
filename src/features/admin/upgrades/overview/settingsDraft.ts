import type { UpgradeSettingValue } from '@/features/admin/upgrades/upgradesAdminApi';

/** What an input holds for one setting: a switch's state, or the text of any other input. */
export type SettingDraft = string | boolean;

/** Settings central manager accepts only from a fixed list (its settings schema); the rest take any value of their type. */
export const SETTING_CHOICES: Record<string, readonly string[]> = {
	upgradeChecks: ['off', 'automatic', 'all'],
	freeTierRoundTrigger: ['both', 'new-build', 'weekly'],
	stageSkipsHoldProduction: ['any', 'none'],
};

export function toDraft(value: UpgradeSettingValue): SettingDraft {
	if (typeof value === 'boolean') { return value; }
	return value == null ? '' : String(value);
}

/**
 * The settings a save sends: only those changed, each in the type it was read as, since the route changes only the
 * fields it names. An empty text box clears a setting to `null`; central manager refuses that where `null` is not
 * allowed, and the refusal is shown as it sends it.
 */
export function settingsChanges(
	original: Record<string, UpgradeSettingValue>,
	drafts: Record<string, SettingDraft>,
): { changes: Record<string, UpgradeSettingValue>; error: string | null } {
	const changes: Record<string, UpgradeSettingValue> = {};
	for (const [key, before] of Object.entries(original)) {
		const draft = drafts[key];
		if (draft === undefined) { continue; }
		if (typeof before === 'boolean') {
			if (draft !== before) { changes[key] = draft; }
			continue;
		}
		const text = String(draft).trim();
		if (typeof before === 'number') {
			const number = Number(text);
			if (text === '' || !Number.isFinite(number)) { return { changes: {}, error: `${key} needs a number.` }; }
			if (number !== before) { changes[key] = number; }
			continue;
		}
		const value = text === '' ? null : text;
		if (value !== before) { changes[key] = value; }
	}
	return { changes, error: null };
}
