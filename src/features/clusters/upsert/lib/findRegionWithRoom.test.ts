import { SchemaRegion } from '@/integrations/api/api.gen';
import { describe, expect, it } from 'vitest';
import { findRegionWithRoom } from './findRegionWithRoom';

const region = (id: string, name: string) => ({ id, region: name }) as SchemaRegion;
const regions = [
	region('ap-small', 'Asia'),
	region('global-1', 'Global'),
	region('us-small', 'US'),
	region('us-medium', 'US'),
];
const roomIn = (...ids: string[]) => (candidate: SchemaRegion) => ids.includes(candidate.id);

describe('findRegionWithRoom', () => {
	it('keeps the current region at another latency first', () => {
		expect(findRegionWithRoom(regions, 'US', roomIn('us-medium', 'global-1'))?.id).toBe('us-medium');
	});

	it('falls back to Global before US', () => {
		expect(findRegionWithRoom(regions, 'Asia', roomIn('us-small', 'global-1'))?.id).toBe('global-1');
	});

	it('falls back to US when Global is full', () => {
		expect(findRegionWithRoom(regions, 'Asia', roomIn('us-small'))?.id).toBe('us-small');
	});

	it('takes any region with room after those', () => {
		expect(findRegionWithRoom(regions, 'US', roomIn('ap-small'))?.id).toBe('ap-small');
	});

	it('finds nothing when no region has room', () => {
		expect(findRegionWithRoom(regions, 'US', roomIn())).toBeUndefined();
	});
});
