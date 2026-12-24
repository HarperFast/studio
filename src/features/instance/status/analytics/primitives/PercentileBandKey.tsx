import type { Series } from '../types/analytics';
import { BAND_FILL_OPACITY } from './LineChart';

/** Says what a banded chart draws. It takes the percentile picker's place, at the same height. */
export function PercentileBandKey({ band, color }: { band: NonNullable<Series['band']>; color: string }) {
	return (
		<div className="flex flex-wrap justify-center gap-x-3 gap-y-1 pt-2 text-[11px] text-(--color-text-secondary)">
			<span className="inline-flex items-center gap-1.5">
				<span aria-hidden="true" className="inline-block h-[2px] w-3" style={{ backgroundColor: color }} />
				{band.line}
			</span>
			<span className="inline-flex items-center gap-1.5">
				<span
					aria-hidden="true"
					className="inline-block h-2.5 w-3"
					style={{ backgroundColor: color, opacity: BAND_FILL_OPACITY }}
				/>
				{`${band.lower} to ${band.upper}`}
			</span>
		</div>
	);
}
