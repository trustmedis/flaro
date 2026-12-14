import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/siteplane/components/card';
import { Code, CodeBlock } from '@/siteplane/components/code';
import { Field } from '@/siteplane/components/field';
import {
  Select,
  SelectItem,
  SelectLabel,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/siteplane/components/select';
import type { AdminApp } from '../api';

interface QuickStartViewProps {
  apps: Array<AdminApp>;
  appId: string;
  onAppIdChange: (id: string) => void;
}

export function QuickStartView({ apps, appId, onAppIdChange }: QuickStartViewProps) {
  const appItems = apps.map((app) => ({ value: app.id, label: `${app.name} (${app.id})` }));

  const app = appId || 'app_...';
  const secure = location.protocol === 'https:';
  const host = location.hostname;
  const wsLines = secure
    ? `  wssPort: 443,\n  forceTLS: true,`
    : `  wsPort: ${location.port || 80},\n  forceTLS: false,`;

  const listenerSnippet = `import Pusher from 'pusher-js';

const pusher = new Pusher('${app}', {
  wsHost: '${host}',
${wsLines}
  enabledTransports: ['ws', 'wss'],
  disableStats: true,
  cluster: 'x',
});

const channel = pusher.subscribe('public:orders');
channel.bind('order.created', (data) => {
  console.log('received', data);
});`;

  const publisherSnippet = `import { createHash, createHmac } from 'node:crypto';

const APP_ID = '${app}';
const SECRET = '<tokenSecret>'; // from Manage app → token secret

async function publish(channel, event, payload) {
  const body = JSON.stringify({ name: event, channel, data: JSON.stringify(payload) });
  const q = new URLSearchParams({
    auth_key: APP_ID,
    auth_timestamp: String(Math.floor(Date.now() / 1000)),
    auth_version: '1.0',
    body_md5: createHash('md5').update(body).digest('hex'),
  });
  q.sort();
  const str = 'POST\\n/apps/' + APP_ID + '/events\\n' + q.toString();
  q.set('auth_signature', createHmac('sha256', SECRET).update(str).digest('hex'));
  const res = await fetch(\`${location.origin}/apps/\${APP_ID}/events?\${q}\`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });
  if (!res.ok) throw new Error('publish failed: ' + res.status);
}

await publish('public:orders', 'order.created', { orderId: 42, status: 'paid' });`;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Quick start</CardTitle>
          <CardDescription>
            Pusher-compatible — the browser uses <Code>pusher-js</Code> and the backend a raw API
            call with the standard Pusher HMAC signature. <Code>key</Code> is the appId,
            <Code> secret</Code> is the tokenSecret.
          </CardDescription>
        </div>
      </CardHeader>
      <CardPanel className="flex flex-col gap-4">
        <Field className="w-72" name="appId">
          <Select
            items={appItems}
            name="appId"
            onValueChange={(value) => onAppIdChange(String(value))}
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
        <div>
          <div className="mb-2 font-medium text-sm">Listener — browser</div>
          <CodeBlock copyable language="tsx" value={listenerSnippet} />
        </div>
        <div>
          <div className="mb-2 font-medium text-sm">Publisher — backend</div>
          <CodeBlock copyable language="tsx" value={publisherSnippet} />
        </div>
      </CardPanel>
    </Card>
  );
}
