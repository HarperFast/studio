import { InstanceClientIdConfig } from '@/config/instanceClientConfig';
import { GetAttribute } from '@/features/instance/databases/functions/relationshipAttributes';
import { queryOptions } from '@tanstack/react-query';
import { ResponseType } from 'axios';
import { postOperation, readListFallingBackToJson, type RecordEncoding } from './recordEncoding';

interface GetSearchByValueParams extends InstanceClientIdConfig {
	enabled: boolean;
	databaseName: string;
	tableName: string;
	searchAttribute: string;
	sort: { attribute: string; descending: boolean };
	pageIndex: number;
	pageSize: number;
	onlyIfCached: boolean;
	/** Defaults to `['*']` (raw records). Pass nested selects to resolve relationship attributes. */
	getAttributes?: GetAttribute[];
	responseType?: ResponseType;
	encoding?: RecordEncoding;
}

interface SearchByValueRequest {
	operation: 'search_by_value';
	database: string;
	table: string;
	search_attribute: string;
	search_value: string;
	sort?: { attribute: string; descending: boolean };
	offset: number;
	limit: number;
	get_attributes?: GetAttribute[];
	onlyIfCached: boolean;
	noCacheStore: boolean;
}

export function getSearchByValueOptions(params: GetSearchByValueParams) {
	const {
		enabled,
		entityId,
		databaseName,
		tableName,
		searchAttribute,
		sort,
		pageIndex,
		pageSize,
		onlyIfCached,
		getAttributes,
		encoding = 'json',
	} = params;
	return queryOptions({
		enabled,
		queryKey: [
			entityId,
			databaseName,
			tableName,
			'search_by_value',
			searchAttribute,
			sort.attribute || 'default',
			sort.descending || false,
			pageIndex || 0,
			pageSize || 0,
			onlyIfCached,
			getAttributes ?? null,
			encoding,
		] as const,
		retry: false,
		staleTime: 60_000,
		gcTime: 5_000,
		queryFn: async () => {
			const { result, encoding: read } = await readListFallingBackToJson(
				params.instanceClient,
				encoding,
				(attempt) => getSearchByValue({ ...params, encoding: attempt }),
			);
			return { data: result.data, encoding: read };
		},
	});
}

export async function getSearchByValue<T = Record<string, unknown>>({
	instanceClient,
	databaseName,
	tableName,
	searchAttribute,
	sort,
	pageIndex,
	pageSize,
	onlyIfCached,
	getAttributes,
	responseType,
	encoding = 'json',
}: Omit<GetSearchByValueParams, 'enabled'>) {
	const customizedSort = sort.attribute.length && !(sort.attribute === searchAttribute && !sort.descending);
	const validateStatus = (status: number) => status >= 200 && status < 400 || status === 404;
	const body = {
		operation: 'search_by_value',
		get_attributes: getAttributes ?? ['*'],
		database: databaseName,
		table: tableName,
		search_attribute: searchAttribute,
		search_value: '*',
		sort: customizedSort ? sort : undefined,
		offset: pageIndex * pageSize,
		limit: pageSize,
		onlyIfCached: onlyIfCached,
		noCacheStore: onlyIfCached,
	} satisfies SearchByValueRequest;
	const response = encoding === 'cbor'
		? await postOperation<T[]>(instanceClient, body, 'cbor', { timeout: 0, validateStatus })
		: await instanceClient.post<T[]>('/', body, { timeout: 0, responseType, validateStatus });
	if (response.status === 404) {
		return { data: [] };
	}
	return response;
}
