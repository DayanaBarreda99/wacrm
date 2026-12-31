'use client';

import { useTranslations } from 'next-intl';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LEAD_STATUSES, type LeadStatus } from '@/lib/assistant/lead-types';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<LeadStatus, string> = {
  new: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  interested: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  visit_scheduled: 'border-emerald-600/40 bg-emerald-500/10 text-emerald-300',
  not_interested: 'border-red-500/40 bg-red-500/10 text-red-400',
  no_reply: 'border-border bg-muted text-muted-foreground',
};

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  const t = useTranslations('Leads');
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STATUS_CLASS[status]
      )}
    >
      {t(`statuses.${status}`)}
    </span>
  );
}

export function LeadStatusSelect({
  status,
  disabled,
  onChange,
}: {
  status: LeadStatus | null;
  disabled?: boolean;
  onChange: (status: LeadStatus) => void;
}) {
  const t = useTranslations('Leads');
  return (
    <Select
      items={LEAD_STATUSES.map((value) => ({ value, label: t(`statuses.${value}`) }))}
      value={status}
      disabled={disabled}
      onValueChange={(value) => value && value !== status && onChange(value as LeadStatus)}
    >
      <SelectTrigger
        aria-label={t('fields.status')}
        className={cn(
          'h-8 w-full min-w-36 text-xs font-medium',
          status ? STATUS_CLASS[status] : 'bg-card text-muted-foreground'
        )}
      >
        <SelectValue placeholder={t('noStatus')} />
      </SelectTrigger>
      <SelectContent>
        {LEAD_STATUSES.map((value) => (
          <SelectItem key={value} value={value}>
            {t(`statuses.${value}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
