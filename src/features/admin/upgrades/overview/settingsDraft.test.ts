import { describe, expect, it } from 'vitest';
import { settingsChanges, toDraft } from './settingsDraft';

const SETTINGS = {
	windowStartHourUtc: 15,
	freeTierNotices: false,
	upgradeChecks: 'automatic',
	minimumHostManagerVersion: null,
};
const drafts = (overrides: Record<string, string | boolean> = {}) => ({
	...Object.fromEntries(Object.entries(SETTINGS).map(([key, value]) => [key, toDraft(value)])),
	...overrides,
});

describe('settingsChanges', () => {
	it('sends nothing for an untouched form', () => {
		expect(settingsChanges(SETTINGS, drafts())).toEqual({ changes: {}, errors: {} });
	});

	it('sends only what changed, each in the type it was read as', () => {
		expect(settingsChanges(SETTINGS, drafts({ windowStartHourUtc: ' 16 ', freeTierNotices: true }))).toEqual({
			changes: { windowStartHourUtc: 16, freeTierNotices: true },
			errors: {},
		});
	});

	it('sends a number central manager may refuse, rather than refusing it here', () => {
		expect(settingsChanges(SETTINGS, drafts({ windowStartHourUtc: '15.5' })).changes).toEqual({
			windowStartHourUtc: 15.5,
		});
	});

	it('refuses a number box left empty or holding text, instead of sending zero', () => {
		expect(settingsChanges(SETTINGS, drafts({ windowStartHourUtc: '' }))).toEqual({
			changes: {},
			errors: { windowStartHourUtc: 'Needs a number.' },
		});
		expect(settingsChanges(SETTINGS, drafts({ windowStartHourUtc: 'soon', freeTierNotices: true }))).toEqual({
			changes: {},
			errors: { windowStartHourUtc: 'Needs a number.' },
		});
	});

	it('leaves a value it cannot edit, such as an object, as it is', () => {
		expect(settingsChanges({ ...SETTINGS, future: { nested: 1 } }, drafts({ future: 'x' })).changes).toEqual({});
	});

	it('clears a text setting to null, and sets one that was null', () => {
		expect(settingsChanges(SETTINGS, drafts({ minimumHostManagerVersion: '1.2.3' })).changes).toEqual({
			minimumHostManagerVersion: '1.2.3',
		});
		expect(settingsChanges({ ...SETTINGS, minimumHostManagerVersion: '1.2.3' }, drafts()).changes).toEqual({
			minimumHostManagerVersion: null,
		});
	});
});
