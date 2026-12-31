'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Eye, Loader2, Save } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { LeadStatusSelect } from '@/components/leads/lead-status';
import { formatLimaDate } from '@/components/leads/visit-date';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { maskedDni } from '@/lib/assistant/dni';
import {
  LEAD_INTERESTS,
  leadStatus,
  type LeadProfile,
  type Visit,
} from '@/lib/assistant/lead-types';
import { createClient } from '@/lib/supabase/client';

type Editable = Pick<
  LeadProfile,
  | 'full_name'
  | 'property_id'
  | 'looking_for'
  | 'zone'
  | 'budget'
  | 'interest'
  | 'status'
  | 'lost_reason'
>;

const EMPTY: Editable = {
  full_name: null,
  property_id: null,
  looking_for: null,
  zone: null,
  budget: null,
  interest: 'explorer',
  status: 'new',
  lost_reason: null,
};
const NO_PROPERTY = 'none';

interface CardData {
  lead: LeadProfile | null;
  visits: Visit[];
  assignedTo: string | null;
  members: { user_id: string; full_name: string | null }[];
  properties: { id: string; name: string }[];
}

/** The client's record: who they are, what they want, consent, DNI and visits. */
export function LeadCard({
  contactId,
  phone,
  assignedAgentId,
}: {
  contactId: string;
  phone?: string | null;
  /** The live assignee when the host already knows it (the inbox does). */
  assignedAgentId?: string | null;
}) {
  const t = useTranslations('Leads');
  const tVisits = useTranslations('Visits');
  const { accountId, user } = useAuth();
  const canEdit = useCan('send-messages');
  const isAdmin = useCan('edit-settings');

  const [data, setData] = useState<CardData | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Partial<Editable>>({});
  const [saving, setSaving] = useState(false);
  const [dni, setDni] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const db = createClient();
    const [lead, visits, conversations, members, properties] = await Promise.all([
      db.from('lead_profiles').select('*').eq('contact_id', contactId).maybeSingle(),
      db.from('visits').select('*').eq('contact_id', contactId).order('created_at', { ascending: false }),
      db.from('conversations').select('assigned_agent_id').eq('contact_id', contactId).limit(1),
      db.from('profiles').select('user_id, full_name').eq('account_id', accountId),
      db.from('properties').select('id, name').eq('account_id', accountId).order('name'),
    ]);
    const error = lead.error ?? visits.error ?? properties.error;
    if (error) console.error('[leads] load failed:', error.message);
    setFailed(!!error);
    if (error) return;
    setData({
      lead: lead.data as LeadProfile | null,
      visits: (visits.data ?? []) as Visit[],
      assignedTo: (conversations.data?.[0]?.assigned_agent_id as string | undefined) ?? null,
      members: members.data ?? [],
      properties: properties.data ?? [],
    });
  }, [accountId, contactId]);

  useEffect(() => {
    void load();
    // The bot fills this in while the advisor is elsewhere.
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  if (failed) {
    return (
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>{t('loadError')}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {t('retry')}
        </Button>
      </div>
    );
  }
  if (!data) return <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />;

  const { lead, visits, members, properties } = data;
  const value: Editable = { ...EMPTY, ...lead, ...draft };
  const status = draft.status ?? (lead ? leadStatus(lead) : null);
  const assignee = assignedAgentId === undefined ? data.assignedTo : assignedAgentId;
  const canSeeDni = isAdmin || (canEdit && !!assignee && assignee === user?.id);
  const edit = (patch: Partial<Editable>) => setDraft((d) => ({ ...d, ...patch }));

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/leads/${contactId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        toast.error((await res.json().catch(() => null))?.error ?? t('saveError'));
        return;
      }
      await load();
      setDraft({});
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveError'));
    } finally {
      setSaving(false);
    }
  }

  async function reveal() {
    setRevealing(true);
    try {
      const res = await fetch(`/api/leads/${contactId}/dni`, { method: 'POST' });
      const body = await res.json().catch(() => null);
      if (res.ok) setDni(body.dni);
      else toast.error(body?.error ?? t('dniError'));
    } catch {
      toast.error(t('dniError'));
    } finally {
      setRevealing(false);
    }
  }

  const textField = (key: 'full_name' | 'looking_for' | 'zone' | 'budget' | 'lost_reason') => (
    <div className="space-y-1" key={key}>
      <Label htmlFor={`lead-${key}`} className="text-xs text-muted-foreground">
        {t(`fields.${key}`)}
      </Label>
      <Input
        id={`lead-${key}`}
        value={value[key] ?? ''}
        maxLength={300}
        disabled={!canEdit}
        onChange={(e) => edit({ [key]: e.target.value })}
        className="h-8 bg-muted text-sm"
      />
    </div>
  );
  const choice = (
    key: 'interest' | 'property_id',
    options: { value: string; label: string }[],
  ) => (
    <div className="space-y-1" key={key}>
      <Label className="text-xs text-muted-foreground">{t(`fields.${key}`)}</Label>
      <Select
        items={options}
        value={value[key] ?? NO_PROPERTY}
        disabled={!canEdit}
        onValueChange={(v) => v && edit({ [key]: v === NO_PROPERTY ? null : v })}
      >
        <SelectTrigger aria-label={t(`fields.${key}`)} className="h-8 w-full bg-muted text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <section aria-label={t('title')} className="space-y-3">
      <h4 className="flex items-center gap-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
        <ClipboardList className="size-3" />
        {t('title')}
      </h4>

      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('fields.status')}</Label>
        <LeadStatusSelect
          status={status}
          disabled={!canEdit}
          onChange={(next) => edit({ status: next })}
        />
      </div>
      {status === 'not_interested' ? textField('lost_reason') : null}
      {textField('full_name')}
      <dl className="space-y-1.5 text-sm">
        {phone ? <Fact label={t('fields.phone')}>{phone}</Fact> : null}
        <Fact label={t('fields.advisor')}>
          {assignee
            ? members.find((m) => m.user_id === assignee)?.full_name || t('unknownAdvisor')
            : t('noAdvisor')}
        </Fact>
        <Fact label={t('fields.consent')}>
          {lead?.consent_at ? (
            <span title={lead.consent_text ?? undefined}>
              {t('consentGiven', { date: formatLimaDate(lead.consent_at) })}
            </span>
          ) : (
            t('noConsent')
          )}
        </Fact>
        <Fact label={t('fields.dni')}>
          {lead?.dni_last4 ? (
            <span className="inline-flex items-center gap-2">
              <span className="font-mono">{dni ?? maskedDni(lead.dni_last4)}</span>
              {canSeeDni ? (
                <button
                  type="button"
                  disabled={revealing}
                  onClick={() => (dni ? setDni(null) : void reveal())}
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <Eye className="size-3" />
                  {dni ? t('hideDni') : t('showDni')}
                </button>
              ) : null}
            </span>
          ) : (
            t('noDni')
          )}
        </Fact>
        <Fact label={t('fields.visit')}>
          {visits.length > 0 ? (
            <ul className="space-y-1">
              {visits.slice(0, 3).map((visit) => (
                <li key={visit.id}>
                  {visit.scheduled_at ? formatLimaDate(visit.scheduled_at) : visit.requested_text}{' '}
                  <span className="text-xs text-muted-foreground">
                    ({tVisits(`statuses.${visit.status}`)})
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            t('noVisit')
          )}
        </Fact>
      </dl>

      {choice('property_id', [
        { value: NO_PROPERTY, label: t('noProperty') },
        ...properties.map((p) => ({ value: p.id, label: p.name })),
      ])}
      {(['looking_for', 'zone', 'budget'] as const).map(textField)}
      {choice('interest', LEAD_INTERESTS.map((v) => ({ value: v, label: t(`interests.${v}`) })))}

      {canEdit && Object.keys(draft).length > 0 ? (
        <Button size="sm" className="w-full" disabled={saving} onClick={() => void save()}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
          {t('save')}
        </Button>
      ) : null}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  );
}
