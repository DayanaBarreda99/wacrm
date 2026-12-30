import { NextResponse } from 'next/server'

import { loadAssistantSettings, parseAssistantSettings } from '@/lib/assistant/settings'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    return NextResponse.json(await loadAssistantSettings(supabase, accountId))
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/assistant/settings (admin+) */
export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const parsed = parseAssistantSettings(await request.json().catch(() => null))
    if (!parsed.ok) {
      return NextResponse.json({ error: t(`assistant.${parsed.error}`) }, { status: 400 })
    }
    const { error } = await supabaseAdmin()
      .from('assistant_settings')
      .upsert({ account_id: accountId, ...parsed.settings }, { onConflict: 'account_id' })
    if (error) throw new Error(error.message)
    return NextResponse.json({ settings: parsed.settings })
  } catch (err) {
    return toErrorResponse(err)
  }
}
