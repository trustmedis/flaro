import { useState } from 'react';
import type { FormEvent } from 'react';
import { CodeBlock } from '@/siteplane/components/code';
import { Button } from '@/siteplane/components/button';
import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/siteplane/components/card';
import { Field, FieldDescription, FieldLabel } from '@/siteplane/components/field';
import { Form } from '@/siteplane/components/form';
import { Input } from '@/siteplane/components/input';
import {
  Select,
  SelectItem,
  SelectLabel,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/siteplane/components/select';
import { TagsInput } from '@/siteplane/components/tags-input';
import { api } from '../api';
import { notify } from '../notify';
import type { AdminApp } from '../api';

interface GenerateTokenViewProps {
  apps: Array<AdminApp>;
  appId: string;
  onAppIdChange: (id: string) => void;
  run: (fn: () => Promise<void>) => void;
}

export function GenerateTokenView({ apps, appId, onAppIdChange, run }: GenerateTokenViewProps) {
  const [sub, setSub] = useState('user-1');
  const [channels, setChannels] = useState<Array<string>>(['public:*']);
  const [iss, setIss] = useState('');
  const [ttl, setTtl] = useState('300');
  const [generated, setGenerated] = useState('');

  const appItems = apps.map((app) => ({ value: app.id, label: `${app.name} (${app.id})` }));

  const ttlNum = Number(ttl);
  const canSubmit =
    Boolean(appId) &&
    sub.trim().length > 0 &&
    Number.isInteger(ttlNum) &&
    ttlNum >= 1 &&
    ttlNum <= 300;

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(async () => {
      const r = await api<{ token: string }>(`/apps/${appId}/tokens`, {
        method: 'POST',
        body: JSON.stringify({ sub, channels, iss: iss || undefined, ttl: Number(ttl) }),
      });
      setGenerated(r.token);
      notify.success('Subscriber token generated');
    });
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <div>
          <CardTitle>Generate subscriber token</CardTitle>
          <CardDescription>
            Issue a short-lived subscriber JWT, signed server-side with the
            application&apos;s token secret.
          </CardDescription>
        </div>
      </CardHeader>
      <CardPanel>
        <Form className="grid gap-4 sm:grid-cols-2" onSubmit={generate}>
          <Field className="sm:col-span-2" name="appId">
            <Select
              items={appItems}
              name="appId"
              onValueChange={(value) => { onAppIdChange(String(value)); setGenerated(''); }}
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
          <Field name="sub">
            <FieldLabel>Subject</FieldLabel>
            <Input onChange={(e) => setSub(e.target.value)} required value={sub} />
          </Field>
          <Field name="channels">
            <FieldLabel>Channel patterns</FieldLabel>
            <TagsInput
              onValueChange={setChannels}
              placeholder="Add a pattern"
              value={channels}
            />
            <FieldDescription>
              Glob patterns such as public:* or presence-room-1.
            </FieldDescription>
          </Field>
          <Field name="iss">
            <FieldLabel>Issuer</FieldLabel>
            <Input
              onChange={(e) => setIss(e.target.value)}
              placeholder={`${appId || 'app'}-backend`}
              value={iss}
            />
          </Field>
          <Field name="ttl">
            <FieldLabel>TTL (seconds, ≤ 300)</FieldLabel>
            <Input
              max={300}
              min={1}
              onChange={(e) => setTtl(e.target.value)}
              required
              type="number"
              value={ttl}
            />
          </Field>
          <div className="sm:col-span-2">
            <Button disabled={!canSubmit} type="submit" variant="accent">Generate token</Button>
          </div>
        </Form>
        {generated ? (
          <div className="mt-5">
            <CodeBlock copyable mask size="sm" title="Subscriber token" value={generated} />
          </div>
        ) : null}
      </CardPanel>
    </Card>
  );
}
