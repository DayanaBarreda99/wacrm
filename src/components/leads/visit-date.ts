import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';

/** Visits happen in Peru, whatever the time zone of the advisor's computer. */
const LIMA = 'America/Lima';

export function formatLimaDate(iso: string): string {
  return new Intl.DateTimeFormat(APP_FORMAT_LOCALE, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: LIMA,
  }).format(new Date(iso));
}

/** ISO → value of a `datetime-local` input, in Lima time (UTC-5 all year). */
export function toLimaInput(iso: string | null): string {
  if (!iso) return '';
  return new Date(Date.parse(iso) - 5 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

export function fromLimaInput(value: string): string {
  return new Date(`${value}:00-05:00`).toISOString();
}
