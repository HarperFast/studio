import { Badge } from '@/components/ui/badge';
import { useApplicationsEditorPath } from '@/features/instance/applications/useApplicationsEditorPath';
import { SectionsContent, UnsupportedNoticeCard } from '@/features/instance/extensions/content/SectionsContent';
import { StudioLinkProvider } from '@/features/instance/extensions/content/studioLinks';
import { ExtensionIcon } from '@/features/instance/extensions/ExtensionIcon';
import { pageApplication, type ResolvedExtensionPage } from '@/features/instance/extensions/manifest';
import {
	PlacedExtensionPage,
	useExtensionDataSource,
	useExtensionPages,
	useExtensionPermission,
} from '@/features/instance/extensions/useStudioExtensions';
import { cn } from '@/lib/cn';
import { Link, useParams } from '@tanstack/react-router';
import { LockIcon, PackageXIcon } from 'lucide-react';

export function ExtensionPage({ placement }: { placement: ResolvedExtensionPage['placement'] }) {
	const { extensionKey }: { extensionKey?: string } = useParams({ strict: false });
	const pages = useExtensionPages();
	const page = pages.find((candidate) => candidate.key === extensionKey && candidate.placement === placement);

	return (
		<div className={cn(placement === 'tab' && 'px-4 md:px-12 py-6')}>
			{!page
				? (
					<Unavailable
						icon={<PackageXIcon />}
						title="No component on this cluster provides this page"
						body="It may have been removed or renamed in a later deploy."
					/>
				)
				: !page.verdict.allowed
				? (
					<Unavailable
						icon={<LockIcon />}
						title={page.verdict.problem
							? `Studio can't show ${page.name}`
							: `${page.name} isn't available to your role`}
						body={page.verdict.problem ?? `It needs ${page.verdict.missing.join(', ')}.`}
					/>
				)
				: <AllowedExtensionPage page={page} />}
		</div>
	);
}

function AllowedExtensionPage({ page }: { page: PlacedExtensionPage }) {
	const dataSource = useExtensionDataSource(page);
	const permission = useExtensionPermission();

	return (
		<>
			<header className="flex items-start gap-3 mb-6">
				<ExtensionIcon name={page.icon} className="size-7 mt-0.5 text-primary dark:text-white" />
				<div className="grow">
					<h1 className="text-xl font-semibold">{page.name}</h1>
					{page.description && <p className="text-sm text-muted-foreground">{page.description}</p>}
				</div>
				<PageSource page={page} />
			</header>
			{page.content.kind === 'unsupported'
				? <UnsupportedNoticeCard notice={page.content} subject="page" />
				: (
					<StudioLinkProvider application={pageApplication(page)}>
						<SectionsContent
							// A new page, or the same page on another cluster, starts over: kept, a form's unsaved edits would be
							// saved against the record the next page opened, which may not even be in the same table.
							key={JSON.stringify([dataSource.id, page.key])}
							sections={page.content.sections}
							dataSource={dataSource}
							permission={permission}
							access={page.access}
						/>
					</StudioLinkProvider>
				)}
		</>
	);
}

function PageSource({ page }: { page: PlacedExtensionPage }) {
	const editorPath = useApplicationsEditorPath();
	const application = pageApplication(page);
	const appLink = (children: React.ReactNode, className?: string) =>
		editorPath
			? (
				<Link
					to={editorPath}
					search={{ open: application }}
					className={className}
					title={`Open ${application} in Applications`}
				>
					{children}
				</Link>
			)
			: children;
	if (!page.plugins) {
		return (
			<Badge variant="outline" asChild={!!editorPath} title="The application that added this page">
				{appLink(page.component)}
			</Badge>
		);
	}
	return (
		<div className="flex flex-col items-end gap-1 text-xs text-muted-foreground">
			<Badge variant="outline" title="The plugin that added this page">{page.plugins.join(' › ')}</Badge>
			<span>Loaded by {appLink(application, 'underline underline-offset-2 hover:text-foreground')}</span>
		</div>
	);
}

function Unavailable({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
	return (
		<div className="flex flex-col items-center justify-center text-center gap-2 py-24 text-muted-foreground">
			<div className="[&_svg]:size-10">{icon}</div>
			<h1 className="text-lg font-semibold text-foreground">{title}</h1>
			<p className="text-sm">{body}</p>
		</div>
	);
}
