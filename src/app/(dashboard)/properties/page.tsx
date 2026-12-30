'use client';

import { useCallback, useEffect, useState } from 'react';
import { Building2, Loader2, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { PropertyCard } from '@/components/properties/property-card';
import { PropertyForm } from '@/components/properties/property-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { GatedButton } from '@/components/ui/gated-button';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import type { Property } from '@/lib/properties';
import { createClient } from '@/lib/supabase/client';

export default function PropertiesPage() {
  const t = useTranslations('Properties');
  const tGate = useTranslations('GatedButton');
  const { accountId } = useAuth();
  const canEdit = useCan('send-messages');
  const canDelete = useCan('edit-settings');

  const [properties, setProperties] = useState<Property[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** `undefined` = closed, `null` = new listing. */
  const [editing, setEditing] = useState<Property | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<Property | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const { data, error } = await createClient()
      .from('properties')
      .select('*')
      .eq('account_id', accountId)
      .order('name');
    if (error) console.error('[properties] load failed:', error);
    setFailed(!!error);
    if (data) setProperties(data as Property[]);
  }, [accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    void load();
  }, [load]);

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    // `.select()` so a delete blocked by permissions (zero rows) isn't reported as done.
    const { data, error } = await createClient()
      .from('properties')
      .delete()
      .eq('id', deleting.id)
      .select('id');
    setDeleteBusy(false);
    if (error || !data?.length) {
      console.error('[properties] delete failed:', error);
      toast.error(t('errors.delete'));
      return;
    }
    setDeleting(null);
    toast.success(t('deleted'));
    void load();
  }

  const addButton = (
    <GatedButton
      canAct={canEdit}
      gateReason={tGate('reasons.createProperties')}
      onClick={() => setEditing(null)}
    >
      <Plus className="h-4 w-4" />
      {t('add')}
    </GatedButton>
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {addButton}
      </header>

      {failed ? (
        <div className="space-y-3 rounded-xl border border-border bg-card p-8 text-center">
          <p className="text-sm text-muted-foreground">{t('errors.load')}</p>
          <Button variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : properties === null ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : properties.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border p-10 text-center">
          <Building2 aria-hidden className="size-8 text-muted-foreground" />
          <p className="font-medium text-foreground">{t('emptyTitle')}</p>
          <p className="text-sm text-muted-foreground">{t('emptyDescription')}</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {properties.map((property) => (
            <PropertyCard
              key={property.id}
              property={property}
              canEdit={canEdit}
              canDelete={canDelete}
              onEdit={() => setEditing(property)}
              onDelete={() => setDeleting(property)}
            />
          ))}
        </div>
      )}

      {editing !== undefined ? (
        <PropertyForm
          key={editing?.id ?? 'new'}
          property={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            void load();
          }}
        />
      ) : null}

      <Dialog
        open={!!deleting}
        onOpenChange={(open) => !open && !deleteBusy && setDeleting(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteTitle')}</DialogTitle>
            <DialogDescription>
              {t('deleteDescription', { name: deleting?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              {t('form.cancel')}
            </Button>
            <Button variant="destructive" disabled={deleteBusy} onClick={confirmDelete}>
              {t('confirmDelete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
