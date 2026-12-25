import { useInstanceClient, useInstanceClientIdParams } from '@/config/useInstanceClient';
import { useRouteEntityName } from '@/hooks/useRouteEntityName';
import { SchemaLicense } from '@/integrations/api/api.gen';
import { installUsageLicense } from '@/integrations/api/instance/auth/installUsageLicense';
import { getInstanceUserInfo } from '@/integrations/api/instance/status/getInstanceUserInfo';
import { describeUnansweredWrites, isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { LOST_TRACK_DETAIL, startActivity } from '@/lib/activity/activityStore';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { pluralize } from '@/lib/pluralize';
import { sleep } from '@/lib/sleep';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

interface ApplyLicensesClickParams {
	licenses: SchemaLicense[];
}

interface ApplyLicensesClickResponse {
	onApplyLicensesClick: () => void;
	isApplyLicensesPending: boolean;
}

export function useApplyLicensesClick({ licenses }: ApplyLicensesClickParams): ApplyLicensesClickResponse {
	const instanceParams = useInstanceClientIdParams();
	const instanceClient = useInstanceClient();
	const queryClient = useQueryClient();
	const entityName = useRouteEntityName();

	const [isApplyLicensesPending, setIsApplyLicensesPending] = useState(false);

	const onApplyLicensesClick = useCallback(async () => {
		setIsApplyLicensesPending(true);

		let canceled = false;
		const pause = new AbortController();
		const total = pluralize(licenses.length, 'license', 'licenses');
		const activity = startActivity({
			title: `Applying ${total} to ${entityName(instanceParams.entityType)}`,
			onCancel: () => {
				canceled = true;
				activity.update({ detail: 'No other license will be applied.' });
				pause.abort();
			},
		});

		let licensesApplied = 0;
		let licensesUnanswered = 0;
		let licensesFailed = 0;

		try {
			for (let i = 0; i < licenses.length; i++) {
				if (canceled) {
					break;
				}
				const nth = `license ${i + 1} of ${licenses.length}`;
				activity.update({ detail: `Applying ${nth}.`, progress: { done: i, total: licenses.length } });
				try {
					// Make sure the instance is responding.
					await getInstanceUserInfo({
						instanceClient,
					});
					if (canceled) {
						break;
					}
					// Then install the usage license to it.
					await installUsageLicense({
						license: licenses[i].license,
						instanceClient,
					});
					licensesApplied += 1;
				} catch (error) {
					const unanswered = isUnansweredWrite(error);
					licensesUnanswered += unanswered ? 1 : 0;
					licensesFailed += unanswered ? 0 : 1;
					if (i + 1 !== licenses.length && !canceled) {
						// If it fails to applyLicenses, or wasn't available, warn for a bit then move on.
						const verdict = unanswered ? 'Could not confirm' : 'Failed to apply';
						activity.update({ detail: `${verdict} ${nth}. Carrying on in a moment.` });
						await sleep(3000, pause.signal);
					}
				}
			}

			await queryClient.invalidateQueries({
				queryKey: ['get_usage_licenses', instanceParams.entityId],
				refetchType: 'active',
			});

			const failed = licensesFailed > 0 && `${pluralize(licensesFailed, 'license', 'licenses')} failed to apply.`;
			const untouched = licenses.length - licensesApplied - licensesUnanswered - licensesFailed;
			const leftAlone = untouched > 0 && `${pluralize(untouched, 'license was', 'licenses were')} left alone.`;
			const say = (...sentences: (string | false)[]) => ({ detail: sentences.filter(excludeFalsy).join(' ') });
			const applied = `${licensesApplied} of ${total} applied.`;
			// First, so that a Cancel can't hide a license that may have been applied.
			if (licensesUnanswered) {
				activity.unknown(say(
					`${licensesApplied} of ${total} confirmed applied.`,
					describeUnansweredWrites(licensesUnanswered),
					failed,
					leftAlone,
				));
			} else if (licenses.length === licensesApplied) {
				activity.succeed(say(`${total} applied.`));
			} else if (canceled && untouched > 0) {
				if (licensesFailed > 0) {
					activity.fail({ ...say(applied, failed, leftAlone), label: 'Cancelled after a failure' });
				} else {
					activity.cancelled(say(applied, leftAlone));
				}
			} else {
				activity.fail(say(applied));
			}
		} finally {
			activity.unknown({ detail: LOST_TRACK_DETAIL });
			setIsApplyLicensesPending(false);
		}
	}, [entityName, instanceClient, instanceParams.entityId, instanceParams.entityType, licenses, queryClient]);

	return {
		onApplyLicensesClick,
		isApplyLicensesPending,
	};
}
