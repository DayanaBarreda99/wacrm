import { NextResponse } from 'next/server'

import { listExpiredDni } from '@/lib/assistant/leads'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'

/** GET /api/leads/expired-dni (admin+): how many ID numbers are past their time. */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')
    return NextResponse.json({ count: (await listExpiredDni(supabaseAdmin(), accountId)).length })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE (admin+): erase them. Everything else about the client stays. */
export async function DELETE() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const admin = supabaseAdmin()
    const contactIds = await listExpiredDni(admin, accountId)
    if (contactIds.length === 0) return NextResponse.json({ deleted: 0 })

    const { error } = await admin
      .from('contact_dni')
      .delete()
      .eq('account_id', accountId)
      .in('contact_id', contactIds)
    if (error) throw new Error(error.message)
    const [{ error: leadError }, { error: logError }] = await Promise.all([
      admin
        .from('lead_profiles')
        .update({ dni_last4: null, dni_saved_at: null })
        .eq('account_id', accountId)
        .in('contact_id', contactIds),
      admin.from('dni_access_log').insert(
        contactIds.map((contact_id) => ({
          account_id: accountId,
          contact_id,
          user_id: userId,
          action: 'delete',
        }))
      ),
    ])
    if (leadError || logError) throw new Error((leadError ?? logError)!.message)
    return NextResponse.json({ deleted: contactIds.length })
  } catch (err) {
    return toErrorResponse(err)
  }
}
