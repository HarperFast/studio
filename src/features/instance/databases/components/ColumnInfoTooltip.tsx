import { ColumnInfo } from '@/features/instance/databases/functions/columnInfo';

export function ColumnInfoTooltip({ info }: { info: ColumnInfo }) {
	return (
		<>
			<span className="font-mono font-medium">
				{info.name}
				{info.type && <span className="opacity-80">: {info.type}</span>}
			</span>
			{info.notes.map((note) => <span key={note}>{note}</span>)}
		</>
	);
}
