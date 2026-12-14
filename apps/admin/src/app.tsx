import { useCallback, useEffect, useState } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { SignIn, useAuth, useUser } from '@clerk/clerk-react';
import {
  GaugeIcon,
  KeyIcon,
  LinkSimpleIcon,
  PlugsConnectedIcon,
  RocketIcon,
  ScrollIcon,
  SquaresFourIcon,
} from '@phosphor-icons/react/dist/ssr';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { AccountCard } from '@/siteplane/components/account-card';
import type { AccountCardAccount } from '@/siteplane/components/account-card';
import { Badge } from '@/siteplane/components/badge';
import {
  DashboardShell,
  DashboardShellHeader,
  DashboardShellHeaderTitle,
  DashboardShellInset,
  DashboardShellMain,
  DashboardShellPrimary,
  DashboardShellSidebar,
  DashboardShellSidebarHeader,
  DashboardShellSidebarTrigger,
} from '@/siteplane/components/dashboard-shell';
import {
  SidebarBrand,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/siteplane/components/sidebar';
import { Spinner } from '@/siteplane/components/spinner';
import { toastManager } from '@/siteplane/components/toast';
import { api, setTokenGetter } from './api';
import { FlaroLogo, FlaroMark } from './components/flaro-logo';
import type { AdminApp, AuditEntry } from './api';
import { ApplicationsView } from './components/applications-view';
import { ConnectionsView } from './components/connections-view';
import { DashboardView } from './components/dashboard-view';
import { AuditLogView } from './components/audit-log-view';
import { MintTokenView } from './components/mint-token-view';
import { QuickStartView } from './components/quick-start-view';
import { SecretDialog } from './components/secret-dialog';
import type { SecretValue } from './components/secret-dialog';
import { TestConsoleView } from './components/test-console-view';

const NAV_GROUPS: Array<{ label: string; items: Array<{ path: string; label: string; icon: PhosphorIcon }> }> = [
  {
    label: 'Manage',
    items: [
      { path: '/', label: 'Dashboard', icon: GaugeIcon },
      { path: '/applications', label: 'Applications', icon: SquaresFourIcon },
      { path: '/connections', label: 'Connections', icon: LinkSimpleIcon },
      { path: '/audit', label: 'Audit log', icon: ScrollIcon },
    ],
  },
  {
    label: 'Tools',
    items: [
      { path: '/mint', label: 'Mint token', icon: KeyIcon },
      { path: '/console', label: 'Test console', icon: PlugsConnectedIcon },
      { path: '/quickstart', label: 'Quick start', icon: RocketIcon },
    ],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

const notify = {
  error: (message: string) => toastManager.add({ title: message, type: 'error' }),
  info: (message: string) => toastManager.add({ title: message }),
};

function initialsOf(name: string, email: string): string {
  const source = name.trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

export default function App() {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { user } = useUser();

  useEffect(() => {
    if (!isSignedIn) { setTokenGetter(null); return; }
    setTokenGetter(getToken);
  }, [isSignedIn, getToken]);

  const [location] = useLocation();
  const title = NAV_ITEMS.find((item) => item.path === location)?.label ?? 'Dashboard';
  const [apps, setApps] = useState<Array<AdminApp>>([]);
  const [audit, setAudit] = useState<Array<AuditEntry>>([]);
  const [secret, setSecret] = useState<SecretValue | null>(null);
  const [activeAppId, setActiveAppId] = useState('');

  const logout = useCallback(() => {
    if (isSignedIn) { void signOut(); }
  }, [isSignedIn, signOut]);

  const refresh = useCallback(async () => {
    try {
      const d = await api<{ apps: Array<AdminApp> }>('/apps');
      setApps(d.apps);
      const a = await api<{ entries: Array<AuditEntry> }>('/audit');
      setAudit(a.entries);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : String(error));
      if (error instanceof Error && /403|401/.test(error.message)) {logout();}
    }
  }, [logout]);

  // oxlint-disable-next-line react/set-state-in-effect -- refresh() sets state only after awaits; the effect syncs data when auth state changes
  useEffect(() => { if (isSignedIn) {void refresh();} }, [isSignedIn, refresh]);

  useEffect(() => {
    document.title = `${title} — Flaro Admin`;
  }, [title]);

  const run = (fn: () => Promise<void>) => {
    fn().then(refresh).catch((error: unknown) => {
      notify.error(error instanceof Error ? error.message : String(error));
    });
  };

  if (!isLoaded) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        <Spinner aria-label="Loading" size="lg" />
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 bg-muted/40 p-4">
        <FlaroLogo className="h-10" />
        <SignIn />
        <p className="max-w-sm text-center text-muted-foreground text-xs">
          Requires a Clerk token with an admin claim (JWT template
          realtime-admin, org role, or public_metadata.role). The first user
          to sign in is granted admin automatically.
        </p>
      </div>
    );
  }

  const email = user?.primaryEmailAddress?.emailAddress ?? '';
  const name = user?.fullName ?? email;
  const account: AccountCardAccount = {
    email,
    id: user?.id ?? 'account',
    initials: initialsOf(name, email),
    name,
    src: user?.imageUrl,
  };

  return (
    <DashboardShell defaultOpen>
      <DashboardShellSidebar className="flaro-sidebar" data-theme="dark">
        <DashboardShellSidebarHeader className="pt-3">
          <SidebarMenu className="min-w-0 flex-1">
            <SidebarMenuItem expandTrigger>
              <SidebarBrand render={<Link href="/" />}>
                <FlaroMark className="size-5" />
                Flaro
                <Badge variant="slate">Admin</Badge>
              </SidebarBrand>
            </SidebarMenuItem>
          </SidebarMenu>
        </DashboardShellSidebarHeader>
        <SidebarContent>
          {NAV_GROUPS.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarMenu>
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton
                      active={location === item.path}
                      render={<Link href={item.path} />}
                      tooltip={item.label}
                    >
                      <item.icon aria-hidden="true" className="size-5 shrink-0" />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter>
          <AccountCard
            accountId={account.id}
            accounts={[account]}
            onSignOut={logout}
          />
        </SidebarFooter>
      </DashboardShellSidebar>

      <DashboardShellInset>
        <DashboardShellHeader>
          <DashboardShellSidebarTrigger aria-label="Toggle sidebar" />
          <DashboardShellHeaderTitle>{title}</DashboardShellHeaderTitle>
        </DashboardShellHeader>
        <DashboardShellPrimary aria-label={title}>
          <DashboardShellMain className="flex flex-col gap-5 p-6">
            <Switch>
              <Route path="/">
                <DashboardView onError={notify.error} />
              </Route>
              <Route path="/applications">
                <ApplicationsView
                  apps={apps}
                  refresh={refresh}
                  run={run}
                  setActiveAppId={setActiveAppId}
                  setSecret={setSecret}
                />
              </Route>
              <Route path="/mint">
                <MintTokenView
                  appId={activeAppId}
                  apps={apps}
                  onAppIdChange={setActiveAppId}
                  run={run}
                />
              </Route>
              <Route path="/connections">
                <ConnectionsView onError={notify.error} />
              </Route>
              <Route path="/console">
                <TestConsoleView appId={activeAppId} />
              </Route>
              <Route path="/audit">
                <AuditLogView audit={audit} />
              </Route>
              <Route path="/quickstart">
                <QuickStartView appId={activeAppId} />
              </Route>
              <Route>
                <Redirect replace to="/" />
              </Route>
            </Switch>
          </DashboardShellMain>
        </DashboardShellPrimary>
      </DashboardShellInset>

      <SecretDialog onClose={() => setSecret(null)} secret={secret} />
    </DashboardShell>
  );
}
