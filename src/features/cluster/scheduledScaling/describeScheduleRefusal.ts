import { ScaleScheduleLimits, ScaleScheduleRefusal } from '@/integrations/api/cluster/scaleSchedule';
import { pluralize } from '@/lib/pluralize';
import { formatZonedDateTime } from '@/lib/zonedTime';
import { SIZE_LOCK_TEXT } from './scheduleText';

/** Where a refusal is shown: beside the control it concerns, or beside the button that sent it. */
export type ScheduleControl = 'capacityNeededBy' | 'scaleDownAt' | 'regions' | 'submit';

export interface DescribedRefusal {
	control: ScheduleControl;
	/** The region row a region-specific refusal points at. */
	regionId: string | null;
	message: string;
	code: string | null;
}

const FIELD_CONTROLS: Record<string, ScheduleControl> = {
	capacityNeededBy: 'capacityNeededBy',
	scaleDownAt: 'scaleDownAt',
	regionPlans: 'regions',
};

/** A bound is hours, or the earliest instant the control plane would take. */
function boundText(bound: number | string | null, fallbackHours: number, timeZone: string) {
	if (typeof bound === 'string' && Number.isFinite(Date.parse(bound))) {
		return { at: formatZonedDateTime(bound, timeZone) };
	}
	return { hours: pluralize(typeof bound === 'number' ? bound : fallbackHours, 'hour', 'hours') };
}

/**
 * The text for a refusal of a schedule write, and where it goes. Every code in the contract has its own sentence; a
 * code this Studio doesn't know shows the control plane's own sentence, beside the control its `field` names.
 */
export function describeScheduleRefusal(
	refusal: ScaleScheduleRefusal,
	{ limits, timeZone }: { limits: ScaleScheduleLimits | undefined; timeZone: string },
): DescribedRefusal {
	const { code, regionId } = refusal;
	const at = (control: ScheduleControl, message: string, region: string | null = null): DescribedRefusal => ({
		control,
		regionId: region,
		message,
		code,
	});
	switch (code) {
		case 'notice-too-short': {
			const bound = boundText(refusal.bound, limits?.minNoticeHours ?? 0, timeZone);
			return at(
				'capacityNeededBy',
				bound.at ? `Choose ${bound.at} or later.` : `Choose a time at least ${bound.hours} from now.`,
			);
		}
		case 'scale-down-gap-too-short': {
			const bound = boundText(refusal.bound, limits?.minScaleDownGapHours ?? 0, timeZone);
			return at(
				'scaleDownAt',
				bound.at
					? `Start scaling down at ${bound.at} or later.`
					: `Start scaling down at least ${bound.hours} after the capacity is needed.`,
			);
		}
		case 'nothing-grows':
			return at('regions', 'Increase the capacity of at least one region.');
		case 'region-shrinks':
			return at(
				'regions',
				"A scale-up can't lower a region's capacity. Keep every region at least at its current capacity.",
				regionId,
			);
		case 'schedule-exists':
			return at(
				'submit',
				"This cluster already has a scaling schedule, so another one can't be added. Discard this draft to see it.",
			);
		case 'stale-revision':
			return at('submit', 'This schedule changed since you opened it. Review the changes, then save again.');
		case 'cluster-busy':
			return at('submit', 'This cluster is busy with another change. Try again once it finishes.');
		case 'cluster-not-schedulable':
			return at('submit', "Scaling can't be scheduled for this cluster right now.");
		case 'capacity-changed':
			return at('submit', "The cluster's capacity changed since you reviewed it. Review it, then save again.");
		case 'scale-schedule-active':
			return at('submit', SIZE_LOCK_TEXT['scale-up']);
		default:
			return at(
				(refusal.field && FIELD_CONTROLS[refusal.field]) || 'submit',
				refusal.message ?? 'The control plane refused this change.',
				regionId,
			);
	}
}
