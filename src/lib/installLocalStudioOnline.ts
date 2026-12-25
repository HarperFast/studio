import { isLocalStudio } from '@/config/constants';
import { isLoopbackHost } from '@/integrations/api/offlineError';
import { onlineManager } from '@tanstack/react-query';

/**
 * Local Studio opened on the computer Harper runs on never counts as offline: Harper answers with no internet, while
 * the browser reports no connection, and React Query would then hold every read, a save's refresh among them. Opened
 * from another computer it does need the network, so it keeps the browser's report.
 */
export function installLocalStudioOnline() {
	if (isLocalStudio && isLoopbackHost(window.location.hostname)) {
		onlineManager.setEventListener(() => undefined);
	}
}
