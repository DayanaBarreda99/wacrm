'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DNI_RETENTION_DAYS } from '@/lib/assistant/lead-types';

const URL = '/api/leads/expired-dni';

/** For administrators: erase ID numbers kept too long without a visit. */
export function ExpiredDni() {
  const t = useTranslations('Agents.expiredDni');
  const [count, setCount] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(URL).catch(() => null);
    if (res?.ok) setCount((await res.json()).count);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    void load();
  }, [load]);

  async function erase() {
    setBusy(true);
    const res = await fetch(URL, { method: 'DELETE' }).catch(() => null);
    setBusy(false);
    setAsking(false);
    if (res?.ok) toast.success(t('done', { count: (await res.json()).deleted }));
    else toast.error(t('error'));
    await load();
  }

  if (count === null) return null;
  return (
    <section className="max-w-3xl space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="font-semibold text-foreground">{t('title')}</h2>
      <p className="text-sm text-muted-foreground">
        {t('description', { days: DNI_RETENTION_DAYS })}
      </p>
      <p className="text-sm text-foreground">{t('count', { count })}</p>
      <Button variant="outline" size="sm" disabled={count === 0 || busy} onClick={() => setAsking(true)}>
        {t('erase')}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmTitle', { count })}</AlertDialogTitle>
            <AlertDialogDescription>{t('confirmBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => void erase()}>
              {t('erase')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
