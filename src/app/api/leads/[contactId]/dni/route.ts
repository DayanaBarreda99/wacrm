import { NextResponse } from 'next/server'

import { isDniExpired, type Visit } from '@/lib/assistant/lead-types'
import { loadLead } from '@/lib/assistant/leads'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'

const t = getT('Api')

/**
 * POST /api/leads/[contactId]/dni: the full ID number.
 *
 * Only administrators and the advisor assigned to the client. Every look is
 * recorded first: no record, no number. POST, so it is never prefetched or
 * cached.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  try {
    const { supabase, accountId, userId, role } = await requireRole('agent')
    const limit = checkRateLimit(`dni:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)
    const { contactId } = await params

    if (!hasMinRole(role, 'admin')) {
      const { data: assigned } = await supabase
        .from('conversations')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .eq('assigned_agent_id', userId)
        .limit(1)
      if (!assigned?.length) {
        return NextResponse.json({ error: t('leads.dniForbidden') }, { status: 403 })
      }
    }

    const admin = supabaseAdmin()
    const [{ data: stored, error }, lead, { data: visits, error: visitsError }] = await Promise.all([
      admin
        .from('contact_dni')
        .select('dni_encrypted')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .maybeSingle(),
      loadLead(admin, { accountId, contactId }),
      admin.from('visits').select('status').eq('account_id', accountId).eq('contact_id', contactId),
    ])
    if (error || visitsError) throw new Error((error ?? visitsError)!.message)
    if (!stored || !lead) {
      return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    }
    if (isDniExpired(lead, (visits ?? []) as Pick<Visit, 'status'>[])) {
      return NextResponse.json({ error: t('leads.dniExpired') }, { status: 410 })
    }

    const { error: logError } = await admin
      .from('dni_access_log')
      .insert({ account_id: accountId, contact_id: contactId, user_id: userId, action: 'view' })
    if (logError) throw new Error(`access log failed: ${logError.message}`)

    return NextResponse.json(
      { dni: decrypt(stored.dni_encrypted as string) },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
