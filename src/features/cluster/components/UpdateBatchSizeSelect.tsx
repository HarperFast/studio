import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/**
 * How many instances a version or record-lock update rolls at a time, from 1 to `max`. Renders nothing when `max` is 1,
 * since there is nothing to choose.
 */
export function UpdateBatchSizeSelect({
	id,
	max,
	value,
	onChange,
	disabled,
}: {
	id: string;
	max: number;
	value: number;
	onChange: (value: number) => void;
	disabled?: boolean;
}) {
	if (max <= 1) { return null; }
	return (
		<div className="space-y-1 text-sm">
			<label htmlFor={id} className="font-medium">Instances at a time</label>
			<Select value={String(value)} onValueChange={(next) => onChange(Number(next))} disabled={disabled}>
				<SelectTrigger id={id} className="w-32">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{Array.from({ length: max }, (_, index) => index + 1).map((size) => (
						<SelectItem key={size} value={String(size)}>{size}</SelectItem>
					))}
				</SelectContent>
			</Select>
			<p className="text-muted-foreground">
				More at a time finishes sooner, but leaves fewer instances serving while each batch updates. At most half the
				running instances.
			</p>
		</div>
	);
}
