import { ContactUs } from '@/components/ContactUs';
import { SubNavSimpleLayout } from '@/components/SubNavSimpleLayout';
import { TextLoadingSkeleton } from '@/components/TextLoadingSkeleton';
import { Button } from '@/components/ui/button';
import { SubmitErrorMessage } from '@/features/auth/components/SubmitErrorMessage';
import { ChangeRequestPayment, hasUsablePaymentMethod } from '@/features/changeRequests/ChangeRequestPayment';
import { ChangeSummary } from '@/features/changeRequests/ChangeSummary';
import {
	approveClusterChangeRequest,
	cancelClusterChangeRequest,
	changedClusterId,
	type ChangeRequestLookup,
	changeRequestQueryKey,
	type ClusterChangeRequest,
	clusterChangeRequestQueryOptions,
	expectedMonthlyUsd,
	lacksShownPrice,
} from '@/features/changeRequests/clusterChangeRequest';
import { forgetPaymentReturn } from '@/features/changeRequests/paymentReturn';
import { getClusterInfoQueryOptions } from '@/features/cluster/queries/getClusterInfoQuery';
import { ClusterProgress } from '@/features/clusters/components/ClusterProgress';
import { getOrganizationQueryOptions } from '@/features/organization/queries/getOrganizationQuery';
import { useOrganizationPermissions } from '@/hooks/usePermissions';
import { reportUnlessOffline } from '@/integrations/api/offlineError';
import { errorStatus } from '@/lib/errorStatus';
import { describeError } from '@/react-query/queryClient';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { isAxiosError } from 'axios';
import { ReactNode, useEffect, useRef, useState } from 'react';

const BACK_TO_AGENT = 'You can go back to your agent; it will see this change.';

function formatInstant(at: number) {
	return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function isWaiting(changeRequest: ClusterChangeRequest, now: number) {
	return changeRequest.status === 'PENDING' && !isPastExpiry(changeRequest, now);
}

function isPastExpiry(changeRequest: ClusterChangeRequest, now: number) {
	return changeRequest.expiresAt !== undefined && changeRequest.expiresAt <= now;
}

/** A clock that ticks once `at` passes, so a pending request turns expired on screen without a reload. */
function useNowPassing(at: number | undefined) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (at === undefined || at <= now) {
			return;
		}
		// From the real clock, not `now`, which may date from an earlier render. setTimeout's delay is a signed 32-bit
		// number; a longer wait would fire at once.
		const delay = Math.min(Math.max(at - Date.now(), 0) + 50, 2 ** 31 - 1);
		const timer = setTimeout(() => setNow(Date.now()), delay);
		return () => clearTimeout(timer);
	}, [at, now]);
	return now;
}

/**
 * Why approving or cancelling failed, in words for this page. The request is read again after every failure, so the
 * page beneath already shows where it stands; this says what happened to the click.
 */
function describeDecisionFailure(error: unknown, action: 'approve' | 'cancel'): string {
	const status = errorStatus(error);
	const data = isAxiosError(error) ? error.response?.data : undefined;
	const reason = [data?.title, data?.message].find((text) => typeof text === 'string' && text.trim() !== '');
	if (status === 402) {
		// Not always the card: an organization with an unpaid invoice is refused too, and central-manager says which.
		return reason ?? 'Harper Fabric needs a payment method that works before it can apply this change.';
	}
	if (status === 409) {
		// Central-manager says why when it can, such as a cluster that changed since the request was prepared.
		return reason
			?? 'This change request is no longer waiting for you, so nothing was done. It shows where it stands now.';
	}
	if (isAxiosError(error) && !error.response) {
		return action === 'approve'
			? "Studio lost Harper Fabric's answer, so the change may or may not have been applied. Studio checks the request again; approving again is safe, since Harper Fabric applies a change only once."
			: "Studio lost Harper Fabric's answer, so the request may or may not be cancelled. Studio checks it again.";
	}
	return describeError(error).message;
}

/** Statuses that are an answer, not a fault: they are shown on the page and not reported. */
function isExpectedRefusal(error: unknown) {
	const status = errorStatus(error);
	return status === 402 || status === 404 || status === 409;
}

function Centered({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<div className="mx-auto flex max-w-xl flex-col gap-4 py-8">
			<h1 className="text-2xl">{title}</h1>
			{children}
		</div>
	);
}

function ClustersLink({ organizationId }: { organizationId: string }) {
	return (
		<Link to="/$organizationId" params={{ organizationId }}>
			<Button type="button" variant="defaultOutline">Go to your clusters</Button>
		</Link>
	);
}

function NotFound({ organizationId }: { organizationId: string }) {
	return (
		<Centered title="Change request not found">
			<p>
				This link doesn't lead to a change request you can open. It may have been prepared for another account, or the
				link may be incomplete. Ask your agent for a new link.
			</p>
			<div>
				<ClustersLink organizationId={organizationId} />
			</div>
		</Centered>
	);
}

/** The new cluster's page, which also has its setup steps; or a changed cluster's scaling page, which shows the update. */
function ClusterLinks({ changeRequest }: { changeRequest: ClusterChangeRequest }) {
	const clusterId = changedClusterId(changeRequest);
	if (!clusterId) {
		return <ClustersLink organizationId={changeRequest.organizationId} />;
	}
	const params = { organizationId: changeRequest.organizationId, clusterId };
	return changeRequest.kind === 'UPDATE'
		? (
			<Link to="/$organizationId/$clusterId/scaling" params={params}>
				<Button type="button" variant="positiveOutline">View the update</Button>
			</Link>
		)
		: (
			<Link to="/$organizationId/$clusterId" params={params}>
				<Button type="button" variant="positiveOutline">Open the cluster</Button>
			</Link>
		);
}

function AppliedProgress({ clusterId }: { clusterId: string }) {
	// Someone who may approve a change need not be able to read the cluster; then there is no bar, and no toast.
	// Every observer of the cluster query carries this meta: a poll without it would toast the 403.
	const options = getClusterInfoQueryOptions(clusterId, 5_000);
	const { data: cluster } = useQuery({ ...options, meta: { ...options.meta, refusalIsAnAnswer: true } });
	return cluster
		? <ClusterProgress cluster={cluster} forceProgressBarVisible={true} refusalIsAnAnswer={true} />
		: null;
}

function Outcome({ changeRequest }: { changeRequest: ClusterChangeRequest }) {
	const clusterId = changedClusterId(changeRequest);
	const creating = changeRequest.kind === 'CREATE';
	switch (changeRequest.status) {
		case 'APPLYING':
			return changeRequest.outcomeUnknown
				? (
					<div role="status" className="flex flex-col gap-2">
						<h2 className="text-xl">Applying, outcome not yet known</h2>
						<p className="text-sm text-muted-foreground">
							Harper Fabric started this change over half an hour ago and hasn't seen it finish. This page keeps
							checking; <ContactUs /> if it stays this way.
						</p>
					</div>
				)
				: (
					<div role="status" className="flex flex-col gap-2">
						<h2 className="text-xl">Applying the change…</h2>
						<p className="text-sm text-muted-foreground">
							This page updates on its own once Harper Fabric has started it.
						</p>
					</div>
				);
		case 'APPLIED':
			return (
				<div role="status" className="flex flex-col gap-4">
					<h2 className="text-xl">{creating ? 'Your cluster is being created' : 'Your cluster is being updated'}</h2>
					{clusterId && <AppliedProgress clusterId={clusterId} />}
					<p>{BACK_TO_AGENT}</p>
					<div>
						<ClusterLinks changeRequest={changeRequest} />
					</div>
				</div>
			);
		case 'FAILED':
			return (
				<div role="status" className="flex flex-col gap-4">
					<h2 className="text-xl">The change didn't go through</h2>
					<SubmitErrorMessage
						message={changeRequest.error ?? 'Harper Fabric did not say why.'}
						suggestSupport={true}
					/>
					<p>Your agent will see that it failed, and can prepare the change again.</p>
					{clusterId && (
						<div>
							<ClusterLinks changeRequest={changeRequest} />
						</div>
					)}
				</div>
			);
		case 'CANCELLED':
			return (
				<div role="status" className="flex flex-col gap-4">
					<h2 className="text-xl">This change request was cancelled</h2>
					<p>
						Nothing was changed or charged. {changeRequest.decidedAt !== undefined
							&& `Cancelled ${formatInstant(changeRequest.decidedAt)}. `}You can go back to your agent; it will see that
						it was cancelled.
					</p>
					<div>
						<ClusterLinks changeRequest={changeRequest} />
					</div>
				</div>
			);
		case 'EXPIRED':
		case 'PENDING':
			// A pending request only reaches here once its expiry has passed on this clock.
			return (
				<div role="status" className="flex flex-col gap-4">
					<h2 className="text-xl">This change request expired</h2>
					<p>
						Nothing was changed or charged.{changeRequest.expiresAt !== undefined
							&& ` It expired ${formatInstant(changeRequest.expiresAt)}.`} Ask your agent to prepare the change again.
					</p>
					<div>
						<ClusterLinks changeRequest={changeRequest} />
					</div>
				</div>
			);
	}
}

export function ChangeRequestPage() {
	const { organizationId, changeRequestId }: { organizationId: string; changeRequestId: string } = useParams({
		strict: false,
	});
	const queryClient = useQueryClient();
	const { data: lookup, error, isPending, refetch, isRefetching } = useQuery(
		clusterChangeRequestQueryOptions(changeRequestId),
	);
	const { data: organization } = useQuery(getOrganizationQueryOptions(organizationId));
	const { update: canManageBilling } = useOrganizationPermissions(organizationId);
	const [replacingPaymentMethod, setReplacingPaymentMethod] = useState(false);
	const changeRequest = lookup?.found ? lookup.changeRequest : undefined;
	const now = useNowPassing(changeRequest?.status === 'PENDING' ? changeRequest.expiresAt : undefined);

	// Back from a bank's authorization page lands here, so a return noted for that payment is moot.
	useEffect(() => forgetPaymentReturn(), []);

	// Once per expiry: central-manager may still say PENDING for a while (a clock ahead of its own, or a sweep that
	// expires requests later), and reading again on every render would send one GET after another until it agrees.
	const readAtExpiry = useRef<string | undefined>(undefined);
	const expiredHere = changeRequest?.status === 'PENDING' && isPastExpiry(changeRequest, now);
	const expiryKey = expiredHere ? `${changeRequestId}@${changeRequest.expiresAt}` : undefined;
	useEffect(function readAgainOnceExpired() {
		if (expiryKey && readAtExpiry.current !== expiryKey) {
			readAtExpiry.current = expiryKey;
			void queryClient.invalidateQueries({ queryKey: changeRequestQueryKey(changeRequestId), exact: true });
		}
	}, [expiryKey, changeRequestId, queryClient]);

	// Returned, so both buttons stay off until the page shows where the request stands.
	const readAgain = () =>
		queryClient.invalidateQueries({ queryKey: changeRequestQueryKey(changeRequestId), exact: true });
	const settle = (answer: ClusterChangeRequest) => {
		const lookup: ChangeRequestLookup = { found: true, changeRequest: answer };
		queryClient.setQueryData(changeRequestQueryKey(changeRequestId), lookup);
		return readAgain();
	};
	const decisionOptions = {
		meta: { skipGlobalErrorToast: true },
		onError: (failure: unknown) => {
			if (!isExpectedRefusal(failure)) {
				reportUnlessOffline(failure);
			}
			return readAgain();
		},
	};
	const approve = useMutation({
		...decisionOptions,
		mutationFn: (shownMonthlyUsd: number | undefined) => approveClusterChangeRequest(changeRequestId, shownMonthlyUsd),
		onSuccess: (answer) => {
			void queryClient.invalidateQueries({
				queryKey: getOrganizationQueryOptions(organizationId).queryKey,
				exact: true,
			});
			return settle(answer);
		},
	});
	const cancel = useMutation({
		...decisionOptions,
		mutationFn: () => cancelClusterChangeRequest(changeRequestId),
		onSuccess: settle,
	});

	let content: ReactNode;
	if (isPending) {
		// Nothing about the change shows before central-manager has answered for it.
		content = (
			<div aria-busy="true" aria-label="Loading the change request" className="py-8">
				<TextLoadingSkeleton className="w-64" />
				<TextLoadingSkeleton className="w-48" />
			</div>
		);
	} else if (!lookup) {
		content = (
			<Centered title="Studio couldn't load this change request">
				<SubmitErrorMessage message={describeError(error).message} />
				<div>
					<Button type="button" variant="defaultOutline" disabled={isRefetching} onClick={() => void refetch()}>
						Try again
					</Button>
				</div>
			</Centered>
		);
	} else if (!changeRequest || changeRequest.organizationId !== organizationId) {
		// A request under another organization's link would put that organization's billing beside it.
		content = <NotFound organizationId={organizationId} />;
	} else {
		const { contractedRate } = changeRequest;
		const unpriced = lacksShownPrice(changeRequest);
		const waiting = isWaiting(changeRequest, now);
		const deciding = approve.isPending || cancel.isPending;
		const refusedForPayment = errorStatus(approve.error) === 402 || changeRequest.errorStatus === 402;
		// Central-manager says whether approving needs a card; a priced change shows the one that will pay.
		const needsPayment = !contractedRate && !unpriced
			&& ((changeRequest.price?.monthlyUsd ?? 0) > 0 || changeRequest.hasPaymentMethod === false || refusedForPayment);
		const hasPaymentMethod = !needsPayment || hasUsablePaymentMethod(changeRequest, organization);
		const decisionError = approve.error ?? cancel.error;
		const lastRefusal = !decisionError && changeRequest.error
			? `The last approval didn't go through: ${changeRequest.error}`
			: undefined;
		const creating = changeRequest.kind === 'CREATE';
		content = (
			<div className="mx-auto flex max-w-4xl flex-col gap-8 py-4">
				<header className="flex flex-col gap-2">
					<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						Prepared by your agent
					</p>
					<h1 className="text-2xl">{creating ? 'Create a cluster' : 'Change a cluster'}</h1>
					{waiting && (
						<p className="text-sm text-muted-foreground">
							Review the change and its price. Nothing happens until you approve it
							{changeRequest.expiresAt !== undefined
								&& `, and this request expires ${formatInstant(changeRequest.expiresAt)}`}.
						</p>
					)}
				</header>
				<ChangeSummary changeRequest={changeRequest} contractedRate={contractedRate} />
				{waiting
					? (
						<>
							{needsPayment && (
								<ChangeRequestPayment
									canManageBilling={canManageBilling}
									changeRequest={changeRequest}
									hasPaymentMethod={hasPaymentMethod}
									onReplacingPaymentMethod={setReplacingPaymentMethod}
								/>
							)}
							{approve.isPending && (
								<p role="status" className="text-sm">
									Applying the change. This can take a minute; keep this page open.
								</p>
							)}
							{lastRefusal && !deciding && <SubmitErrorMessage message={lastRefusal} />}
							{decisionError && !deciding && (
								<SubmitErrorMessage
									message={describeDecisionFailure(decisionError, approve.error ? 'approve' : 'cancel')}
								/>
							)}
							<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
								<Button
									type="button"
									variant="destructiveOutline"
									disabled={deciding}
									onClick={() => {
										approve.reset();
										cancel.mutate();
									}}
								>
									Cancel change
								</Button>
								<Button
									type="button"
									variant="submit"
									disabled={deciding || unpriced || !hasPaymentMethod || replacingPaymentMethod}
									onClick={() => {
										cancel.reset();
										approve.mutate(expectedMonthlyUsd(changeRequest));
									}}
								>
									{needsPayment ? 'Approve and pay' : 'Approve'}
								</Button>
							</div>
						</>
					)
					: <Outcome changeRequest={changeRequest} />}
			</div>
		);
	}

	return <SubNavSimpleLayout>{content}</SubNavSimpleLayout>;
}
