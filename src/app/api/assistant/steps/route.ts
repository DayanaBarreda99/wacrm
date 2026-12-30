import { NextResponse } from 'next/server'

import { applyStepTexts, listSteps, loadAssistantFlow } from '@/lib/assistant/flow'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { validateFlowForActivation } from '@/lib/flows/validate'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/assistant/steps: the words of each step of the assistant's flow. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const loaded = await loadAssistantFlow(supabase, accountId)
    if (!loaded) return NextResponse.json({ flow: null, steps: [] })
    const { id, name, status } = loaded.flow
    return NextResponse.json({ flow: { id, name, status }, steps: listSteps(loaded) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PATCH (admin+): `{ flow_id, texts: { [node_key]: { [field]: text } } }`. */
export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as {
      flow_id?: string
      texts?: Record<string, Record<string, unknown>>
    } | null
    const invalid = () => NextResponse.json({ error: t('assistant.text') }, { status: 400 })
    if (!body?.texts || typeof body.texts !== 'object') return invalid()

    const admin = supabaseAdmin()
    const loaded = await loadAssistantFlow(admin, accountId)
    if (!loaded || loaded.flow.id !== body.flow_id) {
      return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    }
    const changed = new Map<string, Record<string, unknown>>()
    for (const [key, texts] of Object.entries(body.texts)) {
      const node = loaded.nodes.find((n) => n.node_key === key)
      const config = node && texts && typeof texts === 'object' ? applyStepTexts(node, texts) : null
      if (!config) return invalid()
      changed.set(key, config)
    }

    if (loaded.flow.status === 'active') {
      const next = loaded.nodes.map((n) => ({ ...n, config: changed.get(n.node_key) ?? n.config }))
      const issues = validateFlowForActivation(loaded.flow as never, next as never)
      if (issues.some((i) => i.severity === 'error')) return invalid()
    }
    for (const node of loaded.nodes) {
      const config = changed.get(node.node_key)
      if (!config) continue
      const { error } = await admin
        .from('flow_nodes')
        .update({ config })
        .eq('id', node.id)
        .eq('flow_id', loaded.flow.id)
      if (error) throw new Error(error.message)
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
