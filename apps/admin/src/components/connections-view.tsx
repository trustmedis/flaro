import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { PaperPlaneTiltIcon, PlugsConnectedIcon } from '@phosphor-icons/react/dist/ssr';
import { Badge } from '@/siteplane/components/badge';
import { Button } from '@/siteplane/components/button';
import { Card, CardPanel } from '@/siteplane/components/card';
import { CodeBlock } from '@/siteplane/components/code';
import { CopyButton } from '@/siteplane/components/copy-button';
import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from '@/siteplane/components/data-list';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/siteplane/components/empty-state';
import { Field, FieldLabel } from '@/siteplane/components/field';
import { Form } from '@/siteplane/components/form';
import { Input } from '@/siteplane/components/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/siteplane/components/select';
import { ScrollArea } from '@/siteplane/components/scroll-area';
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from '@/siteplane/components/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/siteplane/components/table';
import { Textarea } from '@/siteplane/components/textarea';
import { api } from '../api';
import { notify } from '../notify';
import type {
  AppChannel,
  AppChannelsResponse,
  ConnectionsResponse,
  LiveConnection,
  ProbeResult,
} from '../api';
import { LiveRefreshHeader } from './live-refresh-header';
import { TablePagination } from './table-pagination';

const POLL_MS = 3000;
const PAGE_SIZE = 10;

const connKey = (conn: Pick<LiveConnection, 'appId' | 'connId'>) => `${conn.appId}:${conn.connId}`;

function formatConnectedAt(ts: number): string {
  if (!ts) {
    return '—';
  }
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}

interface ConnectionsViewProps {
  onError: (message: string) => void;
}

function ProbePanel({
  appChannels,
  channel,
  conn,
  onChannelChange,
  onError,
}: {
  appChannels: Array<AppChannel>;
  channel: string;
  conn: LiveConnection;
  onChannelChange: (channel: string) => void;
  onError: (message: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const channelOptions = [...new Set([...appChannels.map((c) => c.name), ...conn.channels])];

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const eventName = String(form.get('event') ?? '') || 'debug';
    let data: unknown;
    try {
      data = JSON.parse(String(form.get('data') ?? '') || '{}');
    } catch {
      setFieldError('Payload must be valid JSON.');
      return;
    }
    setFieldError(null);
    setSending(true);
    try {
      const r = await api<ProbeResult>(`/apps/${conn.appId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ channel, event: eventName, data }),
      });
      setResult(r);
      notify.success(
        `Delivered to ${r.delivered} socket${r.delivered === 1 ? '' : 's'} on ${channel}`,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const frame = result ? (conn.mode === 'pusher' ? result.frames.pusher : result.frames.rth) : null;

  return (
    <div className="flex flex-col gap-3">
      <Form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field name="channel">
            <FieldLabel>Channel</FieldLabel>
            <Input
              list={`probe-channels-${conn.connId}`}
              name="channel"
              onChange={(e) => onChannelChange(e.target.value)}
              placeholder="channel-name"
              required
              value={channel}
            />
            <datalist id={`probe-channels-${conn.connId}`}>
              {channelOptions.map((ch) => (
                <option key={ch} value={ch} />
              ))}
            </datalist>
          </Field>
          <Field name="event">
            <FieldLabel>Event name</FieldLabel>
            <Input defaultValue="debug" name="event" required />
          </Field>
        </div>
        <Field name="data">
          <FieldLabel>Payload (JSON)</FieldLabel>
          <Textarea className="font-mono text-xs" defaultValue='{"debug": true}' rows={3} />
          {fieldError ? <span className="text-destructive text-xs">{fieldError}</span> : null}
        </Field>
        <Button loading={sending} type="submit" variant="accent">
          <PaperPlaneTiltIcon aria-hidden="true" />
          Send to channel
        </Button>
      </Form>
      {result && frame ? (
        <div className="flex flex-col gap-2">
          <span className="text-muted-foreground text-xs">
            Delivered to {result.delivered} socket{result.delivered === 1 ? '' : 's'} — frame sent
            to this {conn.mode} connection:
          </span>
          <CodeBlock
            copyable
            language="json"
            size="sm"
            value={JSON.stringify(JSON.parse(frame), null, 2)}
          />
        </div>
      ) : null}
    </div>
  );
}

function ConnectionDetailEmpty({ missing }: { missing: boolean }) {
  return (
    <Empty className="px-4 py-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugsConnectedIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{missing ? 'Connection closed' : 'Nothing selected'}</EmptyTitle>
        <EmptyDescription>
          {missing
            ? 'This socket disconnected since you selected it.'
            : 'Click a connection in the table to see its details and probe its channels.'}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function ConnectionDataList({ conn }: { conn: LiveConnection }) {
  return (
    <DataList>
      <DataListItem>
        <DataListLabel>Connection ID</DataListLabel>
        <DataListValue className="flex items-center gap-1">
          <span className="min-w-0 font-mono text-xs">{conn.connId}</span>
          <CopyButton value={conn.connId} />
        </DataListValue>
      </DataListItem>
      <DataListItem>
        <DataListLabel>Application</DataListLabel>
        <DataListValue className="flex items-center gap-2">
          {conn.appName}
          <Badge variant="outline">{conn.environment}</Badge>
        </DataListValue>
      </DataListItem>
      <DataListItem>
        <DataListLabel>Mode</DataListLabel>
        <DataListValue>
          <Badge variant={conn.mode === 'pusher' ? 'accent' : 'secondary'}>{conn.mode}</Badge>
        </DataListValue>
      </DataListItem>
      <DataListItem>
        <DataListLabel>Host</DataListLabel>
        <DataListValue>
          <span className="font-mono text-xs">{conn.host || '—'}</span>
        </DataListValue>
      </DataListItem>
      <DataListItem>
        <DataListLabel>User agent</DataListLabel>
        <DataListValue>
          <span className="break-all text-xs">{conn.userAgent || '—'}</span>
        </DataListValue>
      </DataListItem>
      <DataListItem>
        <DataListLabel>Connected</DataListLabel>
        <DataListValue>
          <span className="text-xs">
            {conn.connectedAt
              ? `${new Date(conn.connectedAt).toLocaleString()} (${formatConnectedAt(conn.connectedAt)})`
              : '—'}
          </span>
        </DataListValue>
      </DataListItem>
    </DataList>
  );
}

const sheetSection = 'p-4 lg:p-5';
const sheetHeading = 'mb-2 font-medium text-muted-foreground text-xs uppercase tracking-wide';

// Channel names carry the client domain as a prefix ({domain}{type}_…), e.g.
// c4105ke1501.kfd.co.idpoli_semua_… or 192.168.103.98_pelayanan1_farmasi_… —
// extract it to scope the app's channel list to this socket's site.
function domainPrefix(name: string): string | null {
  const m =
    /^((?:[\w-]+\.)+(?:co\.id|id|local|dev|com|net|org)|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?)/.exec(
      name,
    );
  return m?.[1] ?? null;
}

function AppChannelColumn({
  appChannels,
  channel,
  conn,
  onPick,
}: {
  appChannels: Array<AppChannel>;
  channel: string;
  conn: LiveConnection;
  onPick: (channel: string) => void;
}) {
  const socketPrefix = conn.channels.map(domainPrefix).find((p) => p !== null) ?? '';
  const [filter, setFilter] = useState(socketPrefix);
  const q = filter.toLowerCase();
  const sorted = [...appChannels].sort(
    (a, b) => b.subscribers - a.subscribers || a.name.localeCompare(b.name),
  );
  const shown = sorted.filter((ch) => ch.name.toLowerCase().includes(q));

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2">
      <div className={sheetHeading}>Subscribed by this socket</div>
      <div className="flex flex-wrap gap-1">
        {conn.channels.length === 0 ? (
          <span className="text-muted-foreground text-xs">—</span>
        ) : (
          conn.channels.map((ch) => (
            <Badge className="max-w-full truncate" key={ch} title={ch} variant="accent">
              {ch}
            </Badge>
          ))
        )}
      </div>
      <div className={`${sheetHeading} mt-3 flex items-baseline justify-between gap-2`}>
        <span className="min-w-0 truncate">
          Channels on {conn.appName}
          {socketPrefix && filter === socketPrefix ? ` matching ${socketPrefix}` : ''} (
          {shown.length}/{appChannels.length})
        </span>
        {filter !== '' ? (
          <button
            className="shrink-0 cursor-pointer text-accent text-xs normal-case hover:underline"
            onClick={() => setFilter('')}
            type="button"
          >
            Show all
          </button>
        ) : null}
      </div>
      <Input
        aria-label="Filter channels"
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter channels…"
        value={filter}
      />
      <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
        <div className="flex flex-col p-1">
          {shown.length === 0 ? (
            <span className="p-2 text-muted-foreground text-xs">No channels match.</span>
          ) : (
            shown.map((ch) => (
              <button
                aria-pressed={ch.name === channel}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs ${
                  ch.name === channel ? 'bg-accent/10' : 'hover:bg-accent/10'
                }`}
                key={ch.name}
                onClick={() => onPick(ch.name)}
                title={ch.name}
                type="button"
              >
                <span
                  className={`min-w-0 truncate font-mono ${ch.name === channel ? 'font-medium text-accent' : ''}`}
                >
                  {ch.name}
                </span>
                <span
                  className={`shrink-0 tabular-nums ${ch.subscribers > 0 ? 'font-medium text-accent' : 'text-muted-foreground'}`}
                >
                  {ch.subscribers} sub{ch.subscribers === 1 ? '' : 's'}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
      <span className="text-muted-foreground text-xs">Click a channel to fill the probe.</span>
    </div>
  );
}

function ConnectionSheet({
  conn,
  missing,
  onClose,
  onError,
  open,
}: {
  conn: LiveConnection | null;
  missing: boolean;
  onClose: () => void;
  onError: (message: string) => void;
  open: boolean;
}) {
  return (
    <Sheet
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      open={open}
    >
      {/* The three columns need ~1 000 px; the popup's own max-w-100 caps a
       * side sheet at 400, so widen it here. */}
      <SheetPopup className="max-w-5xl">
        <ConnectionSheetBody
          conn={conn}
          key={conn === null ? 'gone' : connKey(conn)}
          missing={missing}
          onError={onError}
        />
      </SheetPopup>
    </Sheet>
  );
}

function ConnectionSheetBody({
  conn,
  missing,
  onError,
}: {
  conn: LiveConnection | null;
  missing: boolean;
  onError: (message: string) => void;
}) {
  const appId = conn?.appId;
  const [probeChannel, setProbeChannel] = useState('');

  const { data: channelsData } = useQuery({
    queryKey: ['app-channels', appId],
    queryFn: () => api<AppChannelsResponse>(`/apps/${appId}/channels`).catch(() => null),
    enabled: appId !== undefined,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });
  const appChannels = channelsData?.channels ?? [];

  if (conn === null) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>Connection</SheetTitle>
        </SheetHeader>
        <ScrollArea className="min-h-0" fill scrollFade>
          <div className="flex min-h-full items-center justify-center p-6">
            <ConnectionDetailEmpty missing={missing} />
          </div>
        </ScrollArea>
      </>
    );
  }

  const channel = probeChannel || conn.channels[0] || '';

  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-mono">{conn.connId}</span>
          <CopyButton value={conn.connId} />
        </SheetTitle>
        <SheetDescription>
          {conn.appName} · {conn.mode}
        </SheetDescription>
      </SheetHeader>
      <ScrollArea className="min-h-0" fill scrollFade>
        <div className="grid min-h-full divide-y lg:grid-cols-3 lg:divide-x lg:divide-y-0">
          <section className={sheetSection}>
            <div className={sheetHeading}>Identity</div>
            <ConnectionDataList conn={conn} />
          </section>
          <section className={sheetSection}>
            <AppChannelColumn
              appChannels={appChannels}
              channel={channel}
              conn={conn}
              onPick={setProbeChannel}
            />
          </section>
          <section className={sheetSection}>
            <div className={sheetHeading}>Probe</div>
            <ProbePanel
              appChannels={appChannels}
              channel={channel}
              conn={conn}
              onChannelChange={setProbeChannel}
              onError={onError}
            />
          </section>
        </div>
      </ScrollArea>
    </>
  );
}

export function ConnectionsView({ onError }: ConnectionsViewProps) {
  const { data, isRefetching, refetch } = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<ConnectionsResponse>('/connections'),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });
  const [page, setPage] = useState(1);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [appFilter, setAppFilter] = useState('all');
  const [modeFilter, setModeFilter] = useState('all');

  const connections = data?.connections ?? [];
  const appItems = [
    { value: 'all', label: 'All applications' },
    ...[...new Set(connections.map((c) => `${c.appId}‖${c.appName}`))].map((pair) => {
      const [id, name] = pair.split('‖');
      return { value: id, label: name };
    }),
  ];
  const q = query.toLowerCase();
  const filtered = connections.filter(
    (c) =>
      (appFilter === 'all' || c.appId === appFilter) &&
      (modeFilter === 'all' || c.mode === modeFilter) &&
      (q === '' || [c.connId, c.appName, c.host].some((v) => v.toLowerCase().includes(q))),
  );
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const selected = selectedKey
    ? (connections.find((c) => connKey(c) === selectedKey) ?? null)
    : null;
  const subscriptionCount = connections.reduce((n, c) => n + c.channels.length, 0);

  return (
    <div className="flex flex-col gap-5">
      <LiveRefreshHeader
        onRefresh={() => {
          void refetch();
        }}
        refreshing={isRefetching}
        updatedAt={data?.at}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Filter connections"
          className="w-72"
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Filter by connection, app, host…"
          value={query}
        />
        <Select
          items={appItems}
          onValueChange={(v) => {
            setAppFilter(String(v));
            setPage(1);
          }}
          value={appFilter}
        >
          <SelectTrigger aria-label="Filter by application" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {appItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          items={[
            { value: 'all', label: 'All modes' },
            { value: 'rth', label: 'rth' },
            { value: 'pusher', label: 'pusher' },
          ]}
          onValueChange={(v) => {
            setModeFilter(String(v));
            setPage(1);
          }}
          value={modeFilter}
        >
          <SelectTrigger aria-label="Filter by mode" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">All modes</SelectItem>
            <SelectItem value="rth">rth</SelectItem>
            <SelectItem value="pusher">pusher</SelectItem>
          </SelectPopup>
        </Select>
        <span className="ms-auto text-muted-foreground text-sm">
          {filtered.length} socket{filtered.length === 1 ? '' : 's'} · {appItems.length - 1} app
          {appItems.length - 1 === 1 ? '' : 's'} · {subscriptionCount} subscription
          {subscriptionCount === 1 ? '' : 's'}
        </span>
      </div>

      <Card>
        <CardPanel className="overflow-clip rounded-b-[inherit] rounded-t-[inherit] p-0">
          <Table
            aria-label="Connected clients"
            onSelectionChange={(keys) => {
              if (keys === 'all') {
                return;
              }
              const next = [...keys][0];
              setSelectedKey(next === undefined ? null : String(next));
            }}
            selectedKeys={selectedKey === null ? new Set<string>() : new Set([selectedKey])}
            selectionMode="single"
          >
            <TableHeader>
              <TableHead aria-label="Status" id="status" />
              <TableHead id="connection" isRowHeader>
                Connection
              </TableHead>
              <TableHead id="app">Application</TableHead>
              <TableHead id="mode">Mode</TableHead>
              <TableHead id="host">Host</TableHead>
              <TableHead id="channels">Channels</TableHead>
              <TableHead id="connected" align="end">
                Connected
              </TableHead>
            </TableHeader>
            <TableBody
              renderEmptyState={() => (
                <Empty className="px-6 py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <PlugsConnectedIcon aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>No connected clients</EmptyTitle>
                    <EmptyDescription>
                      Connections appear here while subscriber or Pusher sockets are open.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            >
              {pageRows.map((conn) => (
                <TableRow
                  className="cursor-pointer"
                  id={connKey(conn)}
                  key={connKey(conn)}
                  textValue={conn.connId}
                >
                  <TableCell>
                    <span
                      aria-label="Connected"
                      className="mx-auto block size-2 rounded-full bg-success"
                      role="img"
                    />
                  </TableCell>
                  <TableCell>
                    <span className="font-mono text-xs">{conn.connId}</span>
                  </TableCell>
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{conn.appName}</span>
                      <Badge variant="outline">{conn.environment}</Badge>
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant={conn.mode === 'pusher' ? 'accent' : 'secondary'}>
                      {conn.mode}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <span className="font-mono text-xs">{conn.host || '—'}</span>
                  </TableCell>
                  <TableCell>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {conn.channels.length}
                    </span>
                  </TableCell>
                  <TableCell align="end">
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {formatConnectedAt(conn.connectedAt)}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {filtered.length > PAGE_SIZE ? (
            <TablePagination onPageChange={setPage} page={currentPage} totalPages={totalPages} />
          ) : null}
        </CardPanel>
      </Card>

      <ConnectionSheet
        conn={selected}
        missing={selected === null && selectedKey !== null}
        onClose={() => setSelectedKey(null)}
        onError={onError}
        open={selectedKey !== null}
      />
    </div>
  );
}
