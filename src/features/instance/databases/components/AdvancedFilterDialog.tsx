import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
	COMPARATOR_LABELS,
	comparatorsFor,
	conditionsToFilterTree,
	fieldKey,
	FilterComparator,
	FilterField,
	FilterGroup,
	FilterNode,
	FilterRule,
	FilterSchema,
	filterTreeToConditions,
	newFilterGroup,
	newFilterRule,
	parseConditionsJson,
	updateFilterNode,
} from '@/features/instance/databases/functions/filterTree';
import { SearchFilter } from '@/integrations/api/instance/database/getSearchByConditions';
import { PlusIcon, XIcon } from 'lucide-react';
import { useCallback, useState } from 'react';

/** The root and two levels of groups below it: enough for "all of (any of (all of …))". */
const MAX_GROUP_DEPTH = 2;

type Tab = 'builder' | 'json';
type UpdateNode = (id: string, update: (node: FilterNode) => FilterNode | null) => void;

/**
 * Builds a `search_by_conditions` filter from the table's fields: conditions in groups that match all
 * (`and`) or any (`or`) of what they hold, nested two deep. The JSON tab shows and edits the
 * conditions Studio sends. Applying hands them to Browse, which asks first if no index can answer them.
 */
export function AdvancedFilterDialog({
	tableName,
	initialFilters,
	fields,
	schema,
	onApply,
	onClear,
	onClose,
}: {
	tableName: string;
	/** What's applied now, if anything; the dialog starts from it. */
	initialFilters: readonly SearchFilter[] | null;
	fields: readonly FilterField[];
	schema: FilterSchema;
	onApply: (filters: SearchFilter[]) => void;
	/** Offered when a filter is applied. */
	onClear?: () => void;
	onClose: () => void;
}) {
	const [tree, setTree] = useState<FilterGroup>(() =>
		initialFilters?.length ? conditionsToFilterTree(initialFilters) : newFilterGroup('and', [newFilterRule()])
	);
	const [tab, setTab] = useState<Tab>('builder');
	const [jsonText, setJsonText] = useState('');
	const [error, setError] = useState<string | null>(null);

	const updateNode = useCallback<UpdateNode>((id, update) => {
		setError(null);
		setTree((current) => current.id === id ? update(current) as FilterGroup : updateFilterNode(current, id, update));
	}, []);

	const changeTab = (next: string) => {
		try {
			if (next === 'json') {
				setJsonText(JSON.stringify(filterTreeToConditions(tree, schema), null, 2));
			} else {
				setTree(conditionsToFilterTree(parseConditionsJson(jsonText)));
			}
			setError(null);
			setTab(next as Tab);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const apply = () => {
		try {
			onApply(tab === 'json' ? parseConditionsJson(jsonText) : filterTreeToConditions(tree, schema));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="lg:max-w-4xl">
				<DialogHeader>
					<DialogTitle>Filter {tableName}</DialogTitle>
					<DialogDescription>
						Group conditions to mix "all of" with "any of". Fields marked not indexed make Harper read every record
						unless another condition can use an index.
					</DialogDescription>
				</DialogHeader>
				<Tabs value={tab} onValueChange={changeTab}>
					<TabsList>
						<TabsTrigger value="builder">Builder</TabsTrigger>
						<TabsTrigger value="json">JSON</TabsTrigger>
					</TabsList>
					<TabsContent value="builder" className="max-h-[60vh] overflow-y-auto pt-2">
						<GroupEditor group={tree} depth={0} fields={fields} updateNode={updateNode} />
					</TabsContent>
					<TabsContent value="json" className="pt-2">
						<Textarea
							aria-label="Conditions as JSON"
							className="min-h-64 font-mono text-xs"
							spellCheck={false}
							value={jsonText}
							onChange={(event) => {
								setError(null);
								setJsonText(event.target.value);
							}}
						/>
						<p className="text-muted-foreground mt-2 text-xs">
							The <code>conditions</code> of a <code>search_by_conditions</code> request. Values are sent as written.
						</p>
					</TabsContent>
				</Tabs>
				{error && <p role="alert" className="text-destructive text-sm">{error}</p>}
				<DialogFooter className="sm:justify-between">
					<div>
						{onClear && (
							<Button type="button" variant="ghost" onClick={onClear}>
								Clear Filter
							</Button>
						)}
					</div>
					<div className="flex gap-2">
						<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
						<Button type="button" onClick={apply}>Apply Filter</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function GroupEditor({
	group,
	depth,
	fields,
	updateNode,
}: {
	group: FilterGroup;
	depth: number;
	fields: readonly FilterField[];
	updateNode: UpdateNode;
}) {
	const append = (node: FilterNode) =>
		updateNode(
			group.id,
			(current) => ({ ...current as FilterGroup, children: [...(current as FilterGroup).children, node] }),
		);
	return (
		<div
			role="group"
			aria-label={depth === 0 ? 'Conditions' : 'Condition group'}
			className={depth === 0
				? 'space-y-3'
				: 'space-y-3 rounded-md border-l-2 border-purple-200 bg-muted/40 py-2 pr-2 pl-3'}
		>
			<div className="flex items-center gap-2 text-sm">
				<span>Match</span>
				<Select
					value={group.operator}
					onValueChange={(operator) => updateNode(group.id, (current) => ({ ...current, operator } as FilterGroup))}
				>
					<SelectTrigger aria-label="Match all or any" className="h-8 w-24">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="and">all</SelectItem>
						<SelectItem value="or">any</SelectItem>
					</SelectContent>
				</Select>
				<span>of these</span>
				{depth > 0 && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="ml-auto"
						onClick={() => updateNode(group.id, () => null)}
					>
						<XIcon />
						Remove group
					</Button>
				)}
			</div>
			{group.children.map((child) =>
				child.kind === 'group'
					? <GroupEditor key={child.id} group={child} depth={depth + 1} fields={fields} updateNode={updateNode} />
					: <RuleEditor key={child.id} rule={child} fields={fields} updateNode={updateNode} />
			)}
			<div className="flex gap-2">
				<Button type="button" variant="ghost" size="sm" onClick={() => append(newFilterRule())}>
					<PlusIcon />
					Condition
				</Button>
				{depth < MAX_GROUP_DEPTH && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => append(newFilterGroup(group.operator === 'and' ? 'or' : 'and', [newFilterRule()]))}
					>
						<PlusIcon />
						Group
					</Button>
				)}
			</div>
		</div>
	);
}

function RuleEditor({
	rule,
	fields,
	updateNode,
}: {
	rule: FilterRule;
	fields: readonly FilterField[];
	updateNode: UpdateNode;
}) {
	const key = rule.path.length ? fieldKey(rule.path) : undefined;
	const field = fields.find((candidate) => fieldKey(candidate.path) === key);
	const comparators = comparatorsFor(field?.type);
	const update = (changes: Partial<FilterRule>) =>
		updateNode(rule.id, (current) => ({ ...current, ...changes } as FilterRule));
	const label = rule.path.join('.');
	return (
		<div
			role="group"
			aria-label={label ? `Condition on ${label}` : 'Condition'}
			className="flex flex-wrap items-center gap-2"
		>
			<Select
				value={key}
				onValueChange={(next) => {
					const picked = fields.find((candidate) => fieldKey(candidate.path) === next);
					const allowed = comparatorsFor(picked?.type);
					update({
						path: JSON.parse(next) as string[],
						comparator: allowed.includes(rule.comparator) ? rule.comparator : allowed[0],
					});
				}}
			>
				<SelectTrigger aria-label="Field" className="w-56">
					<SelectValue placeholder="Field">{label}</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{key && !field && <SelectItem value={key}>{label}</SelectItem>}
					{fields.map((candidate) => (
						<SelectItem key={fieldKey(candidate.path)} value={fieldKey(candidate.path)}>
							{candidate.label}
							<span className="text-muted-foreground ml-2 text-xs">
								{[candidate.type, candidate.indexed ? undefined : 'not indexed'].filter(Boolean).join(' · ')}
							</span>
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Select
				value={rule.comparator}
				onValueChange={(comparator) => update({ comparator: comparator as FilterComparator })}
			>
				<SelectTrigger aria-label="Comparison" className="w-40">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{(comparators.includes(rule.comparator) ? comparators : [rule.comparator, ...comparators]).map((
						comparator,
					) => <SelectItem key={comparator} value={comparator}>{COMPARATOR_LABELS[comparator]}</SelectItem>)}
				</SelectContent>
			</Select>
			{rule.comparator !== 'is_null' && (
				<Input
					aria-label="Value"
					className="w-44"
					autoCapitalize="none"
					autoComplete="off"
					placeholder={valuePlaceholder(field?.type)}
					value={rule.value}
					onChange={(event) => update({ value: event.target.value })}
				/>
			)}
			{rule.comparator === 'between' && (
				<>
					<span className="text-sm">and</span>
					<Input
						aria-label="Upper bound"
						className="w-44"
						autoCapitalize="none"
						autoComplete="off"
						placeholder={valuePlaceholder(field?.type)}
						value={rule.valueTo}
						onChange={(event) => update({ valueTo: event.target.value })}
					/>
				</>
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon"
				aria-label="Remove condition"
				onClick={() => updateNode(rule.id, () => null)}
			>
				<XIcon />
			</Button>
		</div>
	);
}

function valuePlaceholder(type: string | undefined): string {
	switch (type) {
		case 'Int':
		case 'BigInt':
		case 'Long':
		case 'Float':
			return 'number';
		case 'Date':
			return 'date, e.g. 2026-01-31';
		case 'Boolean':
			return 'true or false';
		default:
			return 'value';
	}
}
