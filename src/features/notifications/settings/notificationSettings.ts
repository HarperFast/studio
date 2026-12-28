import { apiClient } from '@/config/apiClient';
import { errorStatus } from '@/lib/errorStatus';
import { queryOptions } from '@tanstack/react-query';

type SettingsPath = '/NotificationSettings/{organizationId}';
type PreferencePath = '/NotificationPreference/{organizationId}';

export interface NotificationSettings {
	organizationId: string;
	/** Up to ten addresses that get every emailed notice, besides the members who choose email. */
	emails: string[];
	webhookUrl: string | null;
	webhookSecretSet: boolean;
	updatedAt: string | null;
}

interface NotificationSettingsChange {
	emails: string[];
	webhookUrl: string | null;
	rotateWebhookSecret?: boolean;
}

export const MAX_NOTIFICATION_EMAILS = 10;

export const notificationSettingsQueryKey = (organizationId: string) =>
	['notification-settings', organizationId] as const;

/** Null where central manager has no such route (404). The signing secret is never part of this read. */
export function notificationSettingsQueryOptions(organizationId: string, enabled: boolean) {
	return queryOptions({
		queryKey: notificationSettingsQueryKey(organizationId),
		queryFn: async (): Promise<NotificationSettings | null> => {
			try {
				const { data } = await apiClient.get(
					`/NotificationSettings/${encodeURIComponent(organizationId)}` as SettingsPath,
				);
				return {
					organizationId,
					emails: Array.isArray(data?.emails) ? data.emails.filter((email) => typeof email === 'string') : [],
					webhookUrl: typeof data?.webhookUrl === 'string' ? data.webhookUrl : null,
					webhookSecretSet: data?.webhookSecretSet === true,
					updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : null,
				};
			} catch (error) {
				if (errorStatus(error) === 404) { return null; }
				throw error;
			}
		},
		enabled,
		meta: { reportsOwnFailure: true },
	});
}

/**
 * Replaces the settings, as central manager's `PUT` does: both lists go every time, so leaving one out never clears
 * it. The new signing secret comes back only in this response; the caller shows it once and keeps it out of any cache.
 */
export async function saveNotificationSettings(
	organizationId: string,
	change: NotificationSettingsChange,
): Promise<{ settings: NotificationSettings; webhookSecret: string | null }> {
	const { data } = await apiClient.put(
		`/NotificationSettings/${encodeURIComponent(organizationId)}` as SettingsPath,
		change,
	);
	const { webhookSecret, ...settings } = (data ?? {}) as Partial<NotificationSettings> & { webhookSecret?: unknown };
	return {
		settings: {
			organizationId,
			emails: Array.isArray(settings.emails) ? settings.emails : change.emails,
			webhookUrl: settings.webhookUrl ?? change.webhookUrl,
			webhookSecretSet: settings.webhookSecretSet === true,
			updatedAt: settings.updatedAt ?? null,
		},
		webhookSecret: typeof webhookSecret === 'string' ? webhookSecret : null,
	};
}

interface NotificationPreference {
	organizationId: string;
	/** The member's own choice; null means the default (on for admins, off for other members). */
	email: boolean | null;
	emailEnabled: boolean;
}

/** Keyed by the user too: a save that answers after a sign-out must not land on the next account's switch. */
export const notificationPreferenceQueryKey = (userId: string, organizationId: string) =>
	['notification-preference', userId, organizationId] as const;

export function notificationPreferenceQueryOptions(userId: string, organizationId: string, enabled: boolean) {
	return queryOptions({
		queryKey: notificationPreferenceQueryKey(userId, organizationId),
		queryFn: async (): Promise<NotificationPreference | null> => {
			try {
				const { data } = await apiClient.get(
					`/NotificationPreference/${encodeURIComponent(organizationId)}` as PreferencePath,
				);
				return {
					organizationId,
					email: typeof data?.email === 'boolean' ? data.email : null,
					emailEnabled: data?.emailEnabled === true,
				};
			} catch (error) {
				const status = errorStatus(error);
				if (status === 404 || status === 403) { return null; }
				throw error;
			}
		},
		enabled,
		meta: { quietErrors: true },
	});
}

export async function saveNotificationPreference(
	organizationId: string,
	email: boolean | null,
): Promise<NotificationPreference> {
	const { data } = await apiClient.put(
		`/NotificationPreference/${encodeURIComponent(organizationId)}` as PreferencePath,
		{ email },
	);
	return { organizationId, email: data?.email ?? email, emailEnabled: data?.emailEnabled === true };
}
