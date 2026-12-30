import type { SupabaseClient } from '@supabase/supabase-js'

import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAssistantContext } from './assistant-context'
import { composeReply } from './compose'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { logAiUsage } from './usage'

export type SideAnswer =
  | { kind: 'answer'; text: string }
  /** It doesn't know, it failed, or it used up its replies: a person's turn. */
  | { kind: 'handoff' }
  /** No AI here: the flow carries on by itself. */
  | { kind: 'off' }

/** Answer a loose question asked in the middle of a flow. Never throws. */
export async function answerSideQuestion(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; focus?: string },
): Promise<SideAnswer> {
  const { accountId, conversationId, focus } = args
  try {
    const config = await loadAiConfig(accountId)
    if (!config?.autoReplyEnabled) return { kind: 'off' }
    if (!checkRateLimit(`ai-autoreply:${accountId}`, RATE_LIMITS.aiAutoReplyAccount).success) {
      return { kind: 'off' }
    }
    const [messages, assistant] = await Promise.all([
      buildConversationContext(db, conversationId),
      loadAssistantContext(db, accountId),
    ])
    const { text, handoff, usage } = await composeReply(db, {
      accountId,
      config,
      messages,
      mode: 'auto_reply',
      assistant,
      focus,
    })
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })
    if (handoff || !text) return { kind: 'handoff' }
    const { data: claimed, error } = await db.rpc('claim_ai_reply_slot', {
      conversation_id: conversationId,
      max_replies: config.autoReplyMaxPerConversation,
    })
    if (error) throw new Error(error.message)
    return claimed === true ? { kind: 'answer', text } : { kind: 'handoff' }
  } catch (err) {
    console.error('[ai side question] failed:', err instanceof Error ? err.message : err)
    return { kind: 'handoff' }
  }
}
