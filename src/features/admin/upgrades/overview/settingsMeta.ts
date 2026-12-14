import { formatHourUtc } from '@/features/admin/upgrades/upgradeFormat';

/**
 * What each automatic-upgrade setting means, for the settings card and its editor alike. Central manager sends only keys
 * and values, so the labels, units and meanings live here, written from its settings schema (central-manager 4b0ee8b1,
 * `src/lib/upgrades/settings.js`). A key missing here is still shown, by its own name.
 */
export interface SettingMeta {
	label: string;
	/** Singular and plural, for a number. */
	unit?: readonly [string, string];
	/** A number that is an hour of the day, in UTC. */
	hourUtc?: boolean;
	help?: string;
	/** What `0` does, where it switches something off rather than counting. */
	zero?: string;
	/** What no value (`null`, or an empty box) does. */
	none?: string;
	/** The values central manager accepts, with what each does. */
	choices?: ReadonlyArray<readonly [string, string]>;
}

interface SettingGroup {
	title: string;
	settings: Record<string, SettingMeta>;
}

const hours = ['hour', 'hours'] as const;
const days = ['day', 'days'] as const;
const minutes = ['minute', 'minutes'] as const;
const seconds = ['second', 'seconds'] as const;
const upgrades = ['upgrade', 'upgrades'] as const;
const failures = ['failure', 'failures'] as const;

export const SETTING_GROUPS: readonly SettingGroup[] = [
	{
		title: 'Upgrade window',
		settings: {
			windowStartHourUtc: {
				label: 'Window opens',
				hourUtc: true,
				help: 'When staffed hours start, as an hour of the day.',
			},
			windowEndHourUtc: {
				label: 'Window closes',
				hourUtc: true,
				help: 'When staffed hours end, as an hour of the day.',
			},
			instanceUpgradeMinutes: {
				label: 'Time per instance',
				unit: minutes,
				help: 'From drain to a passed health gate. A start that would not finish inside the window waits.',
			},
			customerSlotChanges: { label: 'Customers may change their slot' },
		},
	},
	{
		title: 'Notice and gaps',
		settings: {
			noticeLeadBusinessDays: { label: 'Notice lead time', unit: ['business day', 'business days'] },
			noticeGraceHours: {
				label: 'Late-step grace',
				unit: hours,
				help: 'A step found later than this (the mode was off, or Central Manager was down) skips its cycle.',
			},
			stageGapDays: { label: 'Stage to production gap', unit: days },
			minimumGapDays: {
				label: 'Shortest stage to production gap',
				unit: days,
				help: 'No more than the stage to production gap.',
			},
		},
	},
	{
		title: 'Retries and failure handling',
		settings: {
			retryCount: { label: 'Retries of a failed upgrade', unit: ['retry', 'retries'] },
			retryDelayMinutes: { label: 'Delay between retries', unit: minutes },
			autoPauseThreshold: {
				label: 'Failures before a build line pauses',
				unit: failures,
				help: 'Failures of scheduled upgrades to one build line before the scheduler pauses it.',
			},
			stuckDays: {
				label: 'Running before stuck',
				unit: days,
				help: 'An upgrade running this long is listed as needing intervention.',
			},
			holdProductionOnStageFailure: { label: 'Hold production when its stage fails' },
			holdProductionAfterFailures: {
				label: 'Production failures before the rest are held',
				unit: failures,
				zero: 'never held',
				help: 'Per monthly cycle or catch-up. A failure still to be retried does not count.',
			},
			stageSkipsHoldProduction: {
				label: 'Stage skips that hold production',
				choices: [['any', 'Any skip of a stage already on the build'], ['none', 'Only a failed stage']],
			},
			exceptionReviewDays: { label: 'Exception review period', unit: days },
			exceptionReminderHours: {
				label: 'Overdue exception reminder every',
				unit: hours,
				help: 'Until someone confirms or ends the exception.',
			},
		},
	},
	{
		title: 'Free tier',
		settings: {
			freeTierNotices: {
				label: 'Notices to free-only organizations',
				help: 'One notice per round, shown in Fabric only: no email, no webhook.',
			},
			freeTierConcurrency: { label: 'Upgrades at once', unit: upgrades },
			freeTierRoundDays: { label: 'Days a round spreads over', unit: ['staffed day', 'staffed days'] },
			freeTierRoundTrigger: {
				label: 'What starts a round',
				choices: [
					['both', 'A new recommended build, or the weekly pass'],
					['new-build', 'A new recommended build only'],
					['weekly', 'The weekly pass only'],
				],
			},
			freeTierFirstBatch: {
				label: 'First batch',
				unit: upgrades,
				zero: 'no first batch',
				help: 'Must all finish before more run at once; a failure among them stops the round.',
			},
			freeTierPerHost: { label: 'Upgrades at once per host', unit: upgrades, zero: 'no limit' },
			customerWaitsForFreeTierDays: {
				label: 'Customer cycles wait for the free tier',
				unit: days,
				zero: 'off',
				help: 'A customer cycle pins only a build a live free-tier round finished this many days before.',
			},
		},
	},
	{
		title: 'Checks and health gate',
		settings: {
			upgradeChecks: {
				label: 'Upgrades that run the checks',
				help: 'The preflight, the health gate between instances and the retry of a failed instance.',
				choices: [
					['off', 'None'],
					['automatic', 'Scheduled and staff upgrades'],
					['all', "All upgrades, customers' own included"],
				],
			},
			instanceRetries: { label: 'Retries of a failed instance', unit: ['retry', 'retries'] },
			soakSeconds: { label: 'Soak after each instance', unit: seconds },
			componentWatchSeconds: {
				label: 'Component watch after each instance',
				unit: seconds,
				zero: 'the soak alone',
			},
			componentLoadErrorSeconds: {
				label: 'Component load error stands for',
				unit: seconds,
				zero: "waits for the step's 30-minute deadline",
			},
			minimumHostManagerVersion: { label: 'Minimum Host Manager version', none: 'no minimum' },
			failUnhealthyInstance: { label: 'Mark an unhealthy instance failed' },
			failUnlinkedInstance: { label: 'Mark an instance failed when its links fail' },
			failUnloadedInstance: { label: 'Mark an instance failed when a component does not load' },
			failSelfReportedInstance: { label: 'Mark an instance failed on a problem a component reports' },
		},
	},
	{
		title: 'Customer and staff upgrades',
		settings: {
			recordManualUpgrades: { label: "Record customers' own version changes" },
			updateClustersRecordsUpgrades: { label: 'Record staff bulk updates as upgrades' },
			refuseCustomerDowngrades: { label: 'Refuse customer downgrades' },
		},
	},
];

const META = new Map(SETTING_GROUPS.flatMap((group) => Object.entries(group.settings)));

export const settingMeta = (key: string): SettingMeta | undefined => META.get(key);

/** The settings in `keys`, grouped as above and in its order; keys it does not know end up in "Other", by name. */
export function groupSettings(keys: string[]): Array<{ title: string; keys: string[] }> {
	const present = new Set(keys);
	const groups = SETTING_GROUPS
		.map((group) => ({ title: group.title, keys: Object.keys(group.settings).filter((key) => present.has(key)) }))
		.filter((group) => group.keys.length > 0);
	const other = keys.filter((key) => !META.has(key)).sort((a, b) => a.localeCompare(b));
	return other.length ? [...groups, { title: 'Other', keys: other }] : groups;
}

/** A setting's value as an operator reads it: with its unit, and what zero or nothing means. */
export function formatSetting(key: string, value: unknown): string {
	const meta = settingMeta(key);
	if (value === null || value === undefined || value === '') {
		return meta?.none
			? `Not set: ${meta.none}`
			: 'Not set';
	}
	if (typeof value === 'boolean') { return value ? 'On' : 'Off'; }
	if (typeof value === 'number') {
		if (value === 0 && meta?.zero) { return `0: ${meta.zero}`; }
		if (meta?.hourUtc) { return formatHourUtc(value); }
		return meta?.unit ? `${value} ${value === 1 ? meta.unit[0] : meta.unit[1]}` : String(value);
	}
	if (typeof value === 'string') {
		return meta?.choices?.find(([choice]) => choice === value)?.[1] ?? value;
	}
	return JSON.stringify(value);
}
