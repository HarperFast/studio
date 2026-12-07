import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form/Form';
import { FormControl } from '@/components/ui/form/FormControl';
import { FormField } from '@/components/ui/form/FormField';
import { FormItem } from '@/components/ui/form/FormItem';
import { FormLabel } from '@/components/ui/form/FormLabel';
import { FormMessage } from '@/components/ui/form/FormMessage';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/config/apiClient';
import { currentUserQueryKey, getCurrentUser } from '@/features/auth/queries/getCurrentUser';
import { SettingsSection } from '@/features/organization/settings/SettingsSection';
import { specifiedOrganizationName } from '@/features/organizations/mutations/newOrganizationSchema';
import { useCanRenameOrganization } from '@/hooks/usePermissions';
import { Organization } from '@/integrations/api/api.patch';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PencilIcon } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

// Central manager trims before it checks, so a leading space is not an error here either.
const renameSchema = z.object({
	name: z.string().trim().min(1, { error: 'Enter a name.' }).pipe(specifiedOrganizationName),
});
type RenameForm = z.infer<typeof renameSchema>;

async function renameOrganization(organizationId: string, name: string) {
	const { data } = await apiClient.patch(`/Organization/${organizationId}` as '/Organization/{id}', { name } as never);
	return data as unknown as { id: string; name: string };
}

/**
 * The organization's name, which its admins and staff with org:update may change, and its subdomain, which
 * no one may: it is in every cluster's hostname.
 */
export function OrganizationNameSetting(
	{ organizationId, name, subdomain }: { organizationId: string; name: string; subdomain?: string },
) {
	const canRename = useCanRenameOrganization(organizationId);
	const queryClient = useQueryClient();
	const [isEditing, setIsEditing] = useState(false);
	const form = useForm<RenameForm>({ resolver: zodResolver(renameSchema), defaultValues: { name } });

	const { mutate, isPending } = useMutation({
		mutationFn: (nextName: string) => renameOrganization(organizationId, nextName),
		onSuccess: (renamed) => {
			toast.success('Organization renamed.');
			setIsEditing(false);
			queryClient.setQueryData<Organization>(
				[organizationId],
				(organization) => organization && { ...organization, name: renamed.name },
			);
			void queryClient.invalidateQueries({ queryKey: [organizationId] });
			void queryClient.invalidateQueries({ queryKey: ['admin-all-organizations'] });
			// The switcher, the organization list and search read the name off the signed-in user's roles.
			void queryClient.invalidateQueries({ queryKey: currentUserQueryKey, refetchType: 'none' });
			void getCurrentUser().catch((error: unknown) => {
				console.debug('Could not refresh the signed-in user after a rename:', error);
			});
		},
	});

	const startEditing = () => {
		form.reset({ name });
		setIsEditing(true);
	};

	const onSubmit = ({ name: nextName }: RenameForm) => {
		if (nextName === name) {
			setIsEditing(false);
			return;
		}
		mutate(nextName);
	};

	return (
		<SettingsSection title="Organization" bodyClassName="p-0">
			<div className="border-b px-4 py-4">
				{isEditing
					? (
						<Form {...form}>
							<form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
								<FormField
									control={form.control}
									name="name"
									render={({ field }) => (
										<FormItem>
											<FormLabel>Name</FormLabel>
											<FormControl>
												<Input autoFocus maxLength={255} {...field} />
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
								<div className="flex gap-2">
									<Button type="submit" variant="positive" disabled={isPending}>
										{isPending ? 'Saving...' : 'Save'}
									</Button>
									<Button type="button" variant="outline" onClick={() => setIsEditing(false)} disabled={isPending}>
										Cancel
									</Button>
								</div>
							</form>
						</Form>
					)
					: (
						<div className="flex items-center justify-between gap-6">
							<div className="min-w-0">
								<p className="font-medium text-foreground">Name</p>
								<p className="truncate text-sm text-muted-foreground" title={name}>{name}</p>
							</div>
							{canRename && (
								<Button variant="outline" size="sm" onClick={startEditing}>
									<PencilIcon />
									Rename
								</Button>
							)}
						</div>
					)}
			</div>
			{subdomain && (
				<div className="px-4 py-4">
					<p className="font-medium text-foreground">Subdomain</p>
					<p className="font-mono text-sm text-foreground">{subdomain}</p>
					<p className="text-sm text-muted-foreground">
						Part of every cluster&apos;s hostname, so it can&apos;t be changed.
					</p>
				</div>
			)}
		</SettingsSection>
	);
}
