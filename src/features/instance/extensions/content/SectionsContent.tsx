import { ConfirmDeletionModal } from '@/components/ConfirmDeletionModal';
import { SimpleBrowseDataTable } from '@/components/SimpleBrowseDataTable';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alertDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { CodeBlock } from '@/features/instance/apis/explorer/CodeBlock';
import {
	checkOperationRead,
	checkPageRequest,
	declaredDataSource,
	describePageRequest,
	describeUndeclared,
	getTableCapabilities,
	isDeclared,
	isTableWrite,
} from '@/features/instance/extensions/access';
import { actionRequest, readActionResult, type ShownResult } from '@/features/instance/extensions/actionResult';
import { type ChartPoints, readChartPoints } from '@/features/instance/extensions/chartData';
import { attributeValue, displayText, primitiveValue } from '@/features/instance/extensions/content/displayText';
import { defaultValues, ExtensionFields, findMissingField } from '@/features/instance/extensions/content/fields';
import { MarkdownBody } from '@/features/instance/extensions/content/MarkdownBody';
import { PagedTable } from '@/features/instance/extensions/content/PagedTable';
import { ReadError } from '@/features/instance/extensions/content/ReadError';
import {
	readAgain,
	refreshOptions,
	rereadTable,
	tableQueryKey,
} from '@/features/instance/extensions/content/sectionQueries';
import { useResolveStudioLink } from '@/features/instance/extensions/content/studioLinks';
import {
	EXTENSION_ROW_LIMIT,
	type ExtensionCount,
	type ExtensionDataSource,
	type ExtensionRecord,
	type ExtensionRows,
	PartialWriteError,
	UnconfirmedWriteError,
} from '@/features/instance/extensions/dataSource';
import { ExtensionIcon } from '@/features/instance/extensions/ExtensionIcon';
import type {
	ActionResult,
	ActionsSection,
	ChartSection,
	CodeSection,
	ExtensionAccess,
	ExtensionAction,
	ExtensionColumn,
	ExtensionField,
	ExtensionRequest,
	ExtensionSection,
	FormSection,
	LinkAction,
	LinkSection,
	OperationSource,
	OperationTableSection,
	StatsSection,
	StatValue,
	TableSection,
	UnsupportedNotice,
} from '@/features/instance/extensions/manifest';
import {
	operationRequest,
	readOperationRows,
	readOperationText,
	readRecordList,
	readStatValue,
} from '@/features/instance/extensions/operationData';
import type { StudioLinkTarget } from '@/features/instance/extensions/studioLink';
import { axisTickFormatter } from '@/features/instance/status/analytics/lib/time';
import type { LocalRolePermission } from '@/integrations/api/api.patch';
import { isUnansweredWrite } from '@/integrations/api/unansweredWrite';
import { triggerBlobDownload } from '@/lib/download';
import type { ValueFormatter } from '@/lib/formatValue';
import type { ColumnDef, Row } from '@/lib/table';
import { retryUnlessRejected } from '@/react-query/pollUnlessForbidden';
import { describeError } from '@/react-query/queryClient';
import { type Query, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
	ArrowRightIcon,
	CheckIcon,
	CircleArrowUpIcon,
	DownloadIcon,
	EyeIcon,
	FileWarningIcon,
	MinusIcon,
	PencilOffIcon,
	PlusIcon,
	RefreshCwIcon,
	ShieldOffIcon,
	TriangleAlertIcon,
	UnlinkIcon,
} from 'lucide-react';
import {
	Component,
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from 'react';
import { toast } from 'sonner';

interface SectionProps {
	dataSource: ExtensionDataSource;
	permission: LocalRolePermission | undefined;
	/** The page's declared access, which bounds every request its sections send. */
	access: ExtensionAccess | undefined;
}

/**
 * Draws a page from its description with Studio's own components, so a component gets a consistent,
 * accessible, themed UI without shipping any code to the browser.
 */
export function SectionsContent(
	{ sections, dataSource, permission, access }: SectionProps & { sections: ExtensionSection[] },
) {
	const declared = useMemo(() => declaredDataSource(dataSource, permission, access), [
		dataSource,
		permission,
		access,
	]);
	return (
		<div className="flex flex-col gap-6">
			{sections.map((section, index) => (
				<SectionErrorBoundary key={index} section={section}>
					<SectionView section={section} dataSource={declared} permission={permission} access={access} />
				</SectionErrorBoundary>
			))}
		</div>
	);
}

interface SectionErrorBoundaryState {
	failed: boolean;
	message?: string;
	section?: ExtensionSection;
}

/** One section that fails to render takes only itself down, and a new configuration gets a fresh try. */
class SectionErrorBoundary
	extends Component<{ section: ExtensionSection; children: ReactNode }, SectionErrorBoundaryState>
{
	state: SectionErrorBoundaryState = { failed: false };

	static getDerivedStateFromError(error: unknown): Partial<SectionErrorBoundaryState> {
		return { failed: true, message: error instanceof Error ? error.message : undefined };
	}

	static getDerivedStateFromProps(
		props: { section: ExtensionSection },
		state: SectionErrorBoundaryState,
	): Partial<SectionErrorBoundaryState> | null {
		return state.section === props.section ? null : { failed: false, message: undefined, section: props.section };
	}

	componentDidCatch(error: Error) {
		// Not `console.error`: the root `onCaughtError` already reports this to RUM, which would count it twice.
		console.warn('[extension section] render failed', error);
	}

	render() {
		if (!this.state.failed) {
			return this.props.children;
		}
		const { section } = this.props;
		return (
			<Card role="note" className="py-4 border border-dashed bg-muted/40 shadow-none ring-0">
				<CardContent className="flex items-start gap-3 px-4 text-muted-foreground">
					<TriangleAlertIcon className="size-5 shrink-0 mt-0.5" aria-hidden />
					<div className="grid gap-0.5 min-w-0">
						{'title' in section && section.title && (
							<h2 className="text-sm font-semibold text-foreground">{section.title}</h2>
						)}
						<p className="text-sm font-medium">This section couldn't be shown</p>
						{this.state.message && <p className="text-xs break-words">{this.state.message}</p>}
					</div>
				</CardContent>
			</Card>
		);
	}
}

function SectionView({ section, ...props }: SectionProps & { section: ExtensionSection }) {
	switch (section.type) {
		case 'text':
			return (
				<div className="max-w-3xl">
					{section.title && <h2 className="text-lg font-semibold mb-1">{section.title}</h2>}
					{section.body.split(/\n{2,}/).map((paragraph, index) => (
						<p key={index} className="text-sm text-muted-foreground mb-2">{paragraph}</p>
					))}
				</div>
			);
		case 'markdown':
			return (
				<div className="max-w-3xl">
					{section.title && <h2 className="text-lg font-semibold mb-1">{section.title}</h2>}
					<MarkdownBody markdown={section.body} name={section.title} />
				</div>
			);
		case 'code':
			return <CodeView section={section} {...props} />;
		case 'stats':
			return <StatsView section={section} {...props} />;
		case 'table':
			return section.source
				? <OperationTableView section={section} {...props} />
				: <TableView section={section} {...props} />;
		case 'chart':
			return <ChartView section={section} {...props} />;
		case 'form':
			return <FormView section={section} {...props} />;
		case 'actions':
			return <ActionsView section={section} {...props} />;
		case 'link':
			return <LinkView section={section} />;
		case 'unsupported':
			return <UnsupportedNoticeCard notice={section} subject="section" title={section.title} />;
	}
}

/** The parser's stand-in for a page or section this Studio can't draw, saying why. */
export function UnsupportedNoticeCard({ notice, subject, title }: {
	notice: UnsupportedNotice;
	subject: 'page' | 'section';
	title?: string;
}) {
	const newer = notice.cause === 'newer-studio';
	const Icon = newer ? CircleArrowUpIcon : FileWarningIcon;
	return (
		<Card role="note" className="py-4 border border-dashed bg-muted/40 shadow-none ring-0">
			<CardContent className="flex items-start gap-3 px-4 text-muted-foreground">
				<Icon className="size-5 shrink-0 mt-0.5" aria-hidden />
				<div className="grid gap-0.5">
					{title && <h2 className="text-sm font-semibold text-foreground">{title}</h2>}
					<p className="text-sm font-medium">
						{newer ? `This ${subject} needs a newer version of Studio` : `Studio couldn't read this ${subject}`}
					</p>
					<p className="text-xs">{notice.reason}</p>
				</div>
			</CardContent>
		</Card>
	);
}

/** In place of a section whose read Studio won't send: an undeclared table or operation, or one the role can't run. */
function UnreadCard({ title, reason, detail }: { title?: string; reason: string; detail?: string }) {
	return (
		<Card role="note" className="py-4 border border-dashed bg-muted/40 shadow-none ring-0">
			<CardContent className="flex items-start gap-3 px-4 text-muted-foreground">
				<ShieldOffIcon className="size-5 shrink-0 mt-0.5" aria-hidden />
				<div className="grid gap-0.5 min-w-0">
					{title && <h2 className="text-sm font-semibold text-foreground">{title}</h2>}
					<p className="text-sm font-medium break-words">{reason}</p>
					{detail && <p className="text-xs">{detail}</p>}
				</div>
			</CardContent>
		</Card>
	);
}

/** In place of a section that reads a table its page doesn't declare, which Studio won't send. */
function UndeclaredReadCard({ title, database, table }: { title?: string; database: string; table: string }) {
	return (
		<UnreadCard
			title={title}
			reason={describeUndeclared(database, table, 'read')}
			detail="Studio loads only the tables a page lists in its access."
		/>
	);
}

/**
 * `operation-data`: one operation's answer to one request, so sections reading the same operation with the
 * same args share a single read. Under the data source's id, so an action's success reads it again too.
 */
function operationQueryKey(dataSource: ExtensionDataSource, source: Omit<OperationSource, 'path'>) {
	return [dataSource.id, 'extension-operation', operationRequest(source)] as const;
}

/**
 * `operation-data`: a section's read of a registered operation, through the declared data source (which
 * refuses what {@link checkOperationRead} does). `select` checks the answer's shape for this section, and a
 * throw there is this section's error, not the read's.
 */
function useOperationRead<T>(
	dataSource: ExtensionDataSource,
	source: Omit<OperationSource, 'path'>,
	refreshSeconds: number | undefined,
	select: (answer: unknown) => T,
) {
	return useQuery({
		queryKey: operationQueryKey(dataSource, source),
		queryFn: () => dataSource.readOperation(operationRequest(source)),
		select,
		// As long as a table's rows, unless the section refreshes.
		staleTime: 60_000,
		// Drawn in the section's place, so the global toast would only repeat it.
		meta: { reportsOwnFailure: true },
		...refreshOptions(refreshSeconds),
	});
}

/**
 * Says why a write failed, inline while its form is on screen and as a toast once the user has closed or
 * left it. One that may have landed says so rather than inviting a retry, and reads the page's data again
 * so what the user is told to check is current. These writes skip the global toast, and with it the
 * `console.error` that is how a failed mutation reaches RUM, so this keeps that report.
 */
function reportWriteFailure(failure: unknown, { inline, failed, partly, unconfirmed, refresh }: {
	inline: ((message: string) => void) | undefined;
	/** The toast's title for a definite failure. */
	failed: string;
	/** The toast's title for a write Harper applied to only some of its records. */
	partly?: string;
	unconfirmed: string;
	refresh: () => Promise<unknown>;
}) {
	console.error(failure);
	const unknown = isUnansweredWrite(failure) || failure instanceof UnconfirmedWriteError;
	const partial = failure instanceof PartialWriteError;
	if (unknown || partial) {
		void refresh();
	}
	const message = unknown ? unconfirmed : describeError(failure).message;
	if (inline) {
		inline(message);
	} else if (unknown) {
		toast.warning(unconfirmed);
	} else if (partial) {
		toast.warning(partly ?? failed, { description: message });
	} else {
		toast.error(failed, { description: message });
	}
}

/** Whether a form is still mounted and open when a write settles, which may be after the user left it. */
function useShowing(open: boolean) {
	const showing = useRef(open);
	useEffect(() => {
		showing.current = open;
		return () => {
			showing.current = false;
		};
	}, [open]);
	return showing;
}

function useTableRows(
	dataSource: ExtensionDataSource,
	database: string,
	table: string,
	primaryKey: string,
	attributes: readonly string[],
	refreshSeconds: number | undefined,
	enabled = true,
) {
	return useQuery({
		enabled,
		queryKey: [...tableQueryKey(dataSource, database, table), 'rows', primaryKey, attributes],
		queryFn: () => dataSource.list(database, table, primaryKey, attributes),
		// As long as Browse's reads: up to 1,001 rows shouldn't be read again on every refocus. The page's own
		// writes invalidate it, and Refresh refetches regardless.
		staleTime: 60_000,
		// Drawn in the section's place, so the global toast would only repeat it.
		meta: { reportsOwnFailure: true },
		...refreshOptions(refreshSeconds),
	});
}

/**
 * A table section's rows when the browser can hold them all, which then searches and sorts them. A larger
 * table's are read a page at a time by {@link PagedTable} instead, and it stays that way while on screen.
 */
function useWholeTable(
	section: TableSection,
	dataSource: ExtensionDataSource,
	primaryKey: string,
	attributes: readonly string[],
) {
	const { database, table } = section;
	const queryClient = useQueryClient();
	const sizeKey = useMemo(
		() => [dataSource.id, 'extension-table-size', database, table, primaryKey],
		[dataSource.id, database, table, primaryKey],
	);
	const { refetchInterval } = refreshOptions(section.refreshSeconds);
	const size = useQuery({
		// Once it is large it isn't asked again, so an action that shrinks it doesn't drop the viewer's search.
		enabled: (query) => query.state.data !== true,
		queryKey: sizeKey,
		queryFn: () => dataSource.exceedsRowLimit(database, table, primaryKey),
		staleTime: Infinity,
		// The rows, which carry the section's timer, aren't read until this answers.
		refetchInterval: (query) => query.state.data === undefined && (refetchInterval?.(query) ?? false),
		retry: retryUnlessRejected(),
		meta: { reportsOwnFailure: true },
	});
	const fits = size.data === false;
	const rows = useTableRows(dataSource, database, table, primaryKey, attributes, section.refreshSeconds, fits);
	// The size is asked once, so a table that has grown past the limit since says so here.
	const outgrown = fits && rows.data?.truncated === true;
	useEffect(() => {
		if (outgrown) {
			queryClient.setQueryData(sizeKey, true);
		}
	}, [outgrown, queryClient, sizeKey]);
	const isSmall = fits && !outgrown;
	const read = isSmall ? rows : size;
	return {
		isLarge: size.data === true || outgrown,
		isSmall,
		records: isSmall ? rows.data?.records : undefined,
		isFetching: read.isFetching,
		isError: read.isError,
		error: read.error,
		refetch: () => read.refetch(),
	};
}

/** A table section's columns, each drawn from its own attribute in its format. */
function useRecordColumns(columns: ExtensionColumn[]): ColumnDef<ExtensionRecord>[] {
	const resolveLink = useResolveStudioLink();
	return useMemo(() =>
		columns.map((column) => {
			const target = column.link && resolveLink(column.link).target;
			return {
				id: column.attribute,
				header: column.label,
				// Not null, which the table would sort among the values; it puts undefined last.
				accessorFn: (record: ExtensionRecord) => primitiveValue(attributeValue(record, column.attribute)) ?? undefined,
				cell: ({ row }) => (
					<FormattedCell column={column} value={attributeValue(row.original, column.attribute)} target={target} />
				),
			};
		}), [columns, resolveLink]);
}

/**
 * Says that a column's link can't be read, for whoever wrote it: its values are plain text, as they are for a
 * role that can't open the page.
 */
function UnreadLinksBadge({ columns }: { columns: ExtensionColumn[] }) {
	const link = columns.map((column) => column.link).find((candidate) => candidate?.page === 'unsupported');
	if (link?.page !== 'unsupported') {
		return null;
	}
	return (
		<Badge variant="outline" className="gap-1" title={link.reason}>
			<UnlinkIcon className="size-3" />
			{link.cause === 'newer-studio' ? 'Links need a newer Studio' : 'Links unavailable'}
			<span className="sr-only">{link.reason}</span>
		</Badge>
	);
}

/** What a table section shows or edits, so a row carries nothing else (a page cache's rendered HTML, say). */
function tableAttributes(primaryKey: string, section: TableSection): string[] {
	return [
		...new Set([
			primaryKey,
			...section.columns.map((column) => column.attribute),
			...(section.fields ?? []).map((field) => field.attribute),
		]),
	];
}

function fieldsDiffer(fields: ExtensionField[], a: ExtensionRecord, b: ExtensionRecord): boolean {
	return fields.some((field) => !Object.is(attributeValue(a, field.attribute), attributeValue(b, field.attribute)));
}

/**
 * Whether `record` holds every field the user changed from `opened`. Only those: a field they left alone
 * may differ for reasons that are no edit of theirs, such as another writer's change or a null that a
 * projected read returns for an attribute the form never set.
 */
function holdsEdits(
	fields: ExtensionField[],
	values: ExtensionRecord,
	opened: ExtensionRecord,
	record: ExtensionRecord,
): boolean {
	return fields.every((field) => {
		const value = attributeValue(values, field.attribute);
		return Object.is(value, attributeValue(opened, field.attribute))
			|| Object.is(value, attributeValue(record, field.attribute));
	});
}

/**
 * An update of only the fields the user changed from `record`, the one they opened, and its key. So an
 * attribute the record lacks (which a projected read returns as null) isn't written as null, and another
 * writer's change to a field the user left alone survives.
 */
function changedFields(
	fields: ExtensionField[],
	primaryKey: string,
	values: ExtensionRecord,
	record: ExtensionRecord,
): ExtensionRecord {
	return Object.fromEntries([
		[primaryKey, attributeValue(record, primaryKey)],
		...fields.filter((field) =>
			field.attribute !== primaryKey
			&& !Object.is(attributeValue(values, field.attribute), attributeValue(record, field.attribute))
		)
			.map((field) => [field.attribute, attributeValue(values, field.attribute)]),
	]);
}

/** A new record of the form's fields and its key, so an insert writes nothing the form didn't show. */
function pickFields(fields: ExtensionField[], primaryKey: string, values: ExtensionRecord): ExtensionRecord {
	return Object.fromEntries(
		[primaryKey, ...fields.map((field) => field.attribute)].filter((attribute) => attribute in values).map((
			attribute,
		) => [attribute, values[attribute]]),
	);
}

function formatCount({ count, bound }: ExtensionCount): string {
	const text = count.toLocaleString();
	return bound === 'at-least' ? `${text}+` : bound === 'estimate' ? `~${text}` : text;
}

function StatsView({ section, ...props }: SectionProps & { section: StatsSection }) {
	return (
		<div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
			{/* Keyed by place as well, since two items may share a label. */}
			{section.items.map((item, index) => (
				<Card key={`${index}:${item.label}`} className="py-4">
					<CardContent className="flex items-center gap-3 px-4">
						{item.icon && <ExtensionIcon name={item.icon} className="size-5 text-muted-foreground" />}
						<div className="min-w-0">
							<div className="text-xs text-muted-foreground">{item.label}</div>
							<div className="text-2xl font-semibold break-words">
								<StatValueView value={item.value} refreshSeconds={section.refreshSeconds} {...props} />
							</div>
						</div>
					</CardContent>
				</Card>
			))}
		</div>
	);
}

function StatValueView({ value, refreshSeconds, dataSource, permission, access }: SectionProps & {
	value: StatValue;
	refreshSeconds: number | undefined;
}) {
	switch (value.kind) {
		case 'static':
			return value.value;
		case 'unsupported':
			return <StatDash reason={value.reason} />;
		case 'count':
			return isDeclared(access, value.database, value.table, 'read')
				? <CountValue value={value} dataSource={dataSource} refreshSeconds={refreshSeconds} />
				: <StatDash reason={describeUndeclared(value.database, value.table, 'read')} />;
		case 'operation': {
			const verdict = checkOperationRead(permission, access, operationRequest(value));
			return verdict.allowed
				? <OperationValue value={value} dataSource={dataSource} refreshSeconds={refreshSeconds} />
				: <StatDash reason={asSentence(verdict.reason)} />;
		}
	}
}

function StatDash({ reason }: { reason: string }) {
	return (
		<span className="text-muted-foreground" title={reason}>
			—<span className="sr-only">{reason}</span>
		</span>
	);
}

/**
 * A value read before, drawn muted with why Studio couldn't read it again, so a refreshing stat whose
 * reads now fail never passes off its last value as current.
 */
function StaleValue({ value, error }: { value: ReactNode; error: unknown }) {
	return (
		<>
			<span className="text-muted-foreground">{value}</span>
			<span className="mt-1 flex items-start gap-1 text-xs font-normal text-destructive break-words">
				<TriangleAlertIcon className="size-3.5 shrink-0 mt-0.5" aria-hidden />
				<span>Out of date: Studio couldn't read it again. {describeError(error).message}</span>
			</span>
		</>
	);
}

function CountValue({ value, dataSource, refreshSeconds }: {
	value: Extract<StatValue, { kind: 'count' }>;
	dataSource: ExtensionDataSource;
	refreshSeconds: number | undefined;
}) {
	const { data, isError, error } = useQuery({
		queryKey: [...tableQueryKey(dataSource, value.database, value.table), 'count', value.where ?? null],
		queryFn: () => dataSource.count(value.database, value.table, value.where),
		// Drawn in the stat's place, so the global toast would only repeat it.
		meta: { reportsOwnFailure: true },
		...refreshOptions(refreshSeconds),
	});
	if (!data) {
		return isError
			? <StatDash reason={describeError(error).message} />
			: <span className="text-muted-foreground">…</span>;
	}
	return isError ? <StaleValue value={formatCount(data)} error={error} /> : formatCount(data);
}

/** `operation-data`: one value from a registered operation's answer, as text, or a dash saying why not. */
function OperationValue({ value, dataSource, refreshSeconds }: {
	value: Extract<StatValue, { kind: 'operation' }>;
	dataSource: ExtensionDataSource;
	refreshSeconds: number | undefined;
}) {
	const select = useCallback((answer: unknown) => readStatValue(answer, value), [value]);
	const { data, isError, error } = useOperationRead(dataSource, value, refreshSeconds, select);
	if (!data) {
		return isError
			? <StatDash reason={describeError(error).message} />
			: <span className="text-muted-foreground">…</span>;
	}
	if (!('text' in data)) {
		return <StatDash reason={data.problem} />;
	}
	return isError ? <StaleValue value={data.text} error={error} /> : data.text;
}

/** A section's table is loaded only when its page declares reading it. */
function TableView(props: SectionProps & { section: TableSection }) {
	const { section, access } = props;
	// Keyed by its table, so a configuration that points this section elsewhere doesn't carry an open editor across.
	return isDeclared(access, section.database, section.table, 'read')
		? <DeclaredTableView key={JSON.stringify([section.database, section.table])} {...props} />
		: <UndeclaredReadCard title={section.title} database={section.database} table={section.table} />;
}

const WRITE_ACTIONS = ['insert', 'update', 'delete'] as const;

function DeclaredTableView({ section, dataSource, permission, access }: SectionProps & { section: TableSection }) {
	const primaryKey = section.primaryKey ?? 'id';
	const capabilities = getTableCapabilities(permission, access, section.database, section.table);
	const editable = section.fields !== undefined;
	const canAdd = editable && capabilities.insert;
	const canEdit = editable && capabilities.update;
	const canDelete = editable && capabilities.delete;
	const readOnly = editable && !canAdd && !canEdit && !canDelete;
	// Read-only because the page declares no writes, not because of the viewer's role.
	const writesUndeclared = readOnly
		&& !WRITE_ACTIONS.some((action) => isDeclared(access, section.database, section.table, action));
	const undeclaredWrites =
		`This page doesn't declare insert, update or delete on ${section.database}.${section.table}.`;
	const itemName = section.itemName ?? 'record';

	const attributes = useMemo(() => tableAttributes(primaryKey, section), [primaryKey, section]);
	const { isLarge, isSmall, records, isFetching, isError, error, refetch } = useWholeTable(
		section,
		dataSource,
		primaryKey,
		attributes,
	);
	// Kept after close so the dialog keeps its content while it animates out; `opened` gives each opening
	// fresh form state, even for the same record.
	const [editing, setEditing] = useState<ExtensionRecord | 'new' | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [opened, setOpened] = useState(0);
	const openEditor = (record: ExtensionRecord | 'new') => {
		setEditing(record);
		setOpened((count) => count + 1);
		setDialogOpen(true);
	};

	const columns = useRecordColumns(section.columns);
	const sortableColumns = useMemo(
		() => columns.map((column) => ({ ...column, enableSorting: true, sortUndefined: 'last' as const })),
		[columns],
	);
	const searchLabel = `Search ${section.title?.toLowerCase() ?? 'records'}`;
	const onRowClick = canEdit || canDelete
		? (row: Row<ExtensionRecord>) => openEditor(row.original)
		: undefined;
	const addButton = canAdd && (
		<Button variant="positiveOutline" onClick={() => openEditor('new')}>
			<PlusIcon />
			<span className="capitalize">Add {itemName}</span>
		</Button>
	);

	return (
		<section>
			<SectionHeading title={section.title} description={section.description}>
				<UnreadLinksBadge columns={section.columns} />
				{section.editingUnsupported && (
					<Badge variant="outline" className="gap-1" title={section.editingUnsupported.reason}>
						<PencilOffIcon className="size-3" />
						{section.editingUnsupported.cause === 'newer-studio'
							? 'Editing needs a newer Studio'
							: 'Editing unavailable'}
						<span className="sr-only">{section.editingUnsupported.reason}</span>
					</Badge>
				)}
				{readOnly && (writesUndeclared
					? (
						<Badge variant="outline" className="gap-1" title={undeclaredWrites}>
							<EyeIcon className="size-3" /> Read-only on this page
							<span className="sr-only">{undeclaredWrites}</span>
						</Badge>
					)
					: (
						<Badge variant="outline" className="gap-1">
							<EyeIcon className="size-3" /> Read-only for your role
						</Badge>
					))}
			</SectionHeading>
			{isLarge && (
				<PagedTable
					section={section}
					dataSource={dataSource}
					primaryKey={primaryKey}
					attributes={attributes}
					columns={columns}
					searchLabel={searchLabel}
					onRowClick={onRowClick}
				>
					{addButton}
				</PagedTable>
			)}
			{!isLarge && isError && (
				<div className={records ? 'mb-2' : undefined}>
					<ReadError
						error={error}
						subject={`${section.database}.${section.table}`}
						retrying={isFetching}
						onRetry={refetch}
					/>
				</div>
			)}
			{/* A later refetch that fails keeps the rows already shown, beneath the error. */}
			{!isLarge && (!isError || records) && (
				<SimpleBrowseDataTable
					columns={sortableColumns}
					data={records ?? []}
					isFetching={isFetching}
					// How the table is searched isn't known until its size is.
					filter={isSmall ? { label: searchLabel } : undefined}
					paginated
					onRowClick={onRowClick}
				>
					<Button variant="defaultOutline" onClick={refetch} disabled={isFetching}>
						<RefreshCwIcon />
						<span className="hidden lg:inline-block">Refresh</span>
					</Button>
					{addButton}
				</SimpleBrowseDataTable>
			)}
			{editing && section.fields && (
				<RecordDialog
					key={opened}
					open={dialogOpen}
					section={section}
					fields={section.fields}
					record={editing === 'new' ? undefined : editing}
					dataSource={dataSource}
					canSave={editing === 'new' ? canAdd : canEdit}
					canDelete={editing !== 'new' && canDelete}
					onClose={() => setDialogOpen(false)}
				/>
			)}
		</section>
	);
}

/** `operation-data`: a table read from a registered operation, sent only when its page declares it. */
function OperationTableView(props: SectionProps & { section: OperationTableSection }) {
	const { section, permission, access } = props;
	const verdict = checkOperationRead(permission, access, operationRequest(section.source));
	return verdict.allowed
		? <ReadableOperationTable {...props} />
		: <UnreadCard title={section.title} reason={asSentence(verdict.reason)} />;
}

function ReadableOperationTable({ section, dataSource }: SectionProps & { section: OperationTableSection }) {
	const select = useCallback((answer: unknown) => readOperationRows(answer, section.source), [section.source]);
	const { data, isFetching, isError, error, refetch } = useOperationRead(
		dataSource,
		section.source,
		section.refreshSeconds,
		select,
	);
	const columns = useRecordColumns(section.columns);
	return (
		<section>
			<SectionHeading title={section.title} description={section.description}>
				<UnreadLinksBadge columns={section.columns} />
				{data?.truncated && (
					<Badge variant="outline" title="Search and paging cover only the rows shown">
						First {EXTENSION_ROW_LIMIT.toLocaleString()} rows
					</Badge>
				)}
			</SectionHeading>
			{isError && (
				<div className={data ? 'mb-2' : undefined}>
					<ReadError
						error={error}
						subject={`the ${section.source.operation} operation's answer`}
						retrying={isFetching}
						onRetry={() => refetch()}
					/>
				</div>
			)}
			{(!isError || data) && (
				<SimpleBrowseDataTable
					columns={columns}
					data={data?.records ?? []}
					isFetching={isFetching}
					filter={{ label: `Search ${section.title?.toLowerCase() ?? 'records'}` }}
					paginated
				>
					<Button variant="defaultOutline" onClick={() => refetch()} disabled={isFetching}>
						<RefreshCwIcon />
						<span className="hidden lg:inline-block">Refresh</span>
					</Button>
				</SimpleBrowseDataTable>
			)}
		</section>
	);
}

/** `code`: the manifest's code, or an operation's answer when its page declares it and the role may read it. */
function CodeView(props: SectionProps & { section: CodeSection }) {
	const { section, permission, access } = props;
	// Names its copy button, apart from other sections' where it can.
	const label = section.title ?? section.language ?? 'code';
	let body: ReactNode;
	if (section.source) {
		const verdict = checkOperationRead(permission, access, operationRequest(section.source));
		body = verdict.allowed
			? <OperationCode {...props} source={section.source} label={label} />
			: <UnreadCard reason={asSentence(verdict.reason)} />;
	} else {
		body = <CodeBlock code={section.code} label={label} />;
	}
	return (
		<div className="max-w-3xl grid gap-2">
			{(section.title || section.language || section.description) && (
				<div className="grid gap-1">
					<div className="flex items-center gap-2">
						{section.title && <h2 className="text-lg font-semibold">{section.title}</h2>}
						{section.language && <Badge variant="outline">{section.language}</Badge>}
					</div>
					{section.description && <p className="text-sm text-muted-foreground">{section.description}</p>}
				</div>
			)}
			{body}
		</div>
	);
}

function OperationCode({ source, label, dataSource }: SectionProps & { source: OperationSource; label: string }) {
	const select = useCallback((answer: unknown) => readOperationText(answer, source), [source]);
	const { data, error, isError, isFetching, refetch } = useOperationRead(dataSource, source, undefined, select);
	if (isError) {
		return (
			<ReadError
				error={error}
				subject={`the ${source.operation} operation's answer`}
				retrying={isFetching}
				onRetry={() => refetch()}
			/>
		);
	}
	return data === undefined
		? <div className="h-16 rounded-md border bg-muted/60" aria-busy="true" />
		: <CodeBlock code={data} label={label} />;
}

// Recharts is loaded with the first chart a page draws, not with every component page.
const LineChart = lazy(() =>
	import('@/features/instance/status/analytics/primitives/LineChart').then((module) => ({
		default: module.LineChart,
	}))
);
const StackedAreaChart = lazy(() =>
	import('@/features/instance/status/analytics/primitives/StackedAreaChart').then((module) => ({
		default: module.StackedAreaChart,
	}))
);

/** `chart`: each format a chart may ask for, as the Status tab's formatter writes it. */
const CHART_FORMATTERS: Record<NonNullable<ChartSection['format']>, ValueFormatter | undefined> = {
	number: undefined,
	count: 'count-si',
	percent: 'percent',
	bytes: 'bytes-si',
	duration: 'ms',
};

const CHART_HEIGHT = 240;

/** `chart`: drawn only when its page declares where its points come from, and the role may read it. */
function ChartView(props: SectionProps & { section: ChartSection }) {
	const { section, permission, access } = props;
	if (section.source) {
		const verdict = checkOperationRead(permission, access, operationRequest(section.source));
		return verdict.allowed
			? <OperationChart {...props} source={section.source} />
			: <UnreadCard title={section.title} reason={asSentence(verdict.reason)} />;
	}
	return isDeclared(access, section.database, section.table, 'read')
		? <TableChart {...props} database={section.database} table={section.table} />
		: <UndeclaredReadCard title={section.title} database={section.database} table={section.table} />;
}

function OperationChart({ section, source, dataSource }: SectionProps & {
	section: ChartSection;
	source: OperationSource;
}) {
	const select = useCallback((answer: unknown) => readChartPoints(readRecordList(answer, source), section), [
		source,
		section,
	]);
	const read = useOperationRead(dataSource, source, section.refreshSeconds, select);
	return (
		<ChartCard
			section={section}
			read={read}
			subject={`the ${source.operation} operation's answer`}
			limit={read.data?.truncated && (
				<Badge variant="outline">Latest {EXTENSION_ROW_LIMIT.toLocaleString()} points</Badge>
			)}
			caveat={read.data?.truncated
				&& `The answer held more points than Studio draws, so this chart shows the latest ${EXTENSION_ROW_LIMIT.toLocaleString()}.`}
		/>
	);
}

function TableChart({ section, database, table, dataSource }: SectionProps & {
	section: ChartSection;
	database: string;
	table: string;
}) {
	const primaryKey = section.primaryKey ?? 'id';
	const attributes = useMemo(
		() => [...new Set([primaryKey, section.x, ...section.series.map((series) => series.attribute)])],
		[primaryKey, section.x, section.series],
	);
	const rows = useTableRows(dataSource, database, table, primaryKey, attributes, section.refreshSeconds);
	const points = useMemo(() => rows.data && readChartPoints(rows.data.records, section), [rows.data, section]);
	return (
		<ChartCard
			section={section}
			read={{ ...rows, data: points }}
			subject={`${database}.${table}`}
			limit={rows.data?.truncated && <Badge variant="outline">First {EXTENSION_ROW_LIMIT.toLocaleString()} rows</Badge>}
			caveat={rows.data?.truncated
				&& `Studio reads at most ${EXTENSION_ROW_LIMIT.toLocaleString()} rows of a table, in primary key order, so this chart may not reach the latest, or may be a sample across time.`}
		/>
	);
}

function ChartCard({ section, read, subject, limit, caveat }: {
	section: ChartSection;
	read: {
		data: ChartPoints | undefined;
		error: unknown;
		isError: boolean;
		isFetching: boolean;
		refetch: () => Promise<unknown>;
	};
	subject: string;
	limit: ReactNode;
	/** Why the chart may not show everything, written out: a badge's tooltip reaches neither touch nor keys. */
	caveat: string | false | undefined;
}) {
	const { data, error, isError, isFetching, refetch } = read;
	const Chart = section.style === 'stacked-area' ? StackedAreaChart : LineChart;
	const labels = section.series.map((series) => series.label).join(', ');
	const formatter = section.format ? CHART_FORMATTERS[section.format] : undefined;
	const empty = data !== undefined && data.data.series.every((series) => !series.points.length);
	// Every series shares the same times, so the first spans the window.
	const xTickFormatter = useMemo(() => {
		const points = data?.data.series[0]?.points ?? [];
		return axisTickFormatter(points.length ? points[points.length - 1].x - points[0].x : 0);
	}, [data]);
	return (
		<Card className="gap-3">
			<CardHeader className="flex-row items-start justify-between gap-4">
				<div className="grid gap-1.5">
					{section.title && <h2 data-slot="card-title" className="leading-none text-lg">{section.title}</h2>}
					{section.description && <CardDescription>{section.description}</CardDescription>}
				</div>
				<div className="flex items-center gap-2">
					{limit}
					<Button
						variant="ghost"
						size="icon"
						aria-label={`Refresh ${section.title ?? 'chart'}`}
						onClick={() => refetch()}
						disabled={isFetching}
					>
						<RefreshCwIcon />
					</Button>
				</div>
			</CardHeader>
			<CardContent className="grid gap-2">
				{isError && <ReadError error={error} subject={subject} retrying={isFetching} onRetry={() => refetch()} />}
				{data === undefined
					? !isError && <div style={{ height: CHART_HEIGHT }} aria-busy="true" />
					: empty
					? (
						<p role="status" className="text-sm text-muted-foreground py-8 text-center">
							There are no points to draw yet.
						</p>
					)
					: (
						<Suspense fallback={<div style={{ height: CHART_HEIGHT }} aria-busy="true" />}>
							<Chart
								data={data.data}
								yAxis={{ unit: section.unit ?? '', formatter }}
								height={CHART_HEIGHT}
								ariaLabel={`${section.title ?? 'Chart'}: ${labels} over time`}
								xTickFormatter={xTickFormatter}
							/>
						</Suspense>
					)}
				{caveat && <p className="text-xs text-muted-foreground">{caveat}</p>}
				{data !== undefined && data.skipped > 0 && (
					<p className="text-xs text-muted-foreground">
						{data.skipped === 1
							? "1 record has no time Studio can read, so it isn't drawn."
							: `${data.skipped.toLocaleString()} records have no time Studio can read, so they aren't drawn.`}
					</p>
				)}
				{data !== undefined && data.repeated > 0 && (
					<p className="text-xs text-muted-foreground">
						{data.repeated === 1
							? '1 record shares its time with a later one, so only the later is drawn.'
							: `${data.repeated.toLocaleString()} records share their time with a later one, so only the later are drawn.`}
					</p>
				)}
			</CardContent>
		</Card>
	);
}

function RecordDialog({ open, section, fields, record, dataSource, canSave, canDelete, onClose }: {
	open: boolean;
	section: TableSection;
	fields: ExtensionField[];
	record: ExtensionRecord | undefined;
	dataSource: ExtensionDataSource;
	canSave: boolean;
	canDelete: boolean;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const primaryKey = section.primaryKey ?? 'id';
	const itemName = section.itemName ?? 'record';
	const [values, setValues] = useState<ExtensionRecord>(() => record ?? defaultValues(fields));
	const [error, setError] = useState<string>();
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const invalidate = () => rereadTable(queryClient, tableQueryKey(dataSource, section.database, section.table));

	const showing = useShowing(open);
	const reportFailure = (failure: unknown, failed: string, unconfirmed: string) =>
		reportWriteFailure(failure, {
			inline: showing.current ? setError : undefined,
			failed,
			unconfirmed:
				`Studio couldn't confirm whether the ${itemName} was ${unconfirmed}. Check the table before you try again.`,
			refresh: invalidate,
		});
	const save = useMutation({
		meta: { skipGlobalErrorToast: true },
		// Add inserts, so a taken key fails instead of overwriting that row; Edit updates only the fields the
		// user changed. Each then needs just the permission its button was offered on.
		mutationFn: () =>
			record
				? dataSource.update(
					section.database,
					section.table,
					changedFields(fields, primaryKey, values, record),
					primaryKey,
				)
				: dataSource.insert(section.database, section.table, values, primaryKey),
		onSuccess: async () => {
			await invalidate();
			toast.success(record ? `Saved the ${itemName}` : `Added the ${itemName}`);
		},
		onError: (failure) =>
			record
				? reportFailure(failure, `The ${itemName} wasn't saved`, 'saved')
				: reportFailure(failure, `The ${itemName} wasn't added`, 'added'),
	});
	const remove = useMutation({
		meta: { skipGlobalErrorToast: true },
		mutationFn: () => dataSource.remove(section.database, section.table, attributeValue(record, primaryKey)),
		onSuccess: async () => {
			await invalidate();
			toast.success(`Deleted the ${itemName}`);
		},
		onError: (failure) => {
			setConfirmingDelete(false);
			reportFailure(failure, `The ${itemName} wasn't deleted`, 'deleted');
		},
	});

	const onSubmit = (event: React.FormEvent) => {
		event.preventDefault();
		const missing = findMissingField(fields, values);
		if (missing) {
			setError(`${missing.label} is required.`);
			return;
		}
		// Closing from `mutate`, not the mutation: React Query skips these callbacks once this dialog has
		// unmounted, so a save left running after Cancel can't close the next record's dialog.
		save.mutate(undefined, { onSuccess: onClose });
	};

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			{/* `lg` too: the base dialog's `lg:max-w-2xl` would otherwise make it 672px from 1024px up. */}
			<DialogContent className="sm:max-w-[560px] lg:max-w-[560px]" aria-describedby={undefined}>
				<form onSubmit={onSubmit} className="grid gap-4">
					<DialogTitle className="capitalize">{record ? `Edit ${itemName}` : `Add ${itemName}`}</DialogTitle>
					<ExtensionFields
						fields={fields}
						values={values}
						disabled={!canSave}
						lockedAttribute={record ? primaryKey : undefined}
						idPrefix={`${section.table}-record`}
						onChange={(attribute, value) => {
							setError(undefined);
							setValues((current) => ({ ...current, [attribute]: value }));
						}}
					/>
					{error && <p className="text-sm text-destructive">{error}</p>}
					<DialogFooter className="gap-2 sm:justify-between">
						{canDelete
							? (
								<Button type="button" variant="destructiveOutline" onClick={() => setConfirmingDelete(true)}>
									Delete
								</Button>
							)
							: <span />}
						<div className="flex gap-2">
							<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
							{canSave && <Button type="submit" variant="submit" disabled={save.isPending}>Save</Button>}
						</div>
					</DialogFooter>
				</form>
			</DialogContent>
			<ConfirmDeletionModal
				typeOfThingBeingDeleted={itemName}
				nameOfThingBeingDeleted={displayText(attributeValue(record, section.columns[0]?.attribute ?? primaryKey))}
				isModalOpen={confirmingDelete}
				setIsModalOpen={setConfirmingDelete}
				deletionConfirmed={() => remove.mutate(undefined, { onSuccess: onClose })}
				deletionPending={remove.isPending}
			/>
		</Dialog>
	);
}

/** A form's record is loaded only when its page declares reading the table. */
function FormView(props: SectionProps & { section: FormSection }) {
	const { section, access } = props;
	// Keyed by its record, so unsaved edits never follow the section to another one.
	return isDeclared(access, section.database, section.table, 'read')
		? <DeclaredFormView key={JSON.stringify([section.database, section.table, section.recordId])} {...props} />
		: <UndeclaredReadCard title={section.title} database={section.database} table={section.table} />;
}

interface FormRecord {
	record: ExtensionRecord;
	stored: boolean;
}

function DeclaredFormView({ section, dataSource, permission, access }: SectionProps & { section: FormSection }) {
	const queryClient = useQueryClient();
	const primaryKey = section.primaryKey ?? 'id';
	const tableKey = tableQueryKey(dataSource, section.database, section.table);
	const attributes = useMemo(() => section.fields.map((field) => field.attribute), [section.fields]);
	const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
		queryKey: [...tableKey, 'record', section.recordId, primaryKey, attributes],
		queryFn: async (): Promise<FormRecord> => {
			const stored = await dataSource.get(section.database, section.table, primaryKey, section.recordId, attributes);
			return stored
				? { record: stored, stored: true }
				: { record: { ...defaultValues(section.fields), [primaryKey]: section.recordId }, stored: false };
		},
	});
	const capabilities = getTableCapabilities(permission, access, section.database, section.table);
	const canSave = data?.stored === false ? capabilities.insert : capabilities.update;
	const [values, setValues] = useState<ExtensionRecord>({});
	// The read the user's edits started from, which they are judged and saved against, and a later read
	// that would have replaced unsaved edits, held until the user asks for it.
	const [opened, setOpened] = useState<FormRecord>();
	const [newer, setNewer] = useState<FormRecord>();
	const [saveError, setSaveError] = useState<string>();
	const showing = useShowing(true);
	const open = (next: FormRecord) => {
		setOpened(next);
		setValues(next.record);
		setNewer(undefined);
	};
	if (data && data !== opened && data !== newer) {
		if (!opened || !fieldsDiffer(section.fields, values, opened.record)) {
			open(data);
		} else if (data.stored && holdsEdits(section.fields, values, opened.record, data.record)) {
			// As the user's own save reads back: loading it loses none of their edits, and settles a save Studio
			// couldn't confirm. A record that isn't stored holds no edits, however its defaults compare.
			open(data);
			setSaveError(undefined);
		} else if (data.stored === opened.stored && !fieldsDiffer(section.fields, data.record, opened.record)) {
			// Nothing the form shows changed, so the edits stay without a note.
			setOpened(data);
			setNewer(undefined);
		} else {
			setNewer(data);
		}
	}
	const dirty = opened !== undefined && (!opened.stored || fieldsDiffer(section.fields, values, opened.record));

	const save = useMutation({
		meta: { skipGlobalErrorToast: true },
		mutationFn: () =>
			data?.stored && opened
				? dataSource.update(section.database, section.table, {
					...changedFields(section.fields, primaryKey, values, opened.record),
					[primaryKey]: section.recordId,
				}, primaryKey)
				: dataSource.insert(
					section.database,
					section.table,
					pickFields(section.fields, primaryKey, { ...values, [primaryKey]: section.recordId }),
					primaryKey,
				),
		onSuccess: async () => {
			await rereadTable(queryClient, tableKey);
			toast.success(`Saved ${section.title?.toLowerCase() ?? 'settings'}`);
		},
		onError: (failure) =>
			reportWriteFailure(failure, {
				inline: showing.current ? setSaveError : undefined,
				failed: `Your changes to ${section.title?.toLowerCase() ?? 'the settings'} weren't saved`,
				unconfirmed: "Studio couldn't confirm whether your changes were saved. Check the record before you save again.",
				refresh: () => rereadTable(queryClient, tableKey),
			}),
	});

	return (
		<Card>
			<CardHeader>
				{section.title && <CardTitle>{section.title}</CardTitle>}
				{section.description && <CardDescription>{section.description}</CardDescription>}
			</CardHeader>
			<CardContent className="grid gap-4">
				{isError && (
					<ReadError
						error={error}
						subject={`${section.database}.${section.table}`}
						retrying={isFetching}
						onRetry={() => refetch()}
					/>
				)}
				{/* Nothing read is nothing to edit. A failed refetch keeps the record on show, but not Save. */}
				{(!isError || data) && (
					<form
						className="grid gap-4 max-w-xl"
						onSubmit={(event) => {
							event.preventDefault();
							if (isError) {
								return;
							}
							const missing = findMissingField(section.fields, values);
							if (missing) {
								setSaveError(`${missing.label} is required.`);
								return;
							}
							save.mutate();
						}}
					>
						{newer && (
							<Alert variant="warning" role="status">
								<AlertDescription>
									<p>
										{newer.stored
											? 'This record changed since you opened it.'
											: 'This record was removed since you opened it.'}
										{/* The newer record may need a write this viewer isn't offered, such as the insert that recreates it. */}
										{canSave && (newer.stored
											? ' Saving writes only the fields you changed.'
											: ' Saving creates it again from these values.')}
									</p>
									<Button type="button" variant="defaultOutline" size="sm" onClick={() => open(newer)}>
										Discard my changes and load it
									</Button>
								</AlertDescription>
							</Alert>
						)}
						<ExtensionFields
							fields={section.fields}
							values={values}
							disabled={!canSave || isLoading}
							lockedAttribute={primaryKey}
							idPrefix={`${section.table}-form`}
							onChange={(attribute, value) => {
								setSaveError(undefined);
								setValues((current) => ({ ...current, [attribute]: value }));
							}}
						/>
						{saveError && <p className="text-sm text-destructive">{saveError}</p>}
						{canSave && (
							<div className="flex gap-2">
								<Button type="submit" variant="submit" disabled={!dirty || isError || save.isPending}>Save</Button>
								<Button type="button" variant="ghost" disabled={!dirty} onClick={() => data && open(data)}>
									Discard
								</Button>
							</div>
						)}
					</form>
				)}
			</CardContent>
		</Card>
	);
}

function ActionsView({ section, ...props }: SectionProps & { section: ActionsSection }) {
	return (
		<section>
			<SectionHeading title={section.title} description={section.description} />
			<div className="flex flex-wrap gap-2">
				{/* Keyed by place as well, since two actions may share a label. */}
				{section.actions.map((action, index) =>
					action.link
						? <LinkButton key={`${index}:${action.label}`} link={action} />
						: <ActionButton key={`${index}:${action.label}`} action={action} {...props} />
				)}
			</div>
		</section>
	);
}

/** `link`: why to go to one of Studio's own pages, over the button that opens it. */
function LinkView({ section }: { section: LinkSection }) {
	return (
		<section>
			<SectionHeading title={section.title} description={section.description} />
			<LinkButton link={section} />
		</section>
	);
}

/** `link`: opens the page, or is disabled over the reason the viewer can't. The arrow sets it apart from an action. */
function LinkButton({ link: { label, icon, link } }: { link: LinkSection | LinkAction }) {
	const { target, blocked } = useResolveStudioLink()(link);
	const content = (
		<>
			{icon && <ExtensionIcon name={icon} />}
			{label}
			<ArrowRightIcon aria-hidden />
		</>
	);
	return target
		? (
			<Button asChild variant="defaultOutline">
				<Link {...target}>{content}</Link>
			</Button>
		)
		: <BlockedButton reason={blocked}>{content}</BlockedButton>;
}

/** A disabled button shows no tooltip, so why it is disabled is written under it. */
function BlockedButton({ reason, children }: { reason: string; children: ReactNode }) {
	const noteId = useId();
	return (
		<div className="grid gap-1 justify-items-start">
			<Button variant="defaultOutline" disabled aria-describedby={noteId}>{children}</Button>
			<p id={noteId} className="text-xs text-muted-foreground max-w-60 break-words">{reason}</p>
		</div>
	);
}

/** A reason from {@link checkPageRequest}, as the sentence written beside a button it disables. */
function asSentence(reason: string): string {
	const sentence = reason.charAt(0).toUpperCase() + reason.slice(1);
	return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Query kinds a component page's sections read, under the data source's id. */
const PAGE_QUERY_KINDS = new Set<unknown>(['extension-table', 'extension-operation']);

/**
 * What an action's success reads again: what component pages are showing, now, and the rest of the
 * cluster's data only when next shown, since an action may have written anything but rereading all of it
 * (the page's own configuration included) at once would hold up nothing useful.
 */
function useRefreshAfterAction(dataSource: ExtensionDataSource) {
	const queryClient = useQueryClient();
	return useCallback(() => {
		const shownByPages = (query: Query) => PAGE_QUERY_KINDS.has(query.queryKey[1]);
		return Promise.all([
			readAgain(queryClient, { queryKey: [dataSource.id], predicate: shownByPages }),
			queryClient.invalidateQueries({
				queryKey: [dataSource.id],
				predicate: (query) => !shownByPages(query),
				refetchType: 'none',
			}),
		]);
	}, [queryClient, dataSource.id]);
}

/** Toast titles for an action's failure, as {@link reportWriteFailure} writes them. */
function actionFailure(action: ExtensionAction) {
	return {
		failed: `${action.label} failed`,
		partly: `${action.label} only partly took effect`,
		unconfirmed: `Studio couldn't confirm whether ${action.label} ran. Check whether it took effect before `
			+ 'you run it again, or it may run twice.',
	};
}

function ActionButton(props: SectionProps & { action: ExtensionAction }) {
	const { action, permission, access } = props;
	// An action the viewer's role can't run, such as one needing a grant the page lists as optional, is not
	// offered: the data source would refuse it only after the viewer had confirmed it.
	const verdict = checkPageRequest(permission, access, action.request);
	const blocked = action.unsupported?.reason ?? (verdict.allowed ? undefined : asSentence(verdict.reason));
	// `action-io`: one with inputs or a result opens its own dialog, which shows the request it sends.
	return action.inputs !== undefined || action.result !== undefined
		? <InputsAction {...props} blocked={blocked} />
		: <PlainAction {...props} blocked={blocked} />;
}

function ActionTrigger({ action, blocked, disabled, onClick }: {
	action: ExtensionAction;
	blocked: string | undefined;
	disabled?: boolean;
	onClick: () => void;
}) {
	const noteId = useId();
	return (
		<div className="grid gap-1">
			<Button
				variant={action.variant === 'destructive' ? 'destructiveOutline' : 'defaultOutline'}
				disabled={disabled || blocked !== undefined}
				aria-describedby={blocked && noteId}
				onClick={onClick}
			>
				{action.icon && <ExtensionIcon name={action.icon} />}
				{action.label}
			</Button>
			{/* A disabled button shows no tooltip, so the reason is written out. */}
			{blocked && <p id={noteId} className="text-xs text-muted-foreground max-w-60">{blocked}</p>}
		</div>
	);
}

/** Whether an action asks before it runs: its author said to, it's destructive, or it writes a table. */
function asksFirst(action: ExtensionAction): boolean {
	return action.confirm !== undefined || action.variant === 'destructive'
		|| isTableWrite(action.request.operation);
}

function isAbsoluteUrl(value: string): boolean {
	try {
		new URL(value);
		return true;
	} catch {
		return false;
	}
}

/**
 * Why an input holds what its type can't, as a browser checks a form's on submit, or undefined: a `url`
 * input that isn't a full address, or a `number` one that isn't a number. An action's dialog holds no form
 * (a table result's pagination holds one), so Send checks.
 */
function invalidInput(fields: ExtensionField[], values: ExtensionRecord, idPrefix: string): string | undefined {
	for (const field of fields) {
		const element = document.getElementById(`${idPrefix}-${field.attribute}`);
		const validity = element instanceof HTMLInputElement ? element.validity : undefined;
		const value = attributeValue(values, field.attribute);
		if (
			field.input === 'url' && typeof value === 'string' && value.trim()
			&& (validity?.typeMismatch || !isAbsoluteUrl(value))
		) {
			return `${field.label} needs a full address, such as https://example.com.`;
		}
		if (field.input === 'number' && validity?.badInput) {
			return `${field.label} needs a number.`;
		}
	}
	return undefined;
}

function PlainAction({ action, dataSource, blocked }: SectionProps & {
	action: ExtensionAction;
	blocked: string | undefined;
}) {
	const [confirming, setConfirming] = useState(false);
	const refresh = useRefreshAfterAction(dataSource);
	const run = useMutation({
		// One toast that names the action, not the global one beside it.
		meta: { skipGlobalErrorToast: true },
		// The declared data source refuses anything checkPageRequest does.
		mutationFn: () => dataSource.send(action.request),
		onSuccess: () => {
			// Said at once; what the page shows is read again behind it.
			toast.success(action.successMessage ?? `${action.label}: done`);
			void refresh();
		},
		onError: (failure) => reportWriteFailure(failure, { inline: undefined, ...actionFailure(action), refresh }),
	});
	const destructive = action.variant === 'destructive';
	// A write's author may not have thought to ask, and the request is all the viewer can judge it by.
	const needsConfirm = asksFirst(action);
	return (
		<>
			<ActionTrigger
				action={action}
				blocked={blocked}
				disabled={run.isPending}
				onClick={() => needsConfirm ? setConfirming(true) : run.mutate()}
			/>
			{needsConfirm && (
				<AlertDialog open={confirming} onOpenChange={setConfirming}>
					<AlertDialogContent>
						<AlertDialogHeader className="min-w-0">
							<AlertDialogTitle>{action.label}?</AlertDialogTitle>
							{/* Drawn from the request itself, so the author's text can't misdescribe what is sent. */}
							<AlertDialogDescription asChild>
								<div className="grid gap-2">
									{action.confirm && <p>{action.confirm}</p>}
									<p className="font-medium text-foreground break-words">{describePageRequest(action.request)}</p>
								</div>
							</AlertDialogDescription>
							<pre
								aria-label="Request"
								className="max-h-64 overflow-auto rounded-md border bg-muted p-3 text-left text-xs font-mono"
							>
								{JSON.stringify(action.request, null, 2)}
							</pre>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								className={destructive ? 'bg-destructive text-white hover:bg-destructive/90' : undefined}
								onClick={() => run.mutate()}
							>
								{action.label}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</>
	);
}

/**
 * `action-io`: an action's inputs, the literal request they make (redrawn as they change, so the viewer
 * confirms exactly what is sent), and after it runs, its result. The dialog stays open with the inputs kept,
 * so the viewer can change them and run it again; one without a result closes once it succeeds. What it
 * sends and what came back live here, not in the dialog, so closing the dialog mid-request neither loses
 * the outcome nor lets the action be sent again before it settles: reopened, it shows that request still
 * running, and one that settles while it's closed is reported in a toast, with the result a click away.
 */
function InputsAction({ action, dataSource, permission, access, blocked }: SectionProps & {
	action: ExtensionAction;
	blocked: string | undefined;
}) {
	const inputs = useMemo(() => action.inputs ?? [], [action.inputs]);
	const [values, setValues] = useState<ExtensionRecord>(() => defaultValues(inputs));
	const [error, setError] = useState<string>();
	const [open, setOpen] = useState(false);
	// Set when Enter didn't send, since the action asks first, so the dialog says what does.
	const [pressToRun, setPressToRun] = useState(false);
	// Set once a result widens the dialog, until it opens afresh, so it doesn't narrow while sending again.
	const [keptWide, setKeptWide] = useState(false);
	const idPrefix = useId();
	// Read when a request settles, which may be after the dialog closed or the page went away.
	const openNow = useRef(false);
	const mounted = useShowing(true);
	const show = useCallback((next: boolean) => {
		openNow.current = next;
		setOpen(next);
	}, []);
	const refresh = useRefreshAfterAction(dataSource);
	const request = useMemo(() => actionRequest(action.request, inputs, values), [action.request, inputs, values]);
	const verdict = checkPageRequest(permission, access, request);
	const send = useMutation({
		meta: { skipGlobalErrorToast: true },
		// The declared data source refuses anything checkPageRequest does, inputs and all.
		mutationFn: async (sent: ExtensionRequest) => ({ sent, answer: await dataSource.send(sent) }),
		onSuccess: () => {
			// Shown first; what the page shows is read again behind it.
			void refresh();
			const showing = openNow.current && mounted.current;
			if (!action.result) {
				toast.success(action.successMessage ?? `${action.label}: done`);
				show(false);
			} else if (!showing) {
				toast.success(
					`${action.label} finished`,
					mounted.current ? { action: { label: 'Show result', onClick: () => show(true) } } : undefined,
				);
			}
		},
		onError: (failure) =>
			reportWriteFailure(failure, {
				inline: openNow.current && mounted.current ? setError : undefined,
				...actionFailure(action),
				refresh,
			}),
	});
	const openDialog = () => {
		// Each opening starts from the inputs' defaults, unless a request is still running: then it shows that.
		if (!send.isPending) {
			setValues(defaultValues(inputs));
			setError(undefined);
			setPressToRun(false);
			setKeptWide(false);
			send.reset();
		}
		show(true);
	};
	const trySend = () => {
		if (send.isPending || !verdict.allowed) {
			return;
		}
		const missing = findMissingField(inputs, values);
		const invalid = missing ? `${missing.label} is required.` : invalidInput(inputs, values, idPrefix);
		if (invalid) {
			setError(invalid);
			return;
		}
		setError(undefined);
		setPressToRun(false);
		send.mutate(request);
	};
	// Enter in an input sends, unless the action asks first: then only a click on its button does, which the
	// dialog says.
	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
			event.preventDefault();
			if (asksFirst(action)) {
				setPressToRun(true);
			} else {
				trySend();
			}
		}
	};
	const destructive = action.variant === 'destructive';
	const shown = useMemo(
		() => (action.result && send.data
			? showActionResult(send.data.answer, action.result, send.data.sent.operation)
			: undefined),
		[action.result, send.data],
	);
	// A table, or code with lines the dialog can't hold, gets the room a table section has; inputs alone don't.
	// Sending again clears the last answer until the next arrives, and narrowing meanwhile would move the
	// button just pressed, so the dialog stays as wide as it got until it opens afresh.
	const wideNow = action.result?.kind === 'table' || (shown !== undefined && hasWideLines(shown));
	if (wideNow && !keptWide) {
		setKeptWide(true);
	}
	const wide = wideNow || keptWide;
	return (
		<>
			<ActionTrigger action={action} blocked={blocked} onClick={openDialog} />
			<Dialog open={open} onOpenChange={(next) => !next && show(false)}>
				<DialogContent className={wide ? WIDE_ACTION_DIALOG : ACTION_DIALOG} aria-describedby={undefined}>
					<div className="grid gap-4 min-w-0">
						<DialogTitle>{action.label}</DialogTitle>
						{action.confirm && <p className="text-sm text-muted-foreground">{action.confirm}</p>}
						{/* Not a form: a table result's pagination holds one, and a form can't hold another. */}
						<div className="grid gap-4 min-w-0" onKeyDown={onKeyDown}>
							{inputs.length > 0 && (
								<ExtensionFields
									fields={inputs}
									values={values}
									disabled={send.isPending}
									idPrefix={idPrefix}
									onChange={(attribute, value) => {
										setError(undefined);
										setValues((current) => ({ ...current, [attribute]: value }));
									}}
								/>
							)}
							<div className="grid gap-1.5 min-w-0">
								<p className="text-sm font-medium break-words">{describePageRequest(request)}</p>
								<pre
									aria-label="Request"
									className="max-h-48 overflow-auto rounded-md border bg-muted p-3 text-left text-xs font-mono"
								>
									{JSON.stringify(request, null, 2)}
								</pre>
							</div>
						</div>
						{!verdict.allowed && <p className="text-sm text-destructive">{asSentence(verdict.reason)}</p>}
						{error && <p role="alert" className="text-sm text-destructive break-words">{error}</p>}
						<p aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
							{pressToRun && !error ? `Press ${action.label} to run it.` : ''}
						</p>
						{/* Said to a screen reader, which wouldn't otherwise notice the result appear. */}
						<p role="status" className="sr-only">
							{action.result && send.isSuccess ? `${action.label} finished.` : ''}
						</p>
						{action.result && shown && (
							<ActionResultView key={send.submittedAt} action={action} result={action.result} shown={shown} />
						)}
						<DialogFooter className="gap-2">
							<Button type="button" variant="ghost" onClick={() => show(false)}>
								{send.data ? 'Close' : 'Cancel'}
							</Button>
							<Button
								type="button"
								variant={destructive ? 'destructive' : 'submit'}
								disabled={send.isPending || !verdict.allowed}
								onClick={trySend}
							>
								{action.icon && <ExtensionIcon name={action.icon} />}
								{action.label}
							</Button>
						</DialogFooter>
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}

/**
 * The base dialog caps itself at `lg:max-w-2xl`, so each width names `lg` too, and keeps its margin on a
 * narrow screen. An action's dialog is 720px, as its inputs and request need; one showing a table, or code
 * wider than that holds, is as wide as the page lets it be, as a table section is, to 72rem.
 */
const ACTION_DIALOG = 'sm:max-w-[min(720px,calc(100%-2rem))] lg:max-w-[720px]';
const WIDE_ACTION_DIALOG = 'sm:max-w-[min(72rem,calc(100%-2rem))] lg:max-w-[min(72rem,calc(100%-2rem))]';
/** A line of more than 80 characters, about the most of a code block's type a 720px dialog holds. */
const WIDE_LINE = /[^\n]{81}/;

type ShownActionResult = ShownResult | { problem: string };

/** What an action answered, as its result asks, or why Studio can't show it. */
function showActionResult(answer: unknown, result: ActionResult, operation: string): ShownActionResult {
	try {
		return readActionResult(answer, result, operation);
	} catch (failure) {
		return { problem: failure instanceof Error ? failure.message : String(failure) };
	}
}

/** Whether a JSON or code result has a line longer than a 720px dialog holds, so it would scroll sideways. */
function hasWideLines(shown: ShownActionResult): boolean {
	if ('problem' in shown) {
		return false;
	}
	const text = shown.kind === 'json' ? shown.text : shown.kind === 'code' ? shown.code : undefined;
	return text !== undefined && WIDE_LINE.test(text);
}

/** `action-io`: what an action answered, as its result asks; if Studio can't, it says so: the action still ran. */
function ActionResultView({ action, result, shown }: {
	action: ExtensionAction;
	result: ActionResult;
	shown: ShownActionResult;
}) {
	const label = `${action.label} result`;
	let body: ReactNode;
	if ('problem' in shown) {
		// Not a live region: the dialog's own says the action finished, and one announcement is enough.
		body = (
			<Alert variant="warning" role="note">
				<AlertDescription className="break-words">
					{action.label} ran, but Studio can't show what it answered. {shown.problem}
				</AlertDescription>
			</Alert>
		);
	} else {
		switch (shown.kind) {
			case 'json':
				// Cut short, it isn't JSON any more, so it isn't offered to copy as if it were.
				body = shown.truncated
					? (
						<>
							<pre className="min-w-0 max-h-96 overflow-auto rounded-md border bg-muted/60 p-3 text-xs leading-relaxed font-mono">
								{shown.text}
							</pre>
							<p className="text-xs text-muted-foreground">
								Studio shows the first {shown.text.length.toLocaleString()}{' '}
								characters, which aren't whole JSON, so there's no copy button.
							</p>
						</>
					)
					: <CodeBlock code={shown.text} label={label} className="min-w-0" />;
				break;
			case 'code':
				// Its own width, not its longest line's, so a long line scrolls the block, not the dialog.
				body = <CodeBlock code={shown.code} label={label} className="min-w-0" />;
				break;
			case 'table':
				body = <ResultTable columns={result.kind === 'table' ? result.columns : []} rows={shown.rows} />;
				break;
			case 'download':
				body = (
					<div className="flex flex-wrap items-center gap-3">
						<Button
							type="button"
							variant="defaultOutline"
							// Saved, never opened: Studio's origin shouldn't render a file the component wrote.
							onClick={() =>
								triggerBlobDownload(new Blob([shown.text], { type: 'application/octet-stream' }), shown.filename)}
						>
							<DownloadIcon />
							Download {shown.filename}
						</Button>
						<span className="text-xs text-muted-foreground">{formatBytes(shown.bytes)}</span>
					</div>
				);
				break;
		}
	}
	return (
		<section aria-label={label} className="grid gap-2 min-w-0">
			<div className="flex items-center gap-2">
				<h3 className="text-sm font-semibold">Result</h3>
				{result.kind === 'code' && result.language && <Badge variant="outline">{result.language}</Badge>}
			</div>
			{action.successMessage && !('problem' in shown) && (
				<p className="text-sm text-muted-foreground">{action.successMessage}</p>
			)}
			{body}
		</section>
	);
}

function ResultTable({ columns, rows }: { columns: ExtensionColumn[]; rows: ExtensionRows }) {
	const tableColumns = useRecordColumns(columns);
	return (
		<div className="grid gap-1 min-w-0">
			<div className="justify-self-start empty:hidden">
				<UnreadLinksBadge columns={columns} />
			</div>
			{rows.truncated && (
				<Badge variant="outline" className="justify-self-start">
					First {EXTENSION_ROW_LIMIT.toLocaleString()} rows
				</Badge>
			)}
			<SimpleBrowseDataTable columns={tableColumns} data={rows.records} isFetching={false} paginated />
		</div>
	);
}

function formatBytes(bytes: number): string {
	return bytes < 1024
		? `${bytes.toLocaleString()} bytes`
		: bytes < 1024 * 1024
		? `${(bytes / 1024).toFixed(1)} KB`
		: `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function SectionHeading({ title, description, children }: {
	title?: string;
	description?: string;
	children?: React.ReactNode;
}) {
	if (!title && !description && !children) {
		return null;
	}
	return (
		<div className="flex items-start justify-between gap-4 mb-2">
			<div>
				{title && <h2 className="text-lg font-semibold">{title}</h2>}
				{description && <p className="text-sm text-muted-foreground">{description}</p>}
			</div>
			{children}
		</div>
	);
}

const BADGE_VARIANTS: Record<string, 'success' | 'warning' | 'destructive' | 'secondary' | 'default'> = {
	fresh: 'success',
	rendering: 'warning',
	stale: 'warning',
	purged: 'destructive',
};

function FormattedCell({ column, value, target }: {
	column: ExtensionColumn;
	value: unknown;
	/** Where a `link` column's values lead; without one they are plain text. */
	target: StudioLinkTarget | undefined;
}) {
	if (value === undefined || value === null || value === '') {
		return <span className="text-muted-foreground">—</span>;
	}
	const text = displayText(value);
	switch (column.format) {
		case 'code':
			return <code className="text-xs">{text}</code>;
		case 'badge':
			// Own keys of strings only: `constructor` would otherwise find Object's.
			return (
				<Badge
					variant={typeof value === 'string' && Object.hasOwn(BADGE_VARIANTS, value)
						? BADGE_VARIANTS[value]
						: 'secondary'}
				>
					{text}
				</Badge>
			);
		case 'boolean':
			return value === true
				? <CheckIcon className="size-4 text-green-600" aria-label="Yes" />
				: <MinusIcon className="size-4 text-muted-foreground" aria-label="No" />;
		case 'number':
			return typeof value === 'number' ? value.toLocaleString() : text;
		case 'datetime': {
			const date = typeof value === 'number' || typeof value === 'string' ? new Date(value) : undefined;
			return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : text;
		}
		case 'link':
			return target
				? (
					<Link
						{...target}
						className="underline underline-offset-2 hover:no-underline"
						// The row opens its editor on a click, and would do so on the way out.
						onClick={(event) => event.stopPropagation()}
					>
						{text}
					</Link>
				)
				: text;
		default:
			return text;
	}
}
