'use client';

import { useState } from 'react';
import { FileText, ImageIcon, Loader2, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { CURRENCIES } from '@/lib/currency';
import {
  PROPERTY_FILE_TYPES,
  PROPERTY_KINDS,
  PROPERTY_STATUSES,
  parseOptionalNumber,
  propertyFileError,
  type Property,
  type PropertyFileSlot,
  type PropertyKind,
  type PropertyStatus,
} from '@/lib/properties';
import { deleteAccountMedia, uploadAccountMedia } from '@/lib/storage/upload-media';
import { createClient } from '@/lib/supabase/client';

interface PropertyFormProps {
  /** `null` creates a new listing. Mount with a `key` so state resets per listing. */
  property: Property | null;
  onClose: () => void;
  onSaved: () => void;
}

const text = (value: number | string | null | undefined) => (value == null ? '' : String(value));

export function PropertyForm({ property, onClose, onSaved }: PropertyFormProps) {
  const t = useTranslations('Properties');
  const { accountId } = useAuth();

  const [name, setName] = useState(text(property?.name));
  const [kind, setKind] = useState<PropertyKind>(property?.kind ?? 'house');
  const [status, setStatus] = useState<PropertyStatus>(property?.status ?? 'available');
  const [zone, setZone] = useState(text(property?.zone));
  const [price, setPrice] = useState(text(property?.price));
  const [currency, setCurrency] = useState(property?.currency ?? 'PEN');
  const [area, setArea] = useState(text(property?.area_m2));
  const [bedrooms, setBedrooms] = useState(text(property?.bedrooms));
  const [bathrooms, setBathrooms] = useState(text(property?.bathrooms));
  const [features, setFeatures] = useState(text(property?.features));
  const [photo, setPhoto] = useState<File | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const [video, setVideo] = useState<File | null>(null);
  const [removeVideo, setRemoveVideo] = useState(false);
  const [saving, setSaving] = useState(false);

  function pickFile(slot: PropertyFileSlot, input: HTMLInputElement) {
    const file = input.files?.[0] ?? null;
    const problem = file && propertyFileError(slot, file);
    if (problem) {
      toast.error(t(`errors.${problem}`));
      input.value = '';
    }
    ({ photo: setPhoto, pdf: setPdf, video: setVideo })[slot](problem ? null : file);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId) return;
    if (!name.trim()) {
      toast.error(t('errors.nameRequired'));
      return;
    }
    const numbers = {
      price: parseOptionalNumber(price, { min: 0.01 }),
      area_m2: parseOptionalNumber(area, { min: 0.01 }),
      bedrooms: parseOptionalNumber(bedrooms, { integer: true }),
      bathrooms: parseOptionalNumber(bathrooms, { integer: true }),
    };
    if (Object.values(numbers).includes(undefined)) {
      toast.error(t('errors.invalidNumber'));
      return;
    }

    setSaving(true);
    // Files go up on save, not on selection, so a cancelled form leaves
    // nothing behind. If the row can't be saved they are removed again.
    const uploaded: string[] = [];
    try {
      const upload = async (file: File) => {
        const result = await uploadAccountMedia('flow-media', file);
        uploaded.push(result.path);
        return result.mediaUrl;
      };
      const values = {
        ...numbers,
        name: name.trim(),
        kind,
        status,
        zone: zone.trim() || null,
        currency,
        features: features.trim() || null,
        ...(photo ? { photo_url: await upload(photo) } : {}),
        ...(pdf ? { pdf_url: await upload(pdf) } : {}),
        ...(video ? { video_url: await upload(video) } : removeVideo ? { video_url: null } : {}),
      };
      const table = createClient().from('properties');
      const { error } = await (property
        ? table.update(values).eq('id', property.id).select('id').single()
        : table.insert({ ...values, account_id: accountId }).select('id').single());
      if (error) throw error;
      toast.success(t('saved'));
      onSaved();
    } catch (error) {
      console.error('[properties] save failed:', error);
      for (const path of uploaded) void deleteAccountMedia('flow-media', path).catch(() => {});
      toast.error(t('errors.save'));
      setSaving(false);
    }
  }

  const numberField = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    integer = false,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        min={0}
        step={integer ? 1 : 'any'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );

  const fileField = (slot: PropertyFileSlot, current: string | null | undefined) => {
    const Icon = { photo: ImageIcon, pdf: FileText, video: Video }[slot];
    return (
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`property-${slot}`}>{t(`form.${slot}`)}</Label>
        <Input
          id={`property-${slot}`}
          type="file"
          accept={PROPERTY_FILE_TYPES[slot].join(',')}
          onChange={(event) => pickFile(slot, event.target)}
        />
        <p className="text-xs text-muted-foreground">{t(`form.${slot}Hint`)}</p>
        {current ? (
          <a
            href={current}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-primary underline underline-offset-4"
          >
            <Icon className="size-3.5" />
            {t('form.viewCurrent')}
          </a>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{property ? t('form.editTitle') : t('form.addTitle')}</DialogTitle>
          <DialogDescription>{t('form.description')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="property-name">{t('form.name')}</Label>
            <Input
              id="property-name"
              value={name}
              maxLength={120}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="property-kind">{t('form.kind')}</Label>
              <Select value={kind} onValueChange={(value) => value && setKind(value)}>
                <SelectTrigger id="property-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROPERTY_KINDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`kinds.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="property-status">{t('form.status')}</Label>
              <Select value={status} onValueChange={(value) => value && setStatus(value)}>
                <SelectTrigger id="property-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROPERTY_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`statuses.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="property-zone">{t('form.zone')}</Label>
              <Input
                id="property-zone"
                value={zone}
                onChange={(event) => setZone(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {numberField('property-price', t('form.price'), price, setPrice)}
            <div className="space-y-2">
              <Label htmlFor="property-currency">{t('form.currency')}</Label>
              <Select value={currency} onValueChange={(value) => value && setCurrency(value)}>
                <SelectTrigger id="property-currency" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCIES.map(({ code, label }) => (
                    <SelectItem key={code} value={code}>
                      {`${code} — ${label}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {numberField('property-area', t('form.area'), area, setArea)}
            {numberField('property-bedrooms', t('form.bedrooms'), bedrooms, setBedrooms, true)}
            {numberField('property-bathrooms', t('form.bathrooms'), bathrooms, setBathrooms, true)}
          </div>

          <div className="space-y-2">
            <Label htmlFor="property-features">{t('form.features')}</Label>
            <Textarea
              id="property-features"
              value={features}
              maxLength={2000}
              rows={5}
              onChange={(event) => setFeatures(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t('form.featuresHint')}</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {fileField('photo', property?.photo_url)}
            {fileField('pdf', property?.pdf_url)}
            <div className="space-y-2">
              {fileField('video', property?.video_url)}
              {property?.video_url && !video ? (
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={removeVideo}
                    onChange={(event) => setRemoveVideo(event.target.checked)}
                  />
                  {t('form.removeVideo')}
                </label>
              ) : null}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t('form.cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {saving ? t('form.saving') : t('form.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
