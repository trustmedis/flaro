import { useRef, useState } from 'react';
import { Badge } from '@/siteplane/components/badge';
import { Button } from '@/siteplane/components/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/siteplane/components/card';
import { Field, FieldLabel } from '@/siteplane/components/field';
import { Input } from '@/siteplane/components/input';
import { ScrollArea } from '@/siteplane/components/scroll-area';
import {
  Select,
  SelectItem,
  SelectLabel,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/siteplane/components/select';
import { Separator } from '@/siteplane/components/separator';
import { Textarea } from '@/siteplane/components/textarea';
import { api } from '../api';
import { notify } from '../notify';
import type { AdminApp } from '../api';

type LogKind = 'general' | 'consumer' | 'publisher';

const LOG_SECTIONS: Array<{ kind: LogKind; title: string; empty: string }> = [
  { kind: 'general', title: 'General', empty: 'No lifecycle events yet.' },
  { kind: 'consumer', title: 'Consumer', empty: 'No socket frames yet.' },
  { kind: 'publisher', title: 'Publisher', empty: 'No publishes yet.' },
];

interface TestConsoleViewProps {
  apps: Array<AdminApp>;
  appId: string;
  onAppIdChange: (id: string) => void;
  run: (fn: () => Promise<void>) => void;
}

export function TestConsoleView({ apps, appId, onAppIdChange, run }: TestConsoleViewProps) {
  const [channel, setChannel] = useState('public:demo');
  const [pubChannel, setPubChannel] = useState('public:demo');
  const [event, setEvent] = useState('test.ping');
  const [data, setData] = useState('{"hello":"world"}');
  const [testLog, setTestLog] = useState<Array<{ id: number; kind: LogKind; line: string }>>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const logSeq = useRef(0);

  const tlog = (kind: LogKind, message: string) => {
    const entry = {
      id: ++logSeq.current,
      kind,
      line: `${new Date().toLocaleTimeString()} ${message}`,
    };
    setTestLog((log) => [...log.slice(-150), entry]);
  };
  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
  const appItems = apps.map((app) => ({ value: app.id, label: `${app.name} (${app.id})` }));

  function openSocket(token: string) {
    const ws = new WebSocket(`${wsUrl}/v1/connect?token=${encodeURIComponent(token)}`);
    ws.onopen = () => {
      setWsConnected(true);
      tlog('general', 'connected');
      notify.success(`Connected to ${appId}`);
    };
    ws.onclose = (e) => {
      setWsConnected(false);
      tlog('general', `closed ${e.code}`);
      notify.info(`Disconnected (${e.code})`);
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
    };
    ws.onerror = () => {
      tlog('general', 'socket error');
      notify.error('WebSocket error');
    };
    ws.onmessage = (e) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(e.data));
      } catch {
        parsed = undefined;
      }
      if (typeof parsed !== 'object' || parsed === null) {
        tlog('consumer', `<< ${String(e.data)}`);
        return;
      }
      tlog('consumer', `<< ${JSON.stringify(parsed)}`);
      const type = 'type' in parsed ? parsed.type : undefined;
      const channel = 'channel' in parsed ? String(parsed.channel) : 'channel';
      const err =
        'error' in parsed &&
        typeof parsed.error === 'object' &&
        parsed.error !== null &&
        'message' in parsed.error
          ? String(parsed.error.message)
          : undefined;
      if (type === 'subscription.succeeded') {
        notify.success(`Subscribed to ${channel}`);
      } else if (
        type === 'subscription.failed' ||
        type === 'connection.error' ||
        type === 'error'
      ) {
        notify.error(err ?? String(type));
      } else if (type === 'event') {
        notify.info(`Event on ${channel}`);
      }
    };
    wsRef.current = ws;
  }

  function toggleConnect() {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
      setWsConnected(false);
      tlog('general', 'disconnected');
      return;
    }
    run(async () => {
      // Mint through the admin API: the stored tokenSecret signs it, and the
      // channel claim covers exactly the channel in the field.
      const r = await api<{ token: string }>(`/apps/${appId}/tokens`, {
        method: 'POST',
        body: JSON.stringify({ sub: 'console-probe', channels: [channel], ttl: 300 }),
      });
      tlog('general', 'token minted via admin API');
      openSocket(r.token);
    });
  }

  function selectApp(id: string) {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
      setWsConnected(false);
      tlog('general', 'disconnected (application changed)');
    }
    onAppIdChange(id);
  }

  const send = (payload: unknown) => {
    tlog('consumer', `>> ${JSON.stringify(payload)}`);
    wsRef.current?.send(JSON.stringify(payload));
  };

  function publish() {
    try {
      JSON.parse(data || '{}');
    } catch (error) {
      tlog(
        'publisher',
        `publish error invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    run(async () => {
      const parsed: unknown = JSON.parse(data || '{}');
      const r = await api<{ eventId: string; accepted: boolean }>(`/apps/${appId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ channel: pubChannel, event, data: parsed }),
      });
      tlog('publisher', `publish ok ${r.eventId} ${pubChannel} ${event} ${data}`);
      notify.success(`Published ${event} to ${pubChannel}`);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Realtime connection</CardTitle>
            <CardDescription>
              Pick an application — a subscriber token is minted for you on connect.
            </CardDescription>
          </div>
          <CardAction>
            <Badge variant={wsConnected ? 'success' : 'secondary'}>
              {wsConnected ? 'connected' : 'disconnected'}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardPanel className="flex flex-col gap-4">
          <Field name="appId">
            <Select
              items={appItems}
              name="appId"
              onValueChange={(value) => selectApp(String(value))}
              required
              value={appId || null}
            >
              <SelectLabel>Application</SelectLabel>
              <SelectTrigger>
                <SelectValue placeholder="Choose an application" />
              </SelectTrigger>
              <SelectPopup>
                {appItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          <div className="flex flex-wrap items-end gap-2">
            <Field className="min-w-48 flex-1" name="channel">
              <FieldLabel>Channel</FieldLabel>
              <Input onChange={(e) => setChannel(e.target.value)} value={channel} />
            </Field>
            <Button
              disabled={!wsConnected && !appId}
              onClick={toggleConnect}
              variant={wsConnected ? 'destructive' : 'accent'}
            >
              {wsConnected ? 'Disconnect' : 'Connect'}
            </Button>
            <Button
              disabled={!wsConnected}
              onClick={() => send({ type: 'subscribe', requestId: `t_${Date.now()}`, channel })}
              variant="muted-accent"
            >
              Subscribe
            </Button>
            <Button
              disabled={!wsConnected}
              onClick={() => send({ type: 'unsubscribe', requestId: `t_${Date.now()}`, channel })}
              variant="outline-destructive"
            >
              Unsubscribe
            </Button>
          </div>
        </CardPanel>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Publish event</CardTitle>
            <CardDescription>
              Send an event to {appId || 'an application'} through the admin API.
            </CardDescription>
          </div>
        </CardHeader>
        <CardPanel className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="event">
              <FieldLabel>Event</FieldLabel>
              <Input onChange={(e) => setEvent(e.target.value)} value={event} />
            </Field>
            <Field name="pubChannel">
              <FieldLabel>Channel</FieldLabel>
              <Input onChange={(e) => setPubChannel(e.target.value)} value={pubChannel} />
            </Field>
          </div>
          <Field name="data">
            <FieldLabel>Data (JSON)</FieldLabel>
            <Textarea onChange={(e) => setData(e.target.value)} rows={3} value={data} />
          </Field>
          <div>
            <Button disabled={!appId} onClick={publish} variant="accent">
              Publish event
            </Button>
          </div>
        </CardPanel>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Log</CardTitle>
            <CardDescription>
              Connection lifecycle, WebSocket frames, and publish results.
            </CardDescription>
          </div>
          <CardAction>
            <Button onClick={() => setTestLog([])} size="xs" variant="ghost">
              Clear
            </Button>
          </CardAction>
        </CardHeader>
        <Separator />
        <CardPanel>
          <div className="grid gap-4 md:grid-cols-3">
            {LOG_SECTIONS.map(({ kind, title, empty }) => {
              const entries = testLog.filter((entry) => entry.kind === kind);
              return (
                <div key={kind}>
                  <div className="mb-2 font-medium text-sm">{title}</div>
                  <ScrollArea className="h-48 rounded-md border bg-muted/30 p-2">
                    <div className="font-mono text-xs leading-5">
                      {entries.length === 0 ? (
                        <p className="text-muted-foreground">{empty}</p>
                      ) : (
                        entries.map((entry) => <div key={entry.id}>{entry.line}</div>)
                      )}
                    </div>
                  </ScrollArea>
                </div>
              );
            })}
          </div>
        </CardPanel>
      </Card>
    </div>
  );
}
