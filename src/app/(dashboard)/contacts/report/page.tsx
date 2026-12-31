'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, Phone, Printer } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { LeadStatusBadge } from '@/components/leads/lead-status';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { REPORT_DAYS, type LeadReport, type ReportDays } from '@/lib/assistant/lead-report';
import { LEAD_STATUSES } from '@/lib/assistant/lead-types';

type Summary =
  | { state: 'loading' | 'off' | 'failed' }
  | { state: 'ready'; questions: string[]; reasons: string[] };

interface Loaded {
  days: ReportDays;
  report: LeadReport | null;
  summary: Summary;
}

export default function LeadReportPage() {
  const t = useTranslations('LeadReport');
  const tLeads = useTranslations('Leads');
  const locale = useLocale();
  const { accountId } = useAuth();
  const [days, setDays] = useState<ReportDays>(7);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let current = true;
    void (async () => {
      const res = await fetch(`/api/leads/report?days=${days}`).catch(() => null);
      if (!current) return;
      if (!res?.ok) return setFailed(true);
      const report = (await res.json()) as LeadReport;
      if (!current) return;
      setFailed(false);
      setLoaded({ days, report, summary: { state: 'loading' } });

      // The figures don't wait for the AI.
      const ai = await fetch('/api/leads/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      }).catch(() => null);
      const body = ai?.ok ? await ai.json().catch(() => null) : null;
      if (!current) return;
      const summary: Summary = !body
        ? { state: 'failed' }
        : body.configured
          ? { state: 'ready', questions: body.questions, reasons: body.reasons }
          : { state: 'off' };
      setLoaded({ days, report, summary });
    })();
    return () => {
      current = false;
    };
  }, [accountId, days, attempt]);

  const report = loaded?.days === days ? loaded.report : null;
  const summary: Summary = loaded?.summary ?? { state: 'loading' };
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const note =
    summary.state === 'loading' ? t('aiLoading') : summary.state === 'off' ? t('aiOff') : t('aiFailed');

  return (
    <div className="report mx-auto max-w-5xl space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/contacts"
            className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground print:hidden"
          >
            <ArrowLeft className="size-4" />
            {t('back')}
          </Link>
          <h1 className="text-2xl font-bold text-foreground">{t(days === 7 ? 'weekly' : 'monthly')}</h1>
          {report ? (
            <p className="text-sm text-muted-foreground">
              {t('range', { from: date(report.from), to: date(report.to) })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {REPORT_DAYS.map((value) => (
            <Button
              key={value}
              variant={value === days ? 'default' : 'outline'}
              aria-pressed={value === days}
              onClick={() => {
                setFailed(false);
                setDays(value);
              }}
            >
              {t(value === 7 ? 'week' : 'month')}
            </Button>
          ))}
          <Button variant="outline" disabled={!report} onClick={() => window.print()}>
            <Printer className="size-4" />
            {t('print')}
          </Button>
        </div>
      </div>

      {failed ? (
        <div className="space-y-3 rounded-xl border border-border bg-card p-6 text-sm">
          <p>{t('loadError')}</p>
          <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            {t('retry')}
          </Button>
        </div>
      ) : !report ? (
        <Loader2 className="mx-auto size-6 animate-spin text-primary" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6 print:grid-cols-3">
            <Figure value={report.total} label={t('total')} />
            {LEAD_STATUSES.map((status) => (
              <Figure
                key={status}
                value={report.byStatus[status]}
                label={tLeads(`statuses.${status}`)}
              />
            ))}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Block title={t('byProperty')}>
              <List
                empty={t('nobody')}
                items={report.byProperty.map((row) => (
                  <span key={row.property ?? ''} className="flex justify-between gap-4">
                    <span>{row.property ?? tLeads('noProperty')}</span>
                    <b>{row.count}</b>
                  </span>
                ))}
              />
            </Block>
            <Block title={t('questions')}>
              {summary.state === 'ready' ? (
                <List empty={t('noQuestions')} items={summary.questions} />
              ) : (
                <Note text={note} busy={summary.state === 'loading'} />
              )}
            </Block>
          </div>

          <Block title={t('reasons')}>
            {summary.state === 'ready' && summary.reasons.length > 0 ? (
              <List empty="" items={summary.reasons} />
            ) : (
              // Without the AI, their own words.
              <List
                empty={t('noReasons')}
                items={report.lostReasons.map((row) => (
                  <span key={row.contactId}>
                    «{row.reason}»{row.name ? <span className="text-muted-foreground"> · {row.name}</span> : null}
                  </span>
                ))}
              />
            )}
          </Block>

          <Block title={t('toCall')}>
            <List
              empty={t('nobodyToCall')}
              items={report.toCall.map((person) => (
                <span
                  key={person.contactId}
                  className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                >
                  <span>
                    <b>{person.name || t('unnamed')}</b>
                    <span className="text-muted-foreground">
                      {' '}
                      · {person.property ?? tLeads('noProperty')} · {t('lastWrote', { date: date(person.lastWroteAt) })}
                    </span>
                  </span>
                  <span className="flex items-center gap-3">
                    <LeadStatusBadge status={person.status} />
                    {person.phone ? (
                      <a
                        href={`tel:${person.phone}`}
                        className="inline-flex items-center gap-1 whitespace-nowrap text-primary hover:underline"
                      >
                        <Phone className="size-3.5" />
                        {person.phone}
                      </a>
                    ) : null}
                  </span>
                </span>
              ))}
            />
          </Block>
        </>
      )}
    </div>
  );
}

function Figure({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-3xl font-bold text-primary">{value}</p>
      <p className="text-sm text-muted-foreground">{label}</p>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-3 font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function List({ items, empty }: { items: React.ReactNode[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y divide-border text-sm">
      {items.map((item, i) => (
        <li key={i} className="break-inside-avoid py-2 first:pt-0 last:pb-0">
          {item}
        </li>
      ))}
    </ul>
  );
}

function Note({ text, busy }: { text: string; busy: boolean }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
      {text}
    </p>
  );
}
