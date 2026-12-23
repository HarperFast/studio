import { HostnamePreview } from '@/components/HostnamePreview';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Form } from '@/components/ui/form/Form';
import { FormDescription } from '@/components/ui/form/FormDescription';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { FormWarning } from '@/components/ui/form/FormWarning';
import { LengthLimitedInput } from '@/components/ui/form/LengthLimitedInput';
import { currentUserQueryKey } from '@/features/auth/queries/getCurrentUser';
import { authStore, OverallAppSignIn } from '@/features/auth/store/authStore';
import { useCreateNewOrganizationMutation } from '@/features/organizations/hooks/useCreateNewOrganization';
import { findSimilarOrganizationNames } from '@/features/organizations/lib/similarOrganizationNames';
import {
	defaultOrganizationName,
	defaultSubdomainSource,
	NewOrganizationSchema,
	specifiedOrganizationName,
	specifiedSubdomain,
} from '@/features/organizations/mutations/newOrganizationSchema';
import { useCloudAuth } from '@/hooks/useAuth';
import { collapseKebabsToMaxLength } from '@/lib/string/collapseKebabsToMaxLength';
import { toKebabCase } from '@/lib/string/to-kebab-case';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, Building2, ExternalLink, Globe2 } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import z from 'zod';

export function NewOrgForm() {
	const { user } = useCloudAuth();
	const navigate = useNavigate();

	const form = useForm({
		resolver: zodResolver(NewOrganizationSchema),
		defaultValues: {
			name: '',
			subdomain: '',
		},
	});
	const { setFocus, watch } = form;
	const similarNameWarningId = useId();

	useEffect(() => {
		setFocus('name');
	}, [setFocus]);

	const defaultName = defaultOrganizationName(user?.firstname, user?.lastname);
	const typedName = watch('name');
	const subdomainSource = typedName || defaultSubdomainSource(user?.firstname, user?.lastname);
	const subdomain = watch('subdomain');
	const calculatedNames = useMemo(() => {
		const suggestedSubdomain = collapseKebabsToMaxLength(
			toKebabCase(subdomainSource),
			specifiedSubdomain.maxLength!,
		);
		return {
			suggestedSubdomain,
			fullHostName: `my-cluster.${subdomain || suggestedSubdomain}.harperfabric.com`,
		};
	}, [subdomainSource, subdomain]);

	const similarNames = useMemo(
		() =>
			findSimilarOrganizationNames(
				typedName || defaultName,
				Object.values(user?.roles ?? {}).map(role => role.organizationName),
			),
		[typedName, defaultName, user?.roles],
	);

	const { mutate: submitNewOrganizationData, isPending } = useCreateNewOrganizationMutation();
	const queryClient = useQueryClient();

	const submitForm = useCallback(async (formData: z.infer<typeof NewOrganizationSchema>) => {
		submitNewOrganizationData({
			name: formData.name || defaultName,
			subdomain: formData.subdomain || calculatedNames.suggestedSubdomain,
		}, {
			onSuccess: (newOrg) => {
				queryClient.invalidateQueries({ queryKey: currentUserQueryKey, refetchType: 'active' });
				authStore.reloadUser(OverallAppSignIn);
				void navigate({ to: `/${newOrg.id}` });
			},
		});
	}, [calculatedNames.suggestedSubdomain, queryClient, submitNewOrganizationData, defaultName, navigate]);

	return (
		<>
			<Form {...form}>
				<form
					id="org-add-form"
					name="org-add-form"
					onSubmit={form.handleSubmit(submitForm)}
					className="grid gap-6 text-foreground lg:grid-cols-[1.2fr_1fr]"
				>
					<Card className="min-w-0 gap-0 overflow-hidden py-0">
						<CardHeader className="border-b border-primary/10 bg-linear-to-br from-primary/5 to-primary/20 py-5 dark:from-primary/20 dark:to-primary/5">
							<div className="flex items-center gap-2 text-primary dark:text-violet-300">
								<Building2 className="size-4" aria-hidden="true" />
								<h2 className="text-base font-semibold text-foreground">Organization details</h2>
							</div>
							<p className="text-sm text-muted-foreground">
								Choose a name and an address for your organization.
							</p>
						</CardHeader>
						<CardContent className="grid gap-6 py-6">
							<FormField
								control={form.control}
								name="name"
								render={({ field }) => (
									<FormItem>
										<FormLabel className="pb-1">Name</FormLabel>
										<LengthLimitedInput
											type="text"
											className="bg-background/60"
											maxLength={specifiedOrganizationName.maxLength!}
											autoCapitalize="words"
											placeholder={defaultName}
											aria-describedby={similarNameWarningId}
											{...field}
										/>
										<FormDescription>
											Use a name your team will recognize. Letters A–Z, numbers, spaces, and ' ’ - . , & ( ).
										</FormDescription>
										<FormWarning id={similarNameWarningId} message={describeSimilarNames(similarNames)} />
										<FormMessage />
									</FormItem>
								)}
							/>

							<FormField
								control={form.control}
								name="subdomain"
								render={({ field }) => (
									<FormItem>
										<FormLabel className="pb-1">Subdomain</FormLabel>
										<LengthLimitedInput
											type="text"
											className="bg-background/60"
											maxLength={specifiedSubdomain.maxLength!}
											autoCapitalize="none"
											placeholder={calculatedNames.suggestedSubdomain}
											{...field}
										/>
										<FormDescription>
											Lowercase letters, numbers, and dashes. Leave blank to use the suggested subdomain.
										</FormDescription>
										<FormMessage />
									</FormItem>
								)}
							/>
						</CardContent>
						<div className="mt-auto border-t border-border/60 bg-muted/20 px-6 py-5">
							<Button type="submit" variant="submit" disabled={isPending} className="w-full sm:w-auto">
								{isPending ? 'Creating organization…' : 'Create organization'} <ArrowRight aria-hidden="true" />
							</Button>
						</div>
					</Card>
					<aside
						className="flex min-w-0 flex-col gap-6 rounded-2xl bg-primary/5 px-6 py-5 text-sm ring-1 ring-inset ring-primary/15"
						aria-labelledby="org-address-heading"
					>
						<div className="space-y-1.5">
							<div className="flex items-center gap-2">
								<Globe2 className="size-4 shrink-0 text-primary dark:text-violet-300" aria-hidden="true" />
								<h2 id="org-address-heading" className="text-base font-semibold">Your cluster addresses</h2>
							</div>
							<p className="text-muted-foreground">
								Your subdomain is part of the address for Harper-hosted clusters you create in this organization.
							</p>
						</div>
						<div className="space-y-2">
							<p id="org-address-preview-label" className="font-medium">Address preview</p>
							<HostnamePreview
								hostname={calculatedNames.fullHostName}
								labelledBy="org-address-preview-label"
								testId="org-hostname-preview"
							/>
							<p className="text-muted-foreground">
								You’ll choose the cluster name when you create your first cluster.
							</p>
						</div>
						<div className="mt-auto border-t border-primary/15 pt-5">
							<h3 className="font-medium">Prefer your own domain?</h3>
							<p className="mt-2 text-muted-foreground">
								You can also bind a domain you own to a Harper-hosted cluster after creating it.
							</p>
							<a
								href="https://docs.harper.fast/fabric/custom-domains"
								target="_blank"
								rel="noopener noreferrer"
								className="mt-3 inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-primary underline underline-offset-4 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring dark:text-violet-300"
							>
								Learn about custom domains
								<ExternalLink className="size-3.5" aria-hidden="true" />
								<span className="sr-only">(opens in a new tab)</span>
							</a>
						</div>
					</aside>
				</form>
			</Form>
		</>
	);
}

const nameList = new Intl.ListFormat('en', { type: 'conjunction' });

function describeSimilarNames(names: string[]): string | null {
	if (names.length === 0) { return null; }
	const quoted = nameList.format(names.map(name => `“${name}”`));
	return names.length === 1
		? `You already belong to an organization with a similar name: ${quoted}`
		: `You already belong to organizations with similar names: ${quoted}`;
}
