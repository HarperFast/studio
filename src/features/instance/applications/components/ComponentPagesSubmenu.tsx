import {
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from '@/components/ui/dropdownMenu';
import { ExtensionIcon } from '@/features/instance/extensions/ExtensionIcon';
import { extensionPagePath } from '@/features/instance/extensions/extensionPagePath';
import type { PlacedExtensionPage } from '@/features/instance/extensions/useStudioExtensions';
import { useInstanceManagePermission } from '@/hooks/usePermissions';
import { excludeFalsy } from '@/lib/arrays/excludeFalsy';
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { Link, useParams } from '@tanstack/react-router';
import { LockIcon, PuzzleIcon } from 'lucide-react';
import { Fragment } from 'react';

/** `pages` must arrive grouped by component, as `useApplicationExtensionPages` returns them. */
export function ComponentPagesSubmenu({ pages }: { pages: PlacedExtensionPage[] }) {
	const params: { organizationId?: string; clusterId?: string; instanceId?: string } = useParams({ strict: false });
	const canManage = useInstanceManagePermission();
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<PuzzleIcon />
				Component Pages
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
				{pages.map((page, index) => {
					// A component's tab and Config page can share a name.
					const notes = [
						page.placement === 'config' && 'Config',
						!page.verdict.allowed && (page.verdict.problem ? "Studio can't show it" : 'not available to your role'),
					].filter(excludeFalsy);
					// Without manage permission, Config admits only the pages the role can open and sends any other away.
					const reachable = page.verdict.allowed || page.placement !== 'config' || canManage;
					const content = (
						<>
							<ExtensionIcon name={page.icon} />
							{page.name}
							{notes.length > 0 && (
								<span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
									{page.placement === 'config' && 'Config'}
									{!page.verdict.allowed && <LockIcon />}
								</span>
							)}
						</>
					);
					return (
						<Fragment key={page.key}>
							{page.component !== pages[index - 1]?.component && (
								<DropdownMenuLabel className="text-xs text-muted-foreground">
									{page.plugins?.join(' › ') ?? page.component}
								</DropdownMenuLabel>
							)}
							<DropdownMenuItem
								asChild={reachable}
								disabled={!reachable}
								aria-label={notes.length ? `${page.name} (${notes.join(', ')})` : undefined}
							>
								{reachable
									? <Link to={buildAbsoluteLinkToPage(params, extensionPagePath(page))}>{content}</Link>
									: content}
							</DropdownMenuItem>
						</Fragment>
					);
				})}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
