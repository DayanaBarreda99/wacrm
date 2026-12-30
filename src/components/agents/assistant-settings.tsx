'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCan } from '@/hooks/use-can';
import type { Step } from '@/lib/assistant/flow';
import type { AssistantSettings as Settings, DayHours, WeekHours } from '@/lib/assistant/settings';

interface StepsResponse {
  flow: { id: string; name: string; status: string } | null;
  steps: Step[];
}

/** Monday first on screen; stored Sunday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
const CLOSED_WEEK: WeekHours = Array(7).fill(null);
const DEFAULT_DAY: DayHours = { open: '09:00', close: '18:00' };

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? '');
  return body as T;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Everything the team can change about the assistant without code. */
export function AssistantSettings() {
  const t = useTranslations('Agents.assistant');
  const canEdit = useCan('edit-settings');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [flow, setFlow] = useState<StepsResponse | null>(null);
  const [texts, setTexts] = useState<Record<string, Record<string, string>>>({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [loaded, steps] = await Promise.all([
        fetchJson<{ settings: Settings }>('/api/assistant/settings'),
        fetchJson<StepsResponse>('/api/assistant/steps'),
      ]);
      setSettings(loaded.settings);
      setFlow(steps);
      setTexts({});
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (failed) {
    return (
      <div className="space-y-3 rounded-xl border border-border bg-card p-8 text-center">
        <p className="text-sm text-muted-foreground">{t('loadError')}</p>
        <Button variant="outline" onClick={() => void load()}>
          {t('retry')}
        </Button>
      </div>
    );
  }
  if (!settings || !flow) {
    return <Loader2 className="mx-auto my-16 size-6 animate-spin text-muted-foreground" />;
  }

  const set = (patch: Partial<Settings>) => setSettings({ ...settings, ...patch });
  const setDay = (day: number, value: DayHours | null) =>
    set({ hours: (settings.hours ?? CLOSED_WEEK).map((h, i) => (i === day ? value : h)) });

  async function save() {
    setSaving(true);
    try {
      await fetchJson('/api/assistant/settings', jsonBody('PUT', settings));
      if (flow?.flow && Object.keys(texts).length > 0) {
        await fetchJson('/api/assistant/steps', jsonBody('PATCH', { flow_id: flow.flow.id, texts }));
      }
      toast.success(t('saved'));
      await load();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t('saveError'));
    } finally {
      setSaving(false);
    }
  }

  const area = (key: 'tone' | 'handoff_rules' | 'handoff_text' | 'after_hours_text', max: number) => (
    <div className="space-y-1.5">
      <Label htmlFor={`assistant-${key}`}>{t(`fields.${key}`)}</Label>
      <Textarea
        id={`assistant-${key}`}
        value={settings[key]}
        maxLength={max}
        rows={2}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </div>
  );

  return (
    <form
      className="max-w-3xl space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {!canEdit ? <p className="text-sm text-muted-foreground">{t('readOnly')}</p> : null}
      <fieldset disabled={!canEdit || saving} className="space-y-6">
        <Section title={t('identity')}>
          <div className="space-y-1.5">
            <Label htmlFor="assistant-name">{t('fields.assistant_name')}</Label>
            <Input
              id="assistant-name"
              value={settings.assistant_name}
              maxLength={40}
              required
              onChange={(e) => set({ assistant_name: e.target.value })}
            />
          </div>
          {area('tone', 1000)}
        </Section>

        <Section title={t('steps')} hint={t('stepsHint', { example: '{{vars.name}}' })}>
          {flow.flow ? (
            <>
              <p className="text-sm text-muted-foreground">
                {t(flow.flow.status === 'active' ? 'flowActive' : 'flowDraft', { name: flow.flow.name })}{' '}
                <Link href={`/flows/${flow.flow.id}`} className="text-primary hover:underline">
                  {t('openFlow')}
                </Link>
              </p>
              {flow.steps.map((step) => (
                <details key={step.node_key} className="rounded-lg border border-border p-3">
                  <summary className="cursor-pointer text-sm font-medium text-foreground">
                    {t.has(`stepNames.${step.node_key}`)
                      ? t(`stepNames.${step.node_key}`)
                      : step.node_key.replaceAll('_', ' ')}
                  </summary>
                  <div className="mt-3 space-y-3">
                    {step.node_key === 'ask_consent' ? (
                      <p className="text-xs text-amber-300">{t('consentWarning')}</p>
                    ) : null}
                    {step.fields.map((field) => {
                      const id = `step-${step.node_key}-${field.key}`;
                      const [kind, index] = field.key.split(':');
                      const value = texts[step.node_key]?.[field.key] ?? field.value;
                      const change = (next: string) =>
                        setTexts((all) => ({
                          ...all,
                          [step.node_key]: { ...all[step.node_key], [field.key]: next },
                        }));
                      return (
                        <div key={field.key} className="space-y-1.5">
                          <Label htmlFor={id} className="text-xs text-muted-foreground">
                            {t(`stepFields.${kind}`, { number: Number(index ?? 0) + 1 })}
                          </Label>
                          {field.max <= 40 ? (
                            <Input id={id} value={value} maxLength={field.max} onChange={(e) => change(e.target.value)} />
                          ) : (
                            <Textarea id={id} value={value} maxLength={field.max} rows={3} onChange={(e) => change(e.target.value)} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
              ))}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('noFlow')}{' '}
              <Link href="/flows" className="text-primary hover:underline">
                {t('goToFlows')}
              </Link>
            </p>
          )}
        </Section>

        <Section title={t('faqs')} hint={t('faqsHint')}>
          {settings.faqs.map((faq, i) => {
            const change = (patch: Partial<typeof faq>) =>
              set({ faqs: settings.faqs.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
            return (
              <div key={i} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex gap-2">
                  <Input
                    aria-label={t('question')}
                    placeholder={t('question')}
                    value={faq.question}
                    maxLength={300}
                    onChange={(e) => change({ question: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('removeFaq')}
                    onClick={() => set({ faqs: settings.faqs.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <Textarea
                  aria-label={t('answer')}
                  placeholder={t('answer')}
                  value={faq.answer}
                  maxLength={1000}
                  rows={2}
                  onChange={(e) => change({ answer: e.target.value })}
                />
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={settings.faqs.length >= 50}
            onClick={() => set({ faqs: [...settings.faqs, { question: '', answer: '' }] })}
          >
            <Plus className="size-4" />
            {t('addFaq')}
          </Button>
        </Section>

        <Section title={t('hours')} hint={t('hoursHint')}>
          <ul className="space-y-2">
            {WEEK.map((day) => {
              const hours = settings.hours?.[day] ?? null;
              const name = t(`days.${day}`);
              return (
                <li key={day} className="flex min-h-9 flex-wrap items-center gap-3 text-sm">
                  <label className="flex w-32 items-center gap-2 text-foreground">
                    <input
                      type="checkbox"
                      checked={!!hours}
                      onChange={(e) => setDay(day, e.target.checked ? DEFAULT_DAY : null)}
                      className="size-4 accent-primary"
                    />
                    {name}
                  </label>
                  {hours ? (
                    <>
                      <Input
                        type="time"
                        required
                        aria-label={t('opens', { day: name })}
                        value={hours.open}
                        onChange={(e) => setDay(day, { ...hours, open: e.target.value })}
                        className="w-32"
                      />
                      <Input
                        type="time"
                        required
                        aria-label={t('closes', { day: name })}
                        value={hours.close}
                        onChange={(e) => setDay(day, { ...hours, close: e.target.value })}
                        className="w-32"
                      />
                    </>
                  ) : (
                    <span className="text-muted-foreground">{t('closed')}</span>
                  )}
                </li>
              );
            })}
          </ul>
          {area('after_hours_text', 1000)}
        </Section>

        <Section title={t('handoff')}>
          {area('handoff_rules', 2000)}
          {area('handoff_text', 1000)}
        </Section>

        {canEdit ? (
          <Button type="submit">
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('save')}
          </Button>
        ) : null}
      </fieldset>
    </form>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="font-semibold text-foreground">{title}</h2>
        {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}
