import './Dashboard.css';
import { ActivityAnnouncer } from '@/components/activity/ActivityAnnouncer';
import { Loading } from '@/components/Loading';
import { Navbar } from '@/components/Navbar';
import { isLocalStudio } from '@/config/constants';
import { GlobalSearch } from '@/features/search/GlobalSearch';
import { useOverallAuth } from '@/hooks/useAuth';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { LocalStorageKeys } from '@/lib/storage/localStorageKeys';
import { isLocalUser } from '@/lib/types/isLocalUser';
import { Outlet, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';

export function Dashboard() {
	const { isLoading: isUserLoading, user } = useOverallAuth();
	const { createCluster }: { createCluster?: string } = useSearch({ strict: false });
	const [, setSavedClusterState] = useLocalStorage<unknown | null>(LocalStorageKeys.SavedClusterState, null);
	useEffect(() => {
		if (createCluster) {
			setSavedClusterState(createCluster);
		}
	}, [createCluster, setSavedClusterState]);

	// Signed out, the guard is about to redirect. Until it does, a mounted page would render a route
	// error or re-fetch on the ended session.
	if (isUserLoading || !user) {
		return <Loading className="fixed z-50 translate-1/2" />;
	}

	const content = (
		<div className="studio-shell">
			<header className="studio-shell-header fixed top-0 z-40 w-full h-20 p-4 md:px-12">
				<Navbar />
			</header>
			<main>
				<Outlet />
			</main>
			<ActivityAnnouncer owner={isLocalUser(user) ? user.username : user.id} />
		</div>
	);
	return !isLocalStudio && !isLocalUser(user)
		? <GlobalSearch key={user.id} user={user}>{content}</GlobalSearch>
		: content;
}
