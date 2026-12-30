import { NextResponse } from 'next/server'

import { VISIT_STATUSES, type VisitStatus } from '@/lib/assistant/lead-types'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** PATCH /api/visits/[id] (agent+): `{ status, scheduled_at? }`. Sends nothing to the client. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('agent')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as {
      status?: VisitStatus
      scheduled_at?: string
    } | null
    if (!body?.status || !VISIT_STATUSES.includes(body.status)) {
      return NextResponse.json({ error: t('visits.invalid') }, { status: 400 })
    }
    const date = body.scheduled_at ? new Date(body.scheduled_at) : null
    if ((date && Number.isNaN(date.getTime())) || (body.status === 'confirmed' && !date)) {
      return NextResponse.json({ error: t('visits.needsDate') }, { status: 400 })
    }

    const { data, error } = await supabaseAdmin()
      .from('visits')
      .update({ status: body.status, ...(date ? { scheduled_at: date.toISOString() } : {}) })
      .eq('id', id)
      .eq('account_id', accountId)
      .select('*')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    return NextResponse.json({ visit: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}
