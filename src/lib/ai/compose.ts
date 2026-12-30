import type { SupabaseClient } from '@supabase/supabase-js'

import { assistantPrompt, hasUnsupportedAmount, type AssistantContext } from './assistant-context'
import { buildSystemPrompt } from './defaults'
import { generateReply } from './generate'
import { retrieveKnowledge } from './knowledge'
import { latestUserMessage } from './query'
import type { AiConfig, ChatMessage, GenerateResult } from './types'

/** One reply, the same way for the live bot, the test chats and the drafts. */
export async function composeReply(
  db: SupabaseClient,
  args: {
    accountId: string
    config: AiConfig
    messages: ChatMessage[]
    mode: 'draft' | 'auto_reply'
    assistant: AssistantContext | null
    /** Where the customer is in the conversation, when a flow knows it. */
    focus?: string
  },
): Promise<GenerateResult> {
  const { accountId, config, messages, mode, assistant, focus } = args
  const knowledge = await retrieveKnowledge(db, accountId, config, latestUserMessage(messages))
  const userPrompt = assistant
    ? [assistantPrompt(assistant, focus), config.systemPrompt?.trim()].filter(Boolean).join('\n\n')
    : config.systemPrompt
  const result = await generateReply({
    config,
    systemPrompt: buildSystemPrompt({ userPrompt, mode, knowledge }),
    messages,
  })
  // The prompt forbids inventing prices; this makes sure of it.
  if (
    assistant &&
    mode === 'auto_reply' &&
    hasUnsupportedAmount(result.text, [userPrompt, ...knowledge].join('\n'))
  ) {
    return { ...result, text: '', handoff: true }
  }
  return result
}
