import { hostNameRegex } from '@/lib/string/regex/hostNameRegex';
import { maxPortNumber, minPortNumber } from '@/lib/types/portNumbers';
import { z } from 'zod';
import { MAX_REGION_PLAN_QUANTITY } from './lib/regionLookup';

export const specifiedAbbreviatedName = z
	.string()
	.max(20, 'Must be at most 20 characters long.')
	.regex(
		/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
		'Can only contain lowercase letters, numbers and dashes. Must not start or end with a dash.',
	);

/** `quantity` applies only to an organization's custom region (`oreg-…`). */
const RegionPlanEntrySchema = z.object({
	regionId: z.string().nonempty('Please select a region.'),
	quantity: z.number().int().min(1, 'At least 1.').max(MAX_REGION_PLAN_QUANTITY, `At most ${MAX_REGION_PLAN_QUANTITY}.`)
		.optional(),
});

export const UpsertClusterSchema = z.object({
	clusterName: z.string()
		.nonempty('Please enter a cluster name.')
		.max(255, 'Cluster name cannot be longer than 255 characters long.'),
	abbreviatedName: z.union([
		z.literal(''),
		z.undefined(),
		specifiedAbbreviatedName,
	]).optional(),
	fqdn: z
		.string()
		.regex(hostNameRegex, 'Please enter a valid host name without the port or any path.')
		.optional(),

	version: z.string().optional(),
	deploymentDescription: z.string().nonempty('Please select a deployment tier.'),
	performanceDescription: z.string().nonempty('Please select a performance tier.'),

	regionPlans: z.array(RegionPlanEntrySchema).max(50, {
		error: 'A maximum of 50 regions can be selected for each cluster. ',
	}),

	instances: z.array(
		z.object({
			secure: z.enum(['true', 'false']),
			fqdn: z.string()
				.nonempty('Please enter the host name of your instance.')
				.regex(hostNameRegex, 'Please enter a valid host name without the port or any path.'),
			port: z.number()
				.min(minPortNumber, 'Positive thinking only, please.')
				.max(maxPortNumber, 'That port number is too high.')
				.optional(),
		}),
	).max(100, { error: 'A maximum of 100 instances can be added to each cluster.' }),

	/** Unbound grant to claim on create; the server ignores it on edit. */
	grantId: z.string().optional(),

	recordLocks: z.boolean().optional(),
	skipToBilling: z.boolean().optional(),
	/** Saved with a draft for the billing redirect, so a "Keep this plan" survives it. */
	keepPlan: z.boolean().optional(),
	skipGtmWait: z.boolean().optional(),
	/** Version update only: instances updated at a time, 1 to `maxUpdateBatchSize`. */
	batchSize: z.number().int().min(1).optional(),
	sourceClusterId: z.string().optional(),
	/** A `CLUSTER_PRESETS` id; Studio installs it once the new cluster's admin signs in. */
	preset: z.string().optional(),
});

export type UpsertClusterSchemaType = z.infer<typeof UpsertClusterSchema>;
export type RegionPlanEntry = z.infer<typeof RegionPlanEntrySchema>;
