import { FileText, Home, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { formatCurrency } from '@/lib/currency';
import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';
import { missingPropertyFields, type Property, type PropertyStatus } from '@/lib/properties';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<PropertyStatus, string> = {
  available: 'border-emerald-600/40 bg-emerald-500/10 text-emerald-300',
  reserved: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  unavailable: 'border-border bg-muted text-muted-foreground',
};

interface PropertyCardProps {
  property: Property;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

export function PropertyCard({ property, canEdit, canDelete, onEdit, onDelete }: PropertyCardProps) {
  const t = useTranslations('Properties');
  const missing = missingPropertyFields(property);
  const facts = [
    property.area_m2 != null && t('card.area', { value: new Intl.NumberFormat(APP_FORMAT_LOCALE).format(property.area_m2) }),
    property.bedrooms != null && t('card.bedrooms', { count: property.bedrooms }),
    property.bathrooms != null && t('card.bathrooms', { count: property.bathrooms }),
  ].filter(Boolean);

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="relative flex aspect-[16/10] items-center justify-center bg-muted">
        {property.photo_url ? (
          // Private file behind /api/media, which redirects to a signed URL.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={property.photo_url}
            alt={property.name}
            loading="lazy"
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <Home aria-hidden className="size-10 text-muted-foreground/50" />
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-semibold break-words text-foreground">{property.name}</h2>
            <p className="text-sm text-muted-foreground">
              {[t(`kinds.${property.kind}`), property.zone].filter(Boolean).join(' · ')}
            </p>
          </div>
          <span
            className={cn(
              'shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium',
              STATUS_CLASS[property.status],
            )}
          >
            {t(`statuses.${property.status}`)}
          </span>
        </div>

        <p className={cn('text-lg font-semibold', property.price ? 'text-2xl font-bold text-primary' : 'text-foreground')}>
          {property.price ? formatCurrency(property.price, property.currency) : t('card.noPrice')}
        </p>
        {facts.length ? <p className="text-sm text-muted-foreground">{facts.join(' · ')}</p> : null}

        {missing.length ? (
          <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-300">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            {t('card.incomplete', {
              fields: missing.map((field) => t(`missing.${field}`)).join(', '),
            })}
          </p>
        ) : null}

        <div className="mt-auto flex items-center gap-2 pt-1">
          {property.pdf_url ? (
            <a
              href={property.pdf_url}
              target="_blank"
              rel="noopener noreferrer"
              className="mr-auto inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
            >
              <FileText className="size-4" />
              {t('card.viewPdf')}
            </a>
          ) : null}
          {canEdit ? (
            <Button variant="outline" size="sm" className="ml-auto" onClick={onEdit}>
              <Pencil />
              {t('card.edit')}
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('card.delete', { name: property.name })}
              onClick={onDelete}
            >
              <Trash2 />
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
