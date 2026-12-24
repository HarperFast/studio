import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
	AUDIT_PAGE_SIZE,
	auditPageQueryOptions,
	AuditRow,
	removeAuditPages,
} from '@/features/admin/audit/auditAdminApi';
import { ChangeColumn, changeColumns, changeRows, HIDDEN } from '@/features/admin/audit/auditChanges';
import {
	AUDIT_ACTIONS,
	AUDIT_TEXT_FILTERS,
	AuditAction,
	AuditSearch,
	validateAuditSearch,
} from '@/features/admin/audit/auditSearch';
import { AdminLoadError } from '@/features/admin/components/AdminLoadError';
import { adminRedirectFor } from '@/features/admin/components/AdminShell';
import { Timestamp } from '@/features/admin/workflows/components/WorkflowBits';
import { useCloudAuth } from '@/hooks/useAuth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { FormEvent, Fragment, ReactNode, useEffect, useState } from 'react';

const ANY = 'any';
let visits = 0;

const ACTION_BADGE: Record<AuditAction, 'success' | 'secondary' | 'destructive' | 'warning'> = {
	CREATE: 'success',
	UPDATE: 'secondary',
	DELETE: 'destructive',
	OPERATION: 'warning',
};

function ActionBadge({ action }: { action: string }) {
	return <Badge variant={ACTION_BADGE[action as AuditAction] ?? 'outline'}>{action}</Badge>;
}

function RecordId({ table, recordId }: { table: string | null; recordId: string }): ReactNode {
	const { user } = useCloudAuth();
	const className = 'underline underline-offset-2';
	// Linked only where the viewer may open the page; the admin guard would bounce them, filters lost.
	const opens = (path: string) => adminRedirectFor(user, path) === null;
	if ((table === 'User' || table === 'hdb_user') && opens('/admin/users')) {
		return <Link to="/admin/users/$userId" params={{ userId: recordId }} className={className}>{recordId}</Link>;
	}
	if (table === 'Workflow' && opens('/admin/workflows')) {
		return (
			<Link to="/admin/workflows/$workflowId" params={{ workflowId: recordId }} className={className}>
				{recordId}
			</Link>
		);
	}
	if (table === 'AgentRun' && opens('/admin/agent')) {
		return <Link to="/admin/agent/$runId" params={{ runId: recordId }} className={className}>{recordId}</Link>;
	}
	return recordId;
}

function ChangeValue({ present, value }: { present: boolean; value: unknown }) {
	if (!present) { return <span className="text-muted-foreground">—</span>; }
	if (value === HIDDEN) {
		return <span className="italic text-muted-foreground" title="Credentials are never shown">hidden</span>;
	}
	if (value === null) { return <span className="font-mono text-muted-foreground">null</span>; }
	if (typeof value === 'object') {
		return (
			<pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">
				{JSON.stringify(value, (_key, item) => item === HIDDEN ? '‹hidden›' : item, 2)}
			</pre>
		);
	}
	// Quoted, so a change of type alone (`10` to `"10"`) shows.
	return (
		<span className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
			{typeof value === 'string' ? `"${value}"` : String(value)}
		</span>
	);
}

const CHANGE_CAPTION: Record<string, string> = {
	CREATE: 'Created with',
	UPDATE: 'Changed attributes',
	DELETE: 'The record as it was deleted',
	OPERATION: 'Started with this request',
};

function columnLabel(action: string, column: ChangeColumn, columns: ChangeColumn[]): string {
	if (action === 'OPERATION' && column === 'after') { return 'Requested'; }
	if (columns.length === 1) { return 'Value'; }
	return column === 'before' ? 'Before' : 'After';
}

function Changes({ entry }: { entry: AuditRow }) {
	const columns = changeColumns(entry);
	const rows = changeRows(entry).filter((row) => columns.some((column) => column in row));
	if (!rows.length) {
		return <p className="text-xs text-muted-foreground">No attributes were recorded for this entry.</p>;
	}
	return (
		<section aria-label={`Changes for ${entry.id}`}>
			<p className="mb-2 text-xs font-medium text-muted-foreground">{CHANGE_CAPTION[entry.action] ?? 'Recorded'}</p>
			<Table className="text-xs [&_td]:align-top [&_td]:whitespace-normal">
				<TableHeader>
					<TableRow>
						<TableHead>Attribute</TableHead>
						{columns.map((column) => <TableHead key={column}>{columnLabel(entry.action, column, columns)}</TableHead>)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => (
						<TableRow key={row.attribute}>
							<TableCell className="font-mono">{row.attribute}</TableCell>
							{columns.map((column) => (
								<TableCell key={column} className="min-w-40 max-w-md">
									<ChangeValue present={column in row} value={row[column]} />
								</TableCell>
							))}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</section>
	);
}

function AuditTable({ rows }: { rows: AuditRow[] }) {
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
	const toggle = (id: string) =>
		setOpen((previous) => {
			const next = new Set(previous);
			if (!next.delete(id)) { next.add(id); }
			return next;
		});

	return (
		<div className="overflow-x-auto rounded-xl border bg-card/60 px-2 [&_th]:h-11 [&_th]:text-[11px] [&_th]:font-medium [&_th]:uppercase [&_th]:tracking-wider">
			<Table className="min-w-[52rem] [&>tbody>tr>td]:py-3 [&>tbody>tr>td]:align-top [&>tbody>tr>td]:text-xs">
				<TableHeader>
					<TableRow>
						<TableHead className="w-0">
							<span className="sr-only">Changes</span>
						</TableHead>
						<TableHead>When</TableHead>
						<TableHead>Staff member</TableHead>
						<TableHead>Endpoint</TableHead>
						<TableHead>Action</TableHead>
						<TableHead>Record</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => {
						const expanded = open.has(row.id);
						return (
							<Fragment key={row.id}>
								<TableRow>
									<TableCell>
										<Button
											variant="ghost"
											size="icon"
											className="size-7"
											aria-expanded={expanded}
											aria-label={`${expanded ? 'Hide' : 'Show'} changes for ${row.id}`}
											onClick={() => toggle(row.id)}
										>
											{expanded ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />}
										</Button>
									</TableCell>
									<TableCell className="min-w-28 max-w-32 whitespace-normal leading-relaxed">
										<Timestamp value={row.createdAt} />
									</TableCell>
									<TableCell>
										<div className="font-mono">{row.userId}</div>
										{row.apiTokenId && (
											<div className="mt-1 text-muted-foreground">
												via API token <span className="font-mono">{row.apiTokenId}</span>
											</div>
										)}
									</TableCell>
									<TableCell className="font-mono">{row.endpoint}</TableCell>
									<TableCell>
										<ActionBadge action={row.action} />
									</TableCell>
									<TableCell>
										{row.table && <div>{row.table}</div>}
										{row.recordId && (
											<div className="mt-1 font-mono">
												<RecordId table={row.table} recordId={row.recordId} />
											</div>
										)}
										{!row.table && !row.recordId && <span className="text-muted-foreground">—</span>}
									</TableCell>
								</TableRow>
								{expanded && (
									<TableRow className="bg-muted/20 hover:bg-muted/20">
										<TableCell colSpan={6} className="px-4 py-4">
											<Changes entry={row} />
										</TableCell>
									</TableRow>
								)}
							</Fragment>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}

const TEXT_FIELDS: Array<{ name: (typeof AUDIT_TEXT_FILTERS)[number]; label: string; placeholder: string }> = [
	{ name: 'userId', label: 'Staff member', placeholder: 'User id (usr-…)' },
	{ name: 'endpoint', label: 'Endpoint', placeholder: 'Admin/Plan' },
	{ name: 'table', label: 'Table', placeholder: 'Plan' },
	{ name: 'recordId', label: 'Record id', placeholder: 'Record id' },
];

/** Applied on submit: the filters live in the page's URL, so each applied set is one history entry. */
function FilterForm({ search, onApply }: { search: AuditSearch; onApply: (next: AuditSearch) => void }) {
	const [draft, setDraft] = useState<Partial<Record<keyof AuditSearch, string>>>(search);
	const [problem, setProblem] = useState<string | null>(null);
	const update = (changes: typeof draft) => setDraft((previous) => ({ ...previous, ...changes }));

	const submit = (event: FormEvent) => {
		event.preventDefault();
		// A stray space in what was typed goes; an id the URL carried stays exactly as it came.
		const tidied = Object.entries(draft).map(([name, value]) => [
			name,
			value === search[name as keyof AuditSearch] ? value : value?.trim(),
		]);
		const next = validateAuditSearch(Object.fromEntries(tidied));
		// Page URLs reach RUM and third-party pixels, so an address never goes into one.
		if (AUDIT_TEXT_FILTERS.some((name) => next[name]?.includes('@'))) {
			setProblem('Filter by ids, not e-mail addresses.');
			return;
		}
		// A date input accepts years past 9999, which no bound can carry.
		if ((draft.from && !next.from) || (draft.to && !next.to)) {
			setProblem('Pick days up to 9999-12-31.');
			return;
		}
		if (next.from && next.to && next.from > next.to) {
			setProblem('The first day is after the last.');
			return;
		}
		setProblem(null);
		onApply(next);
	};

	// The form remounts when the URL's filters change, but clearing an unfiltered page leaves the URL as it was.
	const clear = () => {
		setDraft({});
		setProblem(null);
		onApply({});
	};

	return (
		<form
			onSubmit={submit}
			aria-label="Filters"
			className="mt-6 rounded-xl border bg-card/70 p-4 shadow-sm"
		>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
				{TEXT_FIELDS.map(({ name, label, placeholder }) => (
					<label key={name} className="flex flex-col gap-1.5">
						<span className="text-xs font-medium text-muted-foreground">{label}</span>
						<Input
							value={draft[name] ?? ''}
							onChange={(event) => update({ [name]: event.target.value })}
							placeholder={placeholder}
						/>
					</label>
				))}
				<div className="flex flex-col gap-1.5">
					<span className="text-xs font-medium text-muted-foreground">Action</span>
					<Select
						value={draft.action ?? ANY}
						onValueChange={(value) => update({ action: value === ANY ? undefined : value })}
					>
						<SelectTrigger aria-label="Action" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ANY}>Any action</SelectItem>
							{AUDIT_ACTIONS.map((action) => <SelectItem key={action} value={action}>{action}</SelectItem>)}
						</SelectContent>
					</Select>
				</div>
				<label className="flex flex-col gap-1.5">
					<span className="text-xs font-medium text-muted-foreground">From (UTC)</span>
					<Input
						type="date"
						max="9999-12-31"
						value={draft.from ?? ''}
						onChange={(event) => update({ from: event.target.value })}
					/>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-xs font-medium text-muted-foreground">To (UTC, included)</span>
					<Input
						type="date"
						max="9999-12-31"
						value={draft.to ?? ''}
						onChange={(event) => update({ to: event.target.value })}
					/>
				</label>
				<div className="flex items-end gap-2">
					<Button type="submit" size="sm">Apply</Button>
					<Button type="button" size="sm" variant="outline" onClick={clear}>Clear</Button>
				</div>
			</div>
			{problem && <p role="alert" className="mt-3 text-sm text-destructive">{problem}</p>}
		</form>
	);
}

export function AuditAdminIndex() {
	// Validated again: the router keeps unknown and invalid params beside the ones the route validated.
	const search = validateAuditSearch(useSearch({ strict: false }) as Record<string, unknown>);
	const navigate = useNavigate();
	const searchKey = JSON.stringify(search);
	const [visit, setVisit] = useState(() => ++visits);
	const queryClient = useQueryClient();
	useEffect(() => () => removeAuditPages(queryClient, visit), [queryClient, visit]);
	const [start, setStart] = useState(0);
	const [pagedKey, setPagedKey] = useState(searchKey);
	if (pagedKey !== searchKey) {
		setPagedKey(searchKey);
		setStart(0);
		setVisit(++visits);
	}
	// This render still holds the old page; asking for it under the new filters would cache a page nobody reads.
	const pageStart = pagedKey === searchKey ? start : 0;
	const { data, error, isLoading } = useQuery(auditPageQueryOptions(search, pageStart, visit));
	const rows = data?.rows ?? [];

	return (
		<div className="min-w-0">
			<h1 className="text-2xl font-semibold tracking-tight">Audit</h1>
			<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
				Every change staff made through central manager's admin endpoints in the last year, newest first: who made it,
				what it touched, and what it was before.
			</p>

			<FilterForm key={searchKey} search={search} onApply={(next) => void navigate({ to: '.', search: next })} />

			<div className="mt-4">
				{isLoading
					? <p className="text-sm text-muted-foreground">Loading the audit history…</p>
					: !data
					? <AdminLoadError what="the audit history" error={error} permissions={['audit:read']} />
					: (
						<>
							{error && <p className="mb-2 text-sm text-destructive">Couldn't refresh; showing what was last read.</p>}
							{rows.length === 0
								? (
									<p className="text-sm text-muted-foreground">
										{start === 0 ? 'No entry matches these filters.' : 'No entry on this page.'}
									</p>
								)
								: <AuditTable key={`${searchKey}:${start}`} rows={rows} />}
						</>
					)}
				{(start > 0 || data?.hasNext) && (
					<div className="mt-3 flex items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={start === 0}
							onClick={() => setStart(Math.max(0, start - AUDIT_PAGE_SIZE))}
						>
							Newer
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={!data?.hasNext}
							onClick={() => setStart(start + AUDIT_PAGE_SIZE)}
						>
							Older
						</Button>
						{rows.length > 0 && (
							<span className="text-xs text-muted-foreground">Entries {start + 1}–{start + rows.length}</span>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
