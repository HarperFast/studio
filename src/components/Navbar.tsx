import { AccountMenu } from '@/components/AccountMenu';
import { ActivityBell } from '@/components/activity/ActivityBell';
import { DiscordLogo } from '@/components/DiscordLogo';
import { MainLogo } from '@/components/MainLogo';
import { NotificationBell } from '@/components/NotificationBell';
import { ThemeToggle } from '@/components/ThemeToggle';
import { NavigationMenu } from '@/components/ui/navigation/NavigationMenu';
import { NavigationMenuItem } from '@/components/ui/navigation/NavigationMenuItem';
import { NavigationMenuLink } from '@/components/ui/navigation/NavigationMenuLink';
import { NavigationMenuList } from '@/components/ui/navigation/NavigationMenuList';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Version } from '@/components/Version';
import { defaultInstanceRoute, isLocalStudio } from '@/config/constants';
import { canSeeAdminSection } from '@/features/admin/components/AdminShell';
import { useLogoutMutation } from '@/features/auth/hooks/useLogout';
import { GlobalSearchTrigger } from '@/features/search/GlobalSearch';
import { useOverallAuth } from '@/hooks/useAuth';
import type { LocalUser, User } from '@/integrations/api/api.patch';
import { getDefaultSignedInCloudRouteForUser } from '@/lib/urls/getDefaultSignedInCloudRouteForUser';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { BookOpenTextIcon, BugIcon, LogInIcon, Menu, ShieldIcon, X } from 'lucide-react';
import { ReactNode, useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';

const activeLinkProps = { className: 'text-foreground dark:text-white font-semibold' };

// Tailwind only generates classes it finds spelled out in the source, so a class built at runtime
// (`${breakpoint}:inline-block`) never reaches the CSS.
const textBreakpointClasses = {
	md: { label: 'hidden md:inline-block', iconOnly: 'md:hidden' },
	lg: { label: 'hidden lg:inline-block', iconOnly: 'lg:hidden' },
	xl: { label: 'hidden xl:inline-block', iconOnly: 'xl:hidden' },
} as const;
type TextBreakpoint = keyof typeof textBreakpointClasses;

const adminMenuItem: MenuItem = {
	to: '/admin',
	icon: <ShieldIcon />,
	text: 'Admin',
	textBreakpoint: 'xl',
	// The link sits on the pointer's way to the bell, and /admin lands on Notifications, which many staff can't open.
	preload: false,
};

export function Navbar() {
	const { mutate: signOut, isPending: signingOut } = useLogoutMutation();
	const navigate = useNavigate();
	const { user } = useOverallAuth();
	const router = useRouter();

	const handleSignOut = useCallback(() => {
		signOut(undefined, {
			onSuccess: async () => {
				toast.success('Success', {
					description: 'You have been signed out successfully.',
					action: {
						label: 'Dismiss',
						onClick: () => toast.dismiss(),
					},
				});
				void navigate({ to: '/sign-in' });
				void router.invalidate();
			},
		});
	}, [signOut, router, navigate]);

	const menuItems: Array<MenuGroup | MenuItem> = useMemo(
		() =>
			[
				{
					to: 'https://docs.harper.fast/',
					target: '_blank',
					icon: <BookOpenTextIcon />,
					text: 'Docs',
					textBreakpoint: isLocalStudio ? 'md' : 'xl',
				},
				{
					to: 'https://github.com/HarperFast/studio/issues',
					target: '_blank',
					icon: <BugIcon />,
					text: 'Report an Issue',
					textBreakpoint: isLocalStudio ? 'lg' : 'xl',
				},
				{
					to: 'https://discord.gg/VzZuaw3Xay',
					target: '_blank',
					icon: <DiscordLogo />,
					text: 'Discord',
					textBreakpoint: isLocalStudio ? 'lg' : 'xl',
				},
			] satisfies Array<MenuGroup | MenuItem>,
		[],
	);

	if (!user) {
		return <AnonymousNav />;
	}
	return (
		<>
			<MobileNav
				menuItems={menuItems}
				user={user}
				accountMenu={<AccountMenu user={user} onSignOut={handleSignOut} signingOut={signingOut} />}
			/>
			<DesktopNav
				menuItems={menuItems}
				user={user}
				accountMenu={<AccountMenu user={user} onSignOut={handleSignOut} signingOut={signingOut} includeAdmin={false} />}
			/>
		</>
	);
}

interface MenuGroup {
	text: string;
	items: MenuItem[];
}

interface MenuItem {
	to?: string;
	onClick?: () => void;
	icon: ReactNode;
	text: string;
	target?: string;
	textBreakpoint: TextBreakpoint;
	preload?: false;
}

function isMenuGroup(item: MenuGroup | MenuItem): item is MenuGroup {
	return (item as MenuGroup).items !== undefined;
}

function AnonymousNav() {
	return (
		<div className="flex items-center justify-between">
			<div className="inline-block">
				<Link to="/sign-in">
					<MainLogo />
				</Link>
				<Version />
			</div>
			<NavigationMenu>
				<NavigationMenuList className="text-muted-foreground dark:text-grey-400">
					<NavigationMenuItem>
						<NavigationMenuLink asChild>
							<Link
								to="https://docs.harper.fast/"
								target="_blank"
								rel="noreferrer noopener"
								className="flex-row items-center"
							>
								<BookOpenTextIcon /> <span className="hidden md:inline-block">Docs</span>
							</Link>
						</NavigationMenuLink>
					</NavigationMenuItem>
					<NavigationMenuItem>
						<ThemeToggle />
					</NavigationMenuItem>
					<NavigationMenuItem>
						<NavigationMenuLink asChild>
							<Link to="/sign-in" className="flex-row items-center" activeProps={activeLinkProps}>
								<LogInIcon /> Sign In
							</Link>
						</NavigationMenuLink>
					</NavigationMenuItem>
				</NavigationMenuList>
			</NavigationMenu>
		</div>
	);
}

function DesktopNav(
	{ menuItems, accountMenu, user }: {
		menuItems: Array<MenuGroup | MenuItem>;
		accountMenu: ReactNode;
		user: User | LocalUser;
	},
) {
	const defaultCloudRoute = useMemo(() => getDefaultSignedInCloudRouteForUser(user), [user]);

	return (
		// Hover-capable devices get the inline nav from md up (tooltips cover the icon-only
		// range). Touch-only devices can't hover those tooltips, so they stay on the hamburger
		// until xl, where the word labels fit.
		<div className="hidden md:[@media(hover:hover)]:block xl:block" id="desktop-menu">
			<div className="flex items-center justify-between">
				<div className="inline-block">
					<Link to={isLocalStudio ? defaultInstanceRoute : defaultCloudRoute}>
						<MainLogo />
					</Link>
					<Version />
				</div>
				<NavigationMenu>
					<NavigationMenuList className="text-muted-foreground dark:text-grey-400">
						{!isLocalStudio && (
							<NavigationMenuItem>
								<GlobalSearchTrigger />
							</NavigationMenuItem>
						)}
						{menuItems.map(menuItem =>
							isMenuGroup(menuItem)
								? !!menuItem.items.length && (
									<div key={menuItem.text} className="bg-muted dark:bg-black rounded-2xl flex">
										{menuItem.items.map(innerMenuItem => (
											<DesktopNavItem key={innerMenuItem.text} menuItem={innerMenuItem} />
										))}
									</div>
								)
								: <DesktopNavItem key={menuItem.text} menuItem={menuItem} />
						)}
						{!isLocalStudio && canSeeAdminSection(user) && <DesktopNavItem menuItem={adminMenuItem} />}
						<NavigationMenuItem>
							{isLocalStudio ? <ActivityBell /> : <NotificationBell />}
						</NavigationMenuItem>
						<NavigationMenuItem>{accountMenu}</NavigationMenuItem>
					</NavigationMenuList>
				</NavigationMenu>
			</div>
		</div>
	);
}

function DesktopNavItem({ menuItem }: { menuItem: MenuItem }) {
	const classes = textBreakpointClasses[menuItem.textBreakpoint];
	return (
		<NavigationMenuItem className="text-muted-foreground dark:text-gray-400 hover:text-foreground dark:hover:text-white">
			<Tooltip>
				<TooltipTrigger asChild>
					<NavigationMenuLink asChild>
						<Link
							to={menuItem.to}
							onClick={menuItem.onClick}
							preload={menuItem.preload}
							// The label is display:none below textBreakpoint, so give the link a stable
							// accessible name (the tooltip only wires aria-describedby, not a name).
							aria-label={menuItem.text}
							className="flex-row items-center"
							target={menuItem.target}
							activeProps={menuItem.to ? activeLinkProps : undefined}
						>
							{menuItem.icon}
							<span className={classes.label}>{menuItem.text}</span>
							<span className={classes.iconOnly}>&nbsp;</span>
						</Link>
					</NavigationMenuLink>
				</TooltipTrigger>
				{/* The label is hidden until textBreakpoint, so the tooltip only helps in the narrower icon view. */}
				<TooltipContent side="bottom" className={classes.iconOnly}>{menuItem.text}</TooltipContent>
			</Tooltip>
		</NavigationMenuItem>
	);
}

function MobileNav(
	{ menuItems, accountMenu, user }: {
		menuItems: Array<MenuGroup | MenuItem>;
		accountMenu: ReactNode;
		user: User | LocalUser;
	},
) {
	const defaultCloudRoute = useMemo(() => getDefaultSignedInCloudRouteForUser(user), [user]);
	const [isMenuOpen, setIsMenuOpen] = useState(false);
	const toggleMenu = useCallback(() => setIsMenuOpen(open => !open), []);
	const closeMenu = useCallback(() => setIsMenuOpen(false), []);

	return (
		// Mirror of DesktopNav: hover devices drop the hamburger at md, touch-only keeps it until xl.
		<div className="md:[@media(hover:hover)]:hidden xl:hidden" id="mobile-menu">
			<div className="flex items-center justify-between">
				<Link to={isLocalStudio ? defaultInstanceRoute : defaultCloudRoute}>
					<MainLogo />
				</Link>
				<Version />
				<div className="flex items-center">
					<GlobalSearchTrigger />
					{isLocalStudio ? <ActivityBell /> : <NotificationBell />}
					{accountMenu}
					<button
						type="button"
						className="shadow-xs text-muted-foreground dark:text-grey-400 hover:text-foreground dark:hover:text-white hover:bg-muted dark:hover:bg-black-dark"
						onClick={toggleMenu}
					>
						<span className="sr-only">{isMenuOpen ? 'Close menu' : 'Open menu'}</span>
						{isMenuOpen ? <X /> : <Menu />}
					</button>
				</div>
			</div>
			<div
				className={`${
					isMenuOpen ? 'fixed' : 'hidden'
				} top-40 bottom-0 left-0 right-0 bg-foreground/20 dark:bg-black-dark dark:opacity-70`}
				onClick={closeMenu}
			>
			</div>
			<div
				className={`${
					isMenuOpen ? 'block' : 'hidden'
				} md:hidden z-50 space-y-1 pb-3 bg-card border-b border-border dark:bg-black-dark dark:border-none absolute left-0 top-full w-full rounded-b-md`}
			>
				{menuItems.map(menuItem =>
					isMenuGroup(menuItem)
						? !!menuItem.items.length && (
							<div key={menuItem.text} className="bg-muted dark:bg-black pl-10 pr-2 py-2">
								{menuItem.items.map(innerMenuItem => (
									<MobileNavItem key={innerMenuItem.text} menuItem={innerMenuItem} onClick={closeMenu} />
								))}
							</div>
						)
						: <MobileNavItem key={menuItem.text} menuItem={menuItem} onClick={closeMenu} />
				)}
			</div>
		</div>
	);
}

function MobileNavItem({ menuItem, onClick }: { menuItem: MenuItem; onClick: () => void }) {
	const linkOnClick = useCallback(() => {
		menuItem.onClick?.();
		onClick();
	}, [menuItem, onClick]);
	return (
		<Link
			to={menuItem.to}
			onClick={linkOnClick}
			target={menuItem.target}
			className="flex flex-row px-3 py-2 text-base font-medium rounded-md text-muted-foreground dark:text-gray-400 hover:text-foreground dark:hover:text-white"
			activeProps={menuItem.to ? activeLinkProps : undefined}
		>
			{menuItem.icon}
			<span className="ml-4">
				{menuItem.text}
			</span>
		</Link>
	);
}
