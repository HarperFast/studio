import { defaultClusterUsername } from '@/config/constants';
import { connectsThroughProxy, getInstanceClient } from '@/config/getInstanceClient';
import { authStore } from '@/features/auth/store/authStore';
import { getClusterInfo } from '@/features/cluster/queries/getClusterInfoQuery';
import { resetPasswordUpdater } from '@/features/cluster/queries/resetPasswordUpdater';
import { SealedSetupCapability } from '@/features/cluster/sealedSetup';
import { LocalUser } from '@/integrations/api/api.patch';
import { isSealedRefusal, runSealedOperation } from '@/integrations/api/instance/sealedOperation';
import { SecretsPublicKey, secretsPublicKeyQueryOptions } from '@/integrations/api/instance/secrets/secrets';
import { operationOf } from '@/integrations/api/isReadOperation';
import { SealableOperation } from '@/lib/crypto/sealedOperation';
import { QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { type AxiosInstance, isAxiosError } from 'axios';
import { onAddUserSubmit } from './addUser';
import { onAlterUser } from './alterUser';
import { onDeleteUser } from './deleteUser';
import { getListUsers } from './getListUsers';
import { onInstanceLogoutSubmit } from './onInstanceLogoutSubmit';
import { LoginInfoResponse, onInstanceLoginSubmit } from './useInstanceLoginMutation';

interface InstanceResetPasswordParams {
	clusterId: string;
	operationsUrl: string;
	signInIds: string[];
	initialUsername: string;
	desiredUsername: string;
	newPassword: string;
	tempPassword: string | undefined;
	sealedSetup?: SealedSetupCapability;
	clusterKeyPending?: boolean;
}

interface InstanceResetPasswordResponse {
	message: string;
	/** Null when setup finished but could not connect again afterwards. */
	user: LocalUser | null;
}

async function onInstanceResetPassword(
	queryClient: QueryClient,
	params: InstanceResetPasswordParams,
): Promise<InstanceResetPasswordResponse> {
	if (params.sealedSetup) {
		return finishSetupSealed(queryClient, params, params.sealedSetup);
	}
	return finishSetupWithTemporaryPassword(params);
}

async function finishSetupWithTemporaryPassword({
	clusterId,
	operationsUrl,
	signInIds,
	initialUsername,
	desiredUsername,
	newPassword,
	tempPassword,
	clusterKeyPending,
}: InstanceResetPasswordParams): Promise<InstanceResetPasswordResponse> {
	// Do we have a temporary password?
	if (!tempPassword) {
		throw new Error(
			clusterKeyPending
				? "The cluster hasn't reported every member's Harper version and secrets key yet, so the admin user can't be created. Try again in a moment."
				: 'You may not have permission to set the password on this cluster.',
		);
	}
	// A connection made before setup is the provisioning account's: every step below would run as it, whatever
	// credentials they present, and it stops working once that account is dropped.
	authStore.signOutEntitiesLocally(signInIds);
	const { throwIfSignedOut } = signOutGuard(clusterId);
	let instanceClient = getInstanceClient({ id: clusterId, operationsUrl });
	let loginResponse: LoginInfoResponse;
	try {
		// Sign in with the temporary password,
		loginResponse = await onInstanceLoginSubmit({
			username: initialUsername,
			password: tempPassword,
			instanceClient,
			entityId: clusterId,
		});
	} catch (err) {
		if (!isLoginRefused(err)) {
			await signOutAfterFailedSetup(clusterId, instanceClient);
			throw err;
		}
		// An earlier attempt changed or dropped the setup account but never told central manager setup was done.
		return finishInterruptedSetup({ clusterId, operationsUrl, initialUsername, desiredUsername, newPassword }).catch(
			async (error: unknown) => {
				await signOutAfterFailedSetup(clusterId, getInstanceClient({ id: clusterId, operationsUrl }));
				throw error;
			},
		);
	}
	try {
		if (loginResponse.instanceClient) {
			instanceClient = loginResponse.instanceClient;
		}
		const existing = existingAdminFor(await getListUsers({ instanceClient }), desiredUsername);
		throwIfSignedOut();
		if (existing) {
			await onAlterUser({ username: desiredUsername, password: newPassword, instanceClient });
		} else {
			try {
				await onAddUserSubmit({
					username: desiredUsername,
					password: newPassword,
					role: 'super_user',
					active: true,
					instanceClient,
				});
			} catch (err) {
				if (!isUserAlreadyExists(err, desiredUsername)) {
					throw err;
				}
				await adoptExistingAdmin({ desiredUsername, newPassword, instanceClient });
			}
		}
		// since we created a new user, we should log in with the new one
		loginResponse = await onInstanceLoginSubmit({
			username: desiredUsername,
			password: newPassword,
			instanceClient,
			entityId: clusterId,
		});
		// clean up the old one
		throwIfSignedOut();
		await onDeleteUser({
			username: defaultClusterUsername,
			instanceClient,
		});
		// and finally, tell the central manager that we changed their password.
		throwIfSignedOut();
		await resetPasswordUpdater(clusterId);
	} catch (err) {
		// If something went wrong, logout as well.
		await signOutAfterFailedSetup(clusterId, instanceClient);
		throw err;
	}
	if (authStore.hasResolvedFabricConnect(clusterId)) {
		// Login fell back to Fabric Connect, which connected as the account just dropped. Setup is done either way, so a
		// failed reconnect signs the cluster out instead of failing setup.
		const user = await authStore.establishFabricConnectAuth({ id: clusterId, operationsUrl }).catch(
			(error: unknown) => {
				console.debug('Could not reconnect after setup', error instanceof Error ? error.message : error);
				return null;
			},
		);
		// The proxy can reach an instance the drop has not replicated to yet.
		if (!user || user.username === defaultClusterUsername) {
			authStore.signOutLocally(clusterId);
			return { message: loginResponse.message, user: null };
		}
		return { message: loginResponse.message, user };
	}
	return loginResponse;
}

const SETUP_VISIBLE_FIELDS = ['role', 'active'];
const MAX_DROP_PASSES = 3;

function clusterKeyQuery(clusterId: string) {
	return secretsPublicKeyQueryOptions({
		entityId: clusterId,
		instanceClient: getInstanceClient({ id: clusterId, forceFabricConnect: true }),
		managedClusterId: clusterId,
	});
}

async function refetchClusterKey(queryClient: QueryClient, clusterId: string): Promise<SecretsPublicKey> {
	queryClient.removeQueries({ queryKey: clusterKeyQuery(clusterId).queryKey });
	return queryClient.ensureQueryData(clusterKeyQuery(clusterId));
}

/** See "Setup on 5.4.0+ seals its writes through the proxy" in `src/features/cluster/DESIGN.md`. */
async function finishSetupSealed(
	queryClient: QueryClient,
	{ clusterId, operationsUrl, signInIds, desiredUsername, newPassword }: InstanceResetPasswordParams,
	{ keyFingerprint, instanceId }: SealedSetupCapability,
): Promise<InstanceResetPasswordResponse> {
	authStore.signOutEntitiesLocally(signInIds);
	const { signedOut, throwIfSignedOut } = signOutGuard(clusterId);
	// The members hold the key by its fingerprint; a cached key with another is stale, and one that stays different
	// after a fresh read is a cluster whose key is changing under setup.
	let key = await queryClient.ensureQueryData(clusterKeyQuery(clusterId));
	if (key.fingerprint !== keyFingerprint) {
		throwIfSignedOut();
		key = await refetchClusterKey(queryClient, clusterId);
		if (key.fingerprint !== keyFingerprint) {
			throw new Error(
				"Couldn't finish setup: central manager's key for this cluster is not the one its members hold. Try again in a moment.",
			);
		}
	}
	const instanceClient = getInstanceClient({ id: instanceId, forceFabricConnect: true });
	const refreshKey = async () => (key = await refetchClusterKey(queryClient, clusterId));
	// Fields mode, so central manager's proxy log records which operation ran; usernames and passwords stay sealed.
	const seal = (op: SealableOperation) =>
		runSealedOperation({
			instanceClient,
			op,
			key,
			throwIfCancelled: throwIfSignedOut,
			refreshKey,
			actor: 'Studio Finish Setup',
			mode: 'fields',
			visibleFields: SETUP_VISIBLE_FIELDS,
		});

	const listUsers = async () => {
		const listed = (await seal({ operation: 'list_users' })).body;
		if (!Array.isArray(listed)) {
			throw new Error("Couldn't finish setup: the cluster's user list could not be read.");
		}
		return listed as LocalUser[];
	};
	// The proxy can still delete users once setup is done, so a form left open must not reach the finished cluster's admin.
	const assertSetupPending = async () => {
		throwIfSignedOut();
		if (!(await getClusterInfo(clusterId)).resetPassword) {
			throw new Error("This cluster's setup is already finished.");
		}
	};
	const writeAdmin = async (afterConflict: boolean): Promise<void> => {
		if (activeAdminNamed(await listUsers(), desiredUsername)) {
			await seal({ operation: 'alter_user', username: desiredUsername, password: newPassword });
			return;
		}
		try {
			await seal({
				operation: 'add_user',
				username: desiredUsername,
				password: newPassword,
				role: 'super_user',
				active: true,
			});
		} catch (err) {
			// An earlier attempt's copy of this user reached the node after the list.
			if (afterConflict || !isSealedRefusal(err, 409, `User ${desiredUsername} already exists`)) {
				throw err;
			}
			await writeAdmin(true);
		}
	};
	await assertSetupPending();
	await writeAdmin(false);
	// With the typed credentials the node names the admin, not its first stored super user; and a wrong password stops
	// setup while the provisioning account still exists.
	const minted =
		(await seal({ operation: 'create_authentication_tokens', username: desiredUsername, password: newPassword }))
			.body as { operation_token?: string; refresh_token?: string };
	if (!minted?.operation_token) {
		throw new Error("Couldn't finish setup: the cluster did not return a token for the new admin.");
	}
	// Harper checks for a last super user before it deletes, not as it deletes, so two setups at once can delete each
	// other's admin. Only a list read after the deletes shows that this one survived.
	for (let pass = 1;; pass++) {
		const users = await listUsers();
		if (!activeAdminNamed(users, desiredUsername)) {
			throw new Error("Couldn't finish setup: the cluster's user list doesn't show the new admin. Try again.");
		}
		const others = users.filter((user) => isSuperUser(user) && user.username !== desiredUsername);
		if (others.length === 0) {
			break;
		}
		if (pass === MAX_DROP_PASSES) {
			throw new Error("Couldn't finish setup: the cluster still has another super user. Try again.");
		}
		await assertSetupPending();
		for (const { username } of others) {
			try {
				await seal({ operation: 'drop_user', username });
			} catch (err) {
				if (!isSealedRefusal(err, 404, `User ${username} does not exist`)) {
					throw err;
				}
			}
		}
	}
	throwIfSignedOut();
	await resetPasswordUpdater(clusterId);

	// Setup is done; this only connects the browser as the admin, directly or not at all. A connect that fails has
	// already cleared its own state, and one another connect replaced must not sign that one out.
	if (signedOut()) {
		return { message: 'Login successful', user: null };
	}
	const user = await authStore.establishFabricConnectAuth({
		id: clusterId,
		operationsUrl,
		tokens: { operationToken: minted.operation_token, refreshToken: minted.refresh_token },
	}).catch((error: unknown) => {
		console.debug('Could not connect after setup', error instanceof Error ? error.message : error);
		return null;
	});
	if (!user) {
		return { message: 'Login successful', user: null };
	}
	if (user.username !== desiredUsername || user.role?.permission?.super_user !== true || !user.active) {
		authStore.signOutLocally(clusterId);
		return { message: 'Login successful', user: null };
	}
	return { message: 'Login successful', user };
}

function isLoginRefused(error: unknown): boolean {
	return isAxiosError(error) && error.response?.status === 401 && operationOf(error.config?.data) === 'login';
}

/** Harper's `add_user` refusal for a username already taken, told apart from its other 409 (duplicate roles) by text. */
function isUserAlreadyExists(error: unknown, username: string): boolean {
	return isAxiosError(error)
		&& (error.response?.data as { error?: unknown } | undefined)?.error === `User ${username} already exists`;
}

/**
 * Never throws: a failed logout must not replace the error that ended setup. Setup is still pending, so nothing may stay
 * signed in either way; through the proxy there is no session of the user's to end (see `buildLogoutClient`).
 */
async function signOutAfterFailedSetup(clusterId: string, instanceClient: AxiosInstance): Promise<void> {
	if (!connectsThroughProxy(clusterId)) {
		try {
			await onInstanceLogoutSubmit({ entityId: clusterId, instanceClient });
		} catch (error) {
			console.debug('Could not log out after setup failed', error instanceof Error ? error.message : error);
		}
	}
	authStore.signOutEntitiesLocally([clusterId]);
}

type FormCredentials = Pick<
	InstanceResetPasswordParams,
	'clusterId' | 'operationsUrl' | 'desiredUsername' | 'newPassword'
>;

function signInWithFormCredentials({ clusterId, operationsUrl, desiredUsername, newPassword }: FormCredentials) {
	return onInstanceLoginSubmit({
		username: desiredUsername,
		password: newPassword,
		instanceClient: getInstanceClient({ id: clusterId, operationsUrl, disableFabricConnect: true }),
		entityId: clusterId,
	});
}

function assertSignedInAsAdmin(user: LocalUser, desiredUsername: string): void {
	if (user.username !== desiredUsername) {
		// Login's own Fabric Connect fallback can reach an instance the drop has not replicated to yet.
		throw new Error(
			`Couldn't finish setup: signing in as "${desiredUsername}" answered as "${user.username}". Try again in a moment, or contact support to reset this cluster's setup.`,
		);
	}
	if (user.role?.permission?.super_user !== true) {
		throw new Error(
			`Couldn't finish setup: "${desiredUsername}" can sign in, but the cluster doesn't report it as a super user. Contact support to reset this cluster's setup.`,
		);
	}
}

/** A sign-out of the cluster since the guard was made stops setup before its next write and before the PATCH. */
function signOutGuard(clusterId: string) {
	const signOutGeneration = authStore.getSignOutGeneration(clusterId);
	const signedOut = () => authStore.getSignOutGeneration(clusterId) !== signOutGeneration;
	return {
		signedOut,
		throwIfSignedOut: () => {
			if (signedOut()) {
				throw new Error("Couldn't finish setup: the cluster was signed out while it ran. Sign in and try again.");
			}
		},
	};
}

const isSuperUser = (user: LocalUser) => user.role?.permission?.super_user === true;
const isActiveAdmin = (user: LocalUser) => isSuperUser(user) && !!user.active;

/** The form's user when it already exists, to adopt. Throws when it is anything but an active super user. */
function activeAdminNamed(users: LocalUser[], desiredUsername: string): LocalUser | undefined {
	const existing = users.find((user) => user.username === desiredUsername);
	// Setting a password does not activate a user, so an inactive one could never sign in afterwards.
	if (existing && !isActiveAdmin(existing)) {
		throw new Error(
			`Couldn't finish setup: "${desiredUsername}" already exists on this cluster but isn't an active super user. Choose another username.`,
		);
	}
	return existing;
}

/**
 * The temporary-password path only drops the setup account, so it finishes with the admin an earlier attempt created,
 * never beside it: a second name would leave a super user nobody meant to keep. Two overlapping attempts can each leave
 * one, and either may then finish.
 */
function existingAdminFor(users: LocalUser[], desiredUsername: string): LocalUser | undefined {
	const admins = users.filter((user) => isActiveAdmin(user) && user.username !== defaultClusterUsername);
	const [earlierAdmin] = admins;
	if (earlierAdmin && !admins.some((user) => user.username === desiredUsername)) {
		throw new Error(
			`Couldn't finish setup: this cluster's admin user is already "${earlierAdmin.username}". Enter that username to finish.`,
		);
	}
	return activeAdminNamed(users, desiredUsername);
}

/**
 * `add_user` found the form's admin already there: an earlier attempt's copy reached the node after setup's list. The
 * setup account still signs in, so it sets the typed password, and the sign-in that follows proves it. Signing in first
 * instead would not tell the admin apart where Fabric Connect is the fallback: it still resolves to the setup account.
 */
async function adoptExistingAdmin(
	{ desiredUsername, newPassword, instanceClient }: Pick<FormCredentials, 'desiredUsername' | 'newPassword'> & {
		instanceClient: AxiosInstance;
	},
): Promise<void> {
	if (!existingAdminFor(await getListUsers({ instanceClient }), desiredUsername)) {
		throw new Error(
			`Couldn't finish setup: "${desiredUsername}" already exists on this cluster but the user list doesn't show it. Try again.`,
		);
	}
	await onAlterUser({ username: desiredUsername, password: newPassword, instanceClient });
}

/** See "An interrupted setup finishes from the admin it already created" in `src/features/cluster/DESIGN.md`. */
async function finishInterruptedSetup({
	clusterId,
	operationsUrl,
	initialUsername,
	desiredUsername,
	newPassword,
}: Pick<
	InstanceResetPasswordParams,
	'clusterId' | 'operationsUrl' | 'initialUsername' | 'desiredUsername' | 'newPassword'
>): Promise<InstanceResetPasswordResponse> {
	const signInAsAdmin = () => signInWithFormCredentials({ clusterId, operationsUrl, desiredUsername, newPassword });
	try {
		const { message, user } = await signInAsAdmin();
		assertSignedInAsAdmin(user, desiredUsername);
		await resetPasswordUpdater(clusterId);
		return { message, user };
	} catch (err) {
		if (!isLoginRefused(err)) {
			throw err;
		}
	}

	let user: LocalUser;
	try {
		user = await authStore.establishFabricConnectAuth({ id: clusterId, operationsUrl });
	} catch (err) {
		throw new Error(
			`Couldn't finish setup: the password you entered doesn't sign in as "${desiredUsername}", and Fabric Connect couldn't reach the cluster to finish instead. Try again, or contact support to reset this cluster's setup.`,
			{ cause: err },
		);
	}
	// While the setup account exists, Fabric Connect resolves to it: Harper's first super user.
	if (user.username === initialUsername || user.role?.permission?.super_user !== true) {
		throw new Error(
			`Couldn't finish setup: Fabric Connect signs in as "${user.username}", not as an admin user setup created. Contact support to reset this cluster's setup.`,
		);
	}
	if (user.username !== desiredUsername) {
		throw new Error(
			`Couldn't finish setup: this cluster's admin user is already "${user.username}". Enter that username to finish.`,
		);
	}
	await onAlterUser({
		username: desiredUsername,
		password: newPassword,
		instanceClient: getInstanceClient({ id: clusterId, operationsUrl }),
	});
	await resetPasswordUpdater(clusterId);
	try {
		const direct = await signInAsAdmin();
		if (!direct.instanceClient) {
			authStore.flagForFabricConnect(clusterId, false);
		} else if (direct.user.username !== desiredUsername) {
			// Login's own Fabric Connect fallback reached an instance the earlier drop has not replicated to.
			authStore.signOutLocally(clusterId);
			return { message: direct.message, user: null };
		}
		return { message: direct.message, user: direct.user };
	} catch (error) {
		// The instance the cluster's address reached may not have the new password yet; Fabric Connect still works.
		console.debug('Could not sign in directly after finishing setup', error instanceof Error ? error.message : error);
		return { message: 'Login successful', user };
	}
}

export function useInstanceResetPasswordMutation() {
	const queryClient = useQueryClient();
	return useMutation<InstanceResetPasswordResponse, Error, InstanceResetPasswordParams>({
		mutationFn: (params) => onInstanceResetPassword(queryClient, params),
	});
}
