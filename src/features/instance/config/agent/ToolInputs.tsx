import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { hasHidden } from '@/features/instance/config/agent/revealHidden';
import { isRecord } from '@/integrations/api/instance/models/models';
import { pluralize } from '@/lib/pluralize';

interface ToolInput {
	name?: string;
	kind: string;
	text: string;
}

function readInput(value: unknown): Omit<ToolInput, 'name'> {
	if (typeof value === 'string') {
		const lines = value.split('\n').length;
		return {
			kind: value === '' ? 'empty text' : lines > 1 ? `text, ${pluralize(lines, 'line', 'lines')}` : 'text',
			text: value,
		};
	}
	return { kind: 'JSON', text: JSON.stringify(value, null, 2) ?? '' };
}

/** What a tool is called with, one entry per input. Arguments that aren't an object are shown as they came. */
export function readInputs(args: unknown): ToolInput[] {
	return isRecord(args)
		? Object.entries(args).map(([name, value]) => ({ name, ...readInput(value) }))
		: args == null
		? []
		: [readInput(args)];
}

export function hasHiddenInputs(toolName: string, args: unknown): boolean {
	return [toolName, ...readInputs(args).flatMap(({ name = '', text }) => [name, text])].some(hasHidden);
}

/** Past this the page can stall while drawing. A model's reply is far shorter: Harper caps it at 16,384 tokens by default. */
const MAX_DRAWN_LENGTH = 300_000;

export function isTooLongToDraw(args: unknown, toolName = ''): boolean {
	return readInputs(args).reduce((total, { name = '', text }) => total + name.length + text.length, toolName.length)
		> MAX_DRAWN_LENGTH;
}

/** Never cut, folded or scrolled inside itself: whoever approves the call has to be able to see all of it. */
export function ToolInputs({ args }: { args: unknown }) {
	if (isTooLongToDraw(args)) {
		return <p className="text-sm text-muted-foreground">These inputs are too long to show here.</p>;
	}
	const inputs = readInputs(args);
	if (inputs.length === 0) {
		return <p className="text-sm text-muted-foreground">No inputs.</p>;
	}
	return (
		<dl className="flex flex-col gap-3">
			{inputs.map(({ name, kind, text }, index) => (
				<div key={index} className="flex min-w-0 flex-col gap-1">
					<dt className="text-xs">
						{name !== undefined && <RevealedText text={name} className="font-mono font-medium" />}{' '}
						<span className="text-muted-foreground">({kind})</span>
					</dt>
					{text !== '' && (
						<dd className="rounded-md border bg-muted/60 p-2 font-mono text-xs leading-relaxed">
							<RevealedText text={text} />
						</dd>
					)}
				</div>
			))}
		</dl>
	);
}
