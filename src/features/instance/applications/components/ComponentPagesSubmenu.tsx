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
import { buildAbsoluteLinkToPage } from '@/lib/urls/buildAbsoluteLinkToPage';
import { Link, useParams } from '@tanstack/react-router';
import { LockIcon, PuzzleIcon } from 'lucide-react';
import { Fragment } from 'react';

/**
 * The Studio pages an app adds, under the app or the plugin that declares each, so the app's menu shows which of
 * its plugins have pages and links to them. `pages` come grouped by component (`useApplicationExtensionPages`).
 */
export function ComponentPagesSubmenu({ pages }: { pages: PlacedExtensionPage[] }) {
	const params: { organizationId?: string; clusterId?: string; instanceId?: string } = useParams({ strict: false });
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<PuzzleIcon />
				Component Pages
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				{pages.map((page, index) => (
					<Fragment key={page.key}>
						{page.component !== pages[index - 1]?.component && (
							<DropdownMenuLabel className="text-xs text-muted-foreground">
								{page.plugins?.join(' › ') ?? page.component}
							</DropdownMenuLabel>
						)}
						<DropdownMenuItem asChild>
							<Link
								to={buildAbsoluteLinkToPage(params, extensionPagePath(page))}
								aria-label={page.verdict.allowed
									? undefined
									: `${page.name} (${page.verdict.problem ? "Studio can't show it" : 'not available to your role'})`}
							>
								<ExtensionIcon name={page.icon} />
								{page.name}
								{!page.verdict.allowed && <LockIcon className="ml-auto" />}
							</Link>
						</DropdownMenuItem>
					</Fragment>
				))}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
