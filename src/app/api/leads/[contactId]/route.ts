import { NextResponse } from 'next/server'

import { parseLeadPatch, saveLead } from '@/lib/assistant/leads'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** PATCH /api/leads/[contactId] (agent+): edit the client's record by hand. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { contactId } = await params
    const patch = parseLeadPatch(await request.json().catch(() => null))
    if (!patch) return NextResponse.json({ error: t('leads.invalid') }, { status: 400 })

    // Both looked up as the caller: another account's rows don't exist here.
    const inAccount = async (table: string, id: string) =>
      (await supabase.from(table).select('id').eq('id', id).eq('account_id', accountId).maybeSingle())
        .data !== null
    if (!(await inAccount('contacts', contactId))) {
      return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    }
    if (patch.property_id && !(await inAccount('properties', patch.property_id))) {
      return NextResponse.json({ error: t('leads.invalid') }, { status: 400 })
    }

    await saveLead(supabaseAdmin(), { accountId, contactId }, patch)
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
