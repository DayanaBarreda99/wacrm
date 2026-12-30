import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FakeTables } from '@/lib/flows/fake-db.test-helper'

const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, role: 'admin' }))

vi.mock('@/lib/flows/admin-client', async () => {
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return { supabaseAdmin: () => createFakeDb(h.tables as FakeTables) }
})
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: async () => null }))
vi.mock('@/lib/auth/account', async (original) => {
  const real = await original<typeof import('@/lib/auth/account')>()
  const { hasMinRole } = await import('@/lib/auth/roles')
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return {
    ...real,
    requireRole: async (min: 'admin') => {
      if (!hasMinRole(h.role as 'admin', min)) throw new real.ForbiddenError()
      return { userId: 'u', role: h.role, accountId: 'acct', supabase: createFakeDb(h.tables as FakeTables) }
    },
  }
})

import { DEFAULT_ASSISTANT_SETTINGS } from '@/lib/assistant/settings'
import { getFlowTemplate } from '@/lib/flows/templates'
import { PUT } from './settings/route'
import { GET as getSteps, PATCH } from './steps/route'
import { POST } from './test/route'

const TEMPLATE = getFlowTemplate('alonzo')!
const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const node = (key: string) => h.tables.flow_nodes.find((n) => n.node_key === key)!.config as Record<string, unknown>

beforeEach(() => {
  h.role = 'admin'
  h.tables = {
    flows: [{
      id: 'f', account_id: 'acct', name: 'Alonzo', status: 'active', trigger_type: 'any_message',
      trigger_config: {}, entry_node_id: 'start', fallback_policy: TEMPLATE.fallback_policy, created_at: '2026-01-01',
    }],
    flow_nodes: TEMPLATE.nodes.map((n) => ({ id: n.node_key, flow_id: 'f', ...structuredClone(n) })),
    properties: [],
    assistant_settings: [],
  }
})

describe('assistant settings', () => {
  it('are saved by administrators only', async () => {
    const settings = { ...DEFAULT_ASSISTANT_SETTINGS, assistant_name: 'Lía' }
    expect((await PUT(req(settings))).status).toBe(200)
    expect(h.tables.assistant_settings[0]).toMatchObject({ account_id: 'acct', assistant_name: 'Lía' })
    expect((await PUT(req({ ...settings, assistant_name: '' }))).status).toBe(400)
    h.role = 'agent'
    expect((await PUT(req(settings))).status).toBe(403)
  })
})

describe('step texts', () => {
  it('lists the steps in the order a client meets them', async () => {
    const { steps } = await (await getSteps()).json()
    const keys = steps.map((s: { node_key: string }) => s.node_key)
    expect(keys).toContain('ask_consent')
    expect(keys.indexOf('choose_property')).toBeLessThan(keys.indexOf('ask_consent'))
  })

  it('changes words and nothing else', async () => {
    const before = structuredClone(node('ask_fit'))
    const texts = { ask_fit: { text: '¿Te gusta?', 'button:0': 'Quiero visitarla' } }
    expect((await PATCH(req({ flow_id: 'f', texts }))).status).toBe(200)
    const buttons = before.buttons as { title: string }[]
    expect(node('ask_fit')).toEqual({
      ...before, text: '¿Te gusta?', buttons: [{ ...buttons[0], title: 'Quiero visitarla' }, buttons[1]],
    })
  })

  it.each([
    [{ ask_fit: { text: ' ' } }], [{ ask_fit: { 'button:0': 'x'.repeat(21) } }],
    [{ ask_fit: { next_node_key: 'end' } }], [{ nope: { text: 'x' } }], [{ save_consent: { action: 'x' } }],
  ])('refuses %o', async (texts) => {
    const before = structuredClone(h.tables.flow_nodes)
    expect((await PATCH(req({ flow_id: 'f', texts }))).status).toBe(400)
    expect(h.tables.flow_nodes).toEqual(before)
  })
})

describe('test chat', () => {
  it('returns only a masked DNI and writes nothing', async () => {
    const before = structuredClone(h.tables)
    const state = { node_key: 'ask_dni', vars: { name: 'Ana' }, reprompts: 0, status: 'active' }
    const body = await (await POST(req({ text: '40302010', state }))).text()
    expect(body).toContain('••••2010')
    expect(body).not.toContain('40302010')
    expect(h.tables).toEqual(before)
  })

  it('says when there is no flow to test', async () => {
    h.tables.flows = []
    expect((await POST(req({ text: 'hola' }))).status).toBe(404)
  })
})
