import { NextResponse } from 'next/server'

import { loadAiConfig } from '@/lib/ai/config'
import { anonymize, loadQuestions, summarizeLeads } from '@/lib/ai/lead-summary'
import { logAiUsage } from '@/lib/ai/usage'
import {
  buildReport,
  loadReportPeople,
  parseReportDays,
  reportStart,
} from '@/lib/assistant/lead-report'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const t = getT('Api')

export const maxDuration = 60

/** GET /api/leads/report?days=7|30 (agent+): the figures, straight from the database. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const days = parseReportDays(new URL(request.url).searchParams.get('days'))
    if (!days) return NextResponse.json({ error: t('leads.reportInvalid') }, { status: 400 })
    const now = new Date()
    const from = reportStart(days, now)
    const people = await loadReportPeople(supabase, accountId, from, now)
    return NextResponse.json(buildReport(people, from, now))
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/leads/report `{ days }` (agent+): the common questions and the
 * reasons for no interest, put together by the AI. It gets anonymous text only.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = (await request.json().catch(() => null)) as { days?: unknown } | null
    const days = parseReportDays(body?.days)
    if (!days) return NextResponse.json({ error: t('leads.reportInvalid') }, { status: 400 })
    const config = await loadAiConfig(accountId)
    if (!config) return NextResponse.json({ configured: false })
    const limit = checkRateLimit(`lead-report:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const from = reportStart(days, new Date())
    const people = await loadReportPeople(supabase, accountId, from)
    const questions = await loadQuestions(supabase, accountId, from, people)
    const reasons = people.flatMap((p) =>
      p.status === 'not_interested' && p.lostReason ? [anonymize(p.lostReason, [p.name])] : []
    )
    const { summary, model, usage } = await summarizeLeads(config, questions, reasons)
    // Counted with the drafts: both are asked for by a person in the panel.
    await logAiUsage(supabaseAdmin(), {
      accountId,
      conversationId: null,
      mode: 'draft',
      provider: config.provider,
      model,
      usage,
    })
    if (!summary) return NextResponse.json({ error: t('leads.reportSummary') }, { status: 502 })
    return NextResponse.json({ configured: true, ...summary })
  } catch (err) {
    console.error('[lead report] summary failed:', err instanceof Error ? err.message : err)
    return toErrorResponse(err)
  }
}
