'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, Loader2, MessageSquare } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { formatLimaDate, fromLimaInput, toLimaInput } from '@/components/leads/visit-date';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { VISIT_STATUSES, type Visit, type VisitStatus } from '@/lib/assistant/lead-types';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<VisitStatus, string> = {
  pending: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  confirmed: 'border-emerald-600/40 bg-emerald-500/10 text-emerald-300',
  done: 'border-border bg-muted text-foreground',
  cancelled: 'border-border bg-muted text-muted-foreground',
};

type VisitRow = Visit & { client: string; property: string | null };

export default function VisitsPage() {
  const t = useTranslations('Visits');
  const { accountId } = useAuth();
  const canEdit = useCan('send-messages');
  const [visits, setVisits] = useState<VisitRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<VisitStatus | 'all'>('pending');

  const load = useCallback(async () => {
    if (!accountId) return;
    const db = createClient();
    const { data, error } = await db
      .from('visits')
      .select('*')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) {
      console.error('[visits] load failed:', error.message);
      setFailed(true);
      return;
    }
    const rows = (data ?? []) as Visit[];
    const contactIds = [...new Set(rows.map((v) => v.contact_id))];
    const [contacts, leads, properties] = await Promise.all([
      db.from('contacts').select('id, name, phone').in('id', contactIds),
      db.from('lead_profiles').select('contact_id, full_name').in('contact_id', contactIds),
      db.from('properties').select('id, name').eq('account_id', accountId),
    ]);
    const nameOf = (id: string) => {
      const contact = contacts.data?.find((c) => c.id === id);
      const lead = leads.data?.find((l) => l.contact_id === id);
      return [lead?.full_name || contact?.name, contact?.phone].filter(Boolean).join(' · ');
    };
    setFailed(false);
    setVisits(
      rows.map((v) => ({
        ...v,
        client: nameOf(v.contact_id),
        property: properties.data?.find((p) => p.id === v.property_id)?.name ?? null,
      })),
    );
  }, [accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    void load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  const shown = visits?.filter((v) => filter === 'all' || v.status === filter) ?? [];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-foreground">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </header>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('filter')}>
        {([...VISIT_STATUSES, 'all'] as const).map((status) => (
          <Button
            key={status}
            size="sm"
            variant={filter === status ? 'default' : 'outline'}
            aria-pressed={filter === status}
            onClick={() => setFilter(status)}
          >
            {t(status === 'all' ? 'all' : `statuses.${status}`)}
          </Button>
        ))}
      </div>

      {failed ? (
        <div className="space-y-3 rounded-xl border border-border bg-card p-8 text-center">
          <p className="text-sm text-muted-foreground">{t('loadError')}</p>
          <Button variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : visits === null ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border p-10 text-center">
          <CalendarDays aria-hidden className="size-8 text-muted-foreground" />
          <p className="font-medium text-foreground">{t('emptyTitle')}</p>
          <p className="text-sm text-muted-foreground">{t('emptyDescription')}</p>
        </div>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {shown.map((visit) => (
            <VisitItem key={visit.id} visit={visit} canEdit={canEdit} onChanged={load} />
          ))}
        </ul>
      )}
    </div>
  );
}

function VisitItem({
  visit,
  canEdit,
  onChanged,
}: {
  visit: VisitRow;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('Visits');
  const [when, setWhen] = useState(() => toLimaInput(visit.scheduled_at));
  const [busy, setBusy] = useState(false);

  async function update(status: VisitStatus) {
    if (status === 'confirmed' && !when) {
      toast.error(t('needsDate'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/visits/${visit.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, ...(when ? { scheduled_at: fromLimaInput(when) } : {}) }),
      });
      if (!res.ok) {
        toast.error((await res.json().catch(() => null))?.error ?? t('saveError'));
        return;
      }
      toast.success(t(status === 'confirmed' ? 'confirmedToast' : 'saved'));
      await onChanged();
    } catch {
      toast.error(t('saveError'));
    } finally {
      setBusy(false);
    }
  }

  const open = visit.status === 'pending' || visit.status === 'confirmed';
  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold break-words text-foreground">{visit.client || t('unknownClient')}</p>
          <p className="text-sm text-muted-foreground">{visit.property ?? t('noProperty')}</p>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium',
            STATUS_CLASS[visit.status],
          )}
        >
          {t(`statuses.${visit.status}`)}
        </span>
      </div>
      <p className="text-sm text-foreground">
        <span className="text-muted-foreground">{t('requested')} </span>
        {visit.requested_text}
      </p>
      {visit.scheduled_at ? (
        <p className="text-sm text-foreground">
          <span className="text-muted-foreground">{t('scheduled')} </span>
          {formatLimaDate(visit.scheduled_at)}
        </p>
      ) : null}

      {canEdit && open ? (
        <div className="space-y-1">
          <label htmlFor={`when-${visit.id}`} className="text-xs text-muted-foreground">
            {t('dateLabel')}
          </label>
          <Input
            id={`when-${visit.id}`}
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            className="bg-muted"
          />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canEdit && open ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => void update('confirmed')}>
              {t(visit.status === 'confirmed' ? 'reschedule' : 'confirm')}
            </Button>
            {visit.status === 'confirmed' ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void update('done')}>
                {t('markDone')}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update('cancelled')}>
              {t('cancel')}
            </Button>
          </>
        ) : null}
        {visit.conversation_id ? (
          <Link
            href={`/inbox?c=${visit.conversation_id}`}
            className="ml-auto inline-flex items-center gap-1.5 self-center text-sm text-primary hover:underline"
          >
            <MessageSquare className="size-4" />
            {t('openChat')}
          </Link>
        ) : null}
      </div>
    </li>
  );
}
