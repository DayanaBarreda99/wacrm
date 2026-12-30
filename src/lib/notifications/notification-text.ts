import type { Notification } from '@/types';
import type { Translate } from '@/lib/i18n/translate';

/** Localize system notifications without rewriting stored text or personal names. */
export function notificationText(
  notification: Pick<Notification, 'type' | 'title' | 'body'>,
  names: { actor?: string | null; contact?: string | null },
  t: Translate
): { title: string; body: string | undefined } {
  const contact = names.contact || t('unknownContact');
  switch (notification.type) {
    case 'conversation_assigned':
      return {
        title: t('assignedTitle'),
        body: t('assignedBody', { actor: names.actor || t('unknownActor'), contact }),
      };
    case 'visit_requested':
      return { title: t('visitTitle'), body: t('visitBody', { contact }) };
    case 'human_requested':
      return { title: t('humanTitle'), body: t('humanBody', { contact }) };
    default:
      return { title: notification.title, body: notification.body };
  }
}
