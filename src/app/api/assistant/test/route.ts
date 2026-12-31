import { NextResponse } from 'next/server'

import { loadAssistantContext } from '@/lib/ai/assistant-context'
import { composeReply } from '@/lib/ai/compose'
import { loadAiConfig } from '@/lib/ai/config'
import type { SideAnswer } from '@/lib/ai/side-question'
import type { ChatMessage } from '@/lib/ai/types'
import { maskDni } from '@/lib/assistant/dni'
import { loadAssistantFlow } from '@/lib/assistant/flow'
import { loadProperties } from '@/lib/assistant/offers'
import { loadAssistantSettings } from '@/lib/assistant/settings'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { asksForDni } from '@/lib/flows/interpret'
import { simulateTurn, type SimulationState } from '@/lib/flows/simulate'
import type { ParsedInbound } from '@/lib/flows/types'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { redactInbound } from '@/lib/whatsapp/redact-inbound'

const t = getT('Api')
const MAX_TURNS = 20
const MAX_TEXT = 4096
const STATUSES = ['active', 'completed', 'handed_off']

function parseState(raw: unknown): SimulationState | null {
  const s = raw as SimulationState | null
  if (!s || typeof s !== 'object' || !STATUSES.includes(s.status)) return null
  return {
    node_key: typeof s.node_key === 'string' ? s.node_key : null,
    vars: s.vars && typeof s.vars === 'object' ? s.vars : {},
    reprompts: Number(s.reprompts) || 0,
    status: s.status,
  }
}

function parseTranscript(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (m): m is ChatMessage =>
        (m?.role === 'user' || m?.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim() !== '',
    )
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: maskDni(m.content.slice(0, MAX_TEXT)) }))
}

/**
 * POST /api/assistant/test (agent+): one turn of the test chat. Stateless:
 * the browser holds the conversation. Saves nothing, sends nothing to
 * WhatsApp; only loose questions reach the AI provider, as they would live.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`assistant-test:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const text = typeof body?.text === 'string' ? body.text.trim().slice(0, MAX_TEXT) : ''
    const replyId = typeof body?.reply_id === 'string' ? body.reply_id : null
    if (!text) return NextResponse.json({ error: t('ai.sendMessageToTest') }, { status: 400 })

    const loaded = await loadAssistantFlow(supabase, accountId)
    if (!loaded) {
      return NextResponse.json({ error: t('assistant.noFlow'), code: 'no_flow' }, { status: 404 })
    }
    const [{ settings }, properties] = await Promise.all([
      loadAssistantSettings(supabase, accountId),
      loadProperties(supabase, accountId),
    ])
    const state = parseState(body.state)
    const current =
      state?.status === 'active' ? loaded.nodes.find((n) => n.node_key === state.node_key) : undefined

    const inbound = { type: 'text', text: { body: text } }
    const { dni } = replyId
      ? { dni: null }
      : await redactInbound(inbound, async () => !!current && asksForDni(current, loaded.nodes))
    const echo = inbound.text.body
    const message: ParsedInbound = replyId
      ? { kind: 'interactive_reply', reply_id: replyId, reply_title: text, meta_message_id: 'test' }
      : { kind: 'text', text: echo, ...(dni ? { dni } : {}), meta_message_id: 'test' }

    const answer = async (focus: string): Promise<SideAnswer> => {
      if (!checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft).success) return { kind: 'off' }
      try {
        // Works before the AI is switched on, so it can be tried first.
        const config = await loadAiConfig(accountId, { requireActive: false })
        if (!config) return { kind: 'off' }
        const reply = await composeReply(supabase, {
          accountId,
          config,
          messages: [...parseTranscript(body.transcript), { role: 'user', content: echo }],
          mode: 'auto_reply',
          assistant: await loadAssistantContext(supabase, accountId),
          focus,
        })
        return reply.handoff || !reply.text ? { kind: 'handoff' } : { kind: 'answer', text: reply.text }
      } catch (err) {
        console.error('[assistant/test] AI failed:', err instanceof Error ? err.message : err)
        return { kind: 'handoff' }
      }
    }

    const result = await simulateTurn({
      flow: { entry_node_id: loaded.flow.entry_node_id!, fallback_policy: loaded.flow.fallback_policy },
      nodes: loaded.nodes,
      properties,
      settings,
      state,
      message,
      answer,
    })
    return NextResponse.json({ ...result, echo })
  } catch (err) {
    return toErrorResponse(err)
  }
}
