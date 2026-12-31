import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'agent',
  config: null as Record<string, unknown> | null,
  rows: {} as Record<string, unknown[]>,
  logged: [] as Record<string, unknown>[],
}))

/** Every filter returns the same rows: the queries themselves are PostgREST's job. */
vi.mock('@/lib/auth/account', async (original) => {
  const real = await original<typeof import('@/lib/auth/account')>()
  const { hasMinRole } = await import('@/lib/auth/roles')
  const from = (table: string) => {
    const query: unknown = new Proxy(() => {}, {
      get: (_, key) =>
        key === 'then'
          ? (done: (r: unknown) => void) => done({ data: h.rows[table] ?? [], error: null })
          : () => query,
    })
    return query
  }
  return {
    ...real,
    requireRole: async (min: 'agent') => {
      if (!hasMinRole(h.role as 'agent', min)) throw new real.ForbiddenError()
      return { userId: 'u', accountId: 'acct', supabase: { from } }
    },
  }
})
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: async () => h.config }))
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({ insert: async (row: Record<string, unknown>) => (h.logged.push(row), { error: null }) }),
  }),
}))

import { GET, POST } from './route'

const get = (days: string) => GET(new Request(`http://x/api/leads/report?days=${days}`))
const post = (days: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ days }) }))
const fetchMock = vi.fn()

beforeEach(() => {
  h.role = 'agent'
  h.config = null
  h.logged = []
  h.rows = {
    conversations: [{ contact_id: 'c', last_inbound_at: new Date().toISOString() }],
    contacts: [{ id: 'c', name: 'Rosa', phone: '51999000111' }],
    lead_profiles: [
      {
        contact_id: 'c', full_name: 'Rosa Quispe', property_id: 'p', status: 'not_interested',
        status_manual: false, lost_reason: 'muy caro, llámame al 999000111', awaiting_since: null,
      },
    ],
    properties: [{ id: 'p', name: 'Casa en Samay' }],
    messages: [
      { content_text: 'Soy Rosa, dni 40302010, ¿aceptan mascotas?', conversations: { contact_id: 'c' } },
      { content_text: 'solo un saludo privado', conversations: { contact_id: 'c' } },
    ],
  }
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('lead report', () => {
  it('gives the figures without any AI', async () => {
    const report = await (await get('7')).json()
    expect(report).toMatchObject({
      total: 1,
      byStatus: { not_interested: 1 },
      byProperty: [{ property: 'Casa en Samay', count: 1 }],
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses viewers and other periods', async () => {
    expect((await get('9999')).status).toBe(400)
    expect((await post(null)).status).toBe(400)
    h.role = 'viewer'
    expect((await get('7')).status).toBe(403)
    expect((await post(7)).status).toBe(403)
  })

  it('says so when there is no AI', async () => {
    expect(await (await post(7)).json()).toEqual({ configured: false })
  })

  it('sends the AI anonymous text and the cheap model, and logs the spending', async () => {
    h.config = { provider: 'openai', model: 'gpt-5.4', apiKey: 'k', baseUrl: null }
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"questions":["¿Aceptan mascotas?"],"reasons":["Precio"]}' } }],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const res = await post(30)
    expect(await res.json()).toEqual({
      configured: true, questions: ['¿Aceptan mascotas?'], reasons: ['Precio'],
    })
    const sent = String(fetchMock.mock.calls[0][1].body)
    expect(sent).toContain('mascotas')
    expect(sent).toContain('muy caro')
    expect(sent).toContain('gpt-5.4-mini')
    expect(sent).not.toMatch(/rosa|quispe|40302010|2010|999000111|saludo privado/i)
    expect(h.logged).toEqual([expect.objectContaining({ model: 'gpt-5.4-mini', total_tokens: 10 })])
  })
})
