import { lazyPage } from '@/router/lazyPage';

/** Shared by the new and edit routes and by the clusters list, which opens it for an organization with no clusters. */
export const upsertClusterPage = lazyPage(() => import('./index'), 'UpsertCluster');
