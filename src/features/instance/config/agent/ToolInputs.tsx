import { RevealedText } from '@/features/instance/config/agent/RevealedText';
import { hasHidden } from '@/features/instance/config/agent/revealHidden';
import { isRecord } from '@/integrations/api/instance/models/models';
import { pluralize } from '@/lib/pluralize';

interface ToolInput {
	name?: string;
	json: boolean;
	text: string;
}

interface ToolCallInputs {
	inputs: ToolInput[];
	tooLong: boolean;
	/** It has characters that don't show, or an input whose name isn't plain. Not looked for when it is too long. */
	misleading: boolean;
}

/**
 * Harper doesn't check a call's inputs against its tool's (harper `agent/loop.ts` `invokeTool`), so `content` with a space
 * after it, or with a letter that only looks like one of its own, leaves the real one empty.
 */
function isPlainName(name: string): boolean {
	return /^[\w.$-]+$/.test(name);
}

/** Past this the page can stall while drawing. A model's reply is far shorter: Harper caps it at 16,384 tokens by default. */
const MAX_DRAWN_LENGTH = 300_000;

function readInput(value: unknown): Omit<ToolInput, 'name'> {
	return typeof value === 'string'
		? { json: false, text: value }
		: { json: true, text: JSON.stringify(value, null, 2) ?? '' };
}

export function readToolCall(toolName: string, args: unknown): ToolCallInputs {
	const inputs: ToolInput[] = isRecord(args)
		? Object.entries(args).map(([name, value]) => ({ name, ...readInput(value) }))
		: args == null
		? []
		: [readInput(args)];
	const texts = [toolName, ...inputs.flatMap(({ name = '', text }) => [name, text])];
	const tooLong = texts.reduce((total, { length }) => total + length, 0) > MAX_DRAWN_LENGTH;
	const misleading = !tooLong
		&& (texts.some(hasHidden) || inputs.some(({ name }) => name !== undefined && !isPlainName(name)));
	return { inputs, tooLong, misleading };
}

function describeKind({ json, text }: ToolInput): string {
	if (json) {
		return 'JSON';
	}
	const lines = text.split('\n').length;
	return text === '' ? 'empty text' : lines > 1 ? `text, ${pluralize(lines, 'line', 'lines')}` : 'text';
}

/** Never cut, folded or scrolled inside itself: whoever approves the call has to be able to see all of it. */
export function ToolInputs({ inputs, tooLong }: ToolCallInputs) {
	if (tooLong) {
		return <p className="text-sm text-muted-foreground">These inputs are too long to show here.</p>;
	}
	if (inputs.length === 0) {
		return <p className="text-sm text-muted-foreground">No inputs.</p>;
	}
	return (
		<dl className="flex flex-col gap-3">
			{inputs.map((input, index) => (
				<div key={index} className="flex min-w-0 flex-col gap-1">
					<dt className="text-xs">
						{input.name !== undefined && (
							<RevealedText
								text={isPlainName(input.name) ? input.name : JSON.stringify(input.name)}
								className="font-mono font-medium"
							/>
						)} <span className="text-muted-foreground">({describeKind(input)})</span>
					</dt>
					{input.text !== '' && (
						<dd className="rounded-md border bg-muted/60 p-2 font-mono text-xs leading-relaxed">
							<RevealedText text={input.text} />
						</dd>
					)}
				</div>
			))}
		</dl>
	);
}
