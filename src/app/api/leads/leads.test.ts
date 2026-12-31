import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FakeTables } from '@/lib/flows/fake-db.test-helper'

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failing: new Set<string>(),
  ctx: { userId: 'admin', role: 'admin' },
}))

vi.mock('@/lib/flows/admin-client', async () => {
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return { supabaseAdmin: () => createFakeDb(h.tables as FakeTables, h.failing) }
})
vi.mock('@/lib/auth/account', async (original) => {
  const real = await original<typeof import('@/lib/auth/account')>()
  const { hasMinRole } = await import('@/lib/auth/roles')
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return {
    ...real,
    requireRole: async (min: 'agent' | 'admin') => {
      if (!hasMinRole(h.ctx.role as 'admin', min)) throw new real.ForbiddenError()
      return { ...h.ctx, accountId: 'acct', supabase: createFakeDb(h.tables as FakeTables) }
    },
  }
})

import { encrypt } from '@/lib/whatsapp/encryption'
import { DELETE, GET } from './expired-dni/route'
import { POST as revealDni } from './[contactId]/dni/route'
import { PATCH as patchLead } from './[contactId]/route'
import { PATCH as patchVisit } from '../visits/[id]/route'

const DNI = '40302010'
const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const as = (userId: string, role: string) => (h.ctx = { userId, role })
const reveal = (contactId = 'ct') =>
  revealDni(new Request('http://x', { method: 'POST' }), { params: Promise.resolve({ contactId }) })
const json = (body: unknown) => new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) })
const patch = (body: unknown, contactId = 'ct') =>
  patchLead(json(body), { params: Promise.resolve({ contactId }) })
const visit = (body: unknown, id = 'v1') => patchVisit(json(body), { params: Promise.resolve({ id }) })

beforeEach(() => {
  process.env.ENCRYPTION_KEY = 'cd'.repeat(32)
  as('admin', 'admin')
  h.failing.clear()
  h.tables = {
    contacts: [
      { id: 'ct', account_id: 'acct' },
      { id: 'foreign', account_id: 'other' },
    ],
    conversations: [{ id: 'cv', account_id: 'acct', contact_id: 'ct', assigned_agent_id: 'ana' }],
    lead_profiles: [{ contact_id: 'ct', account_id: 'acct', dni_last4: '2010', dni_saved_at: ago(1), consent_at: ago(1) }],
    contact_dni: [{ contact_id: 'ct', account_id: 'acct', dni_encrypted: encrypt(DNI) }],
    visits: [{ id: 'v1', account_id: 'acct', contact_id: 'ct', status: 'pending', scheduled_at: null }],
    properties: [{ id: 'p1', account_id: 'acct' }, { id: 'p2', account_id: 'other' }],
    dni_access_log: [],
  }
})

describe('full DNI', () => {
  it('is shown to an administrator and to the assigned advisor, and logged', async () => {
    const res = await reveal()
    expect(await res.json()).toEqual({ dni: DNI })
    expect(res.headers.get('cache-control')).toBe('no-store')
    as('ana', 'agent')
    expect((await reveal()).status).toBe(200)
    expect(h.tables.dni_access_log.map((r) => r.user_id)).toEqual(['admin', 'ana'])
    expect(JSON.stringify(h.tables.dni_access_log)).not.toContain(DNI)
  })

  it('is refused to other advisors and to viewers', async () => {
    as('luis', 'agent')
    const res = await reveal()
    expect(res.status).toBe(403)
    expect(await res.text()).not.toContain(DNI)
    as('ana', 'viewer')
    expect((await reveal()).status).toBe(403)
    expect(h.tables.dni_access_log).toEqual([])
  })

  it('is not shown for another account, nor when the look cannot be logged', async () => {
    h.tables.contact_dni[0].account_id = 'other'
    expect((await reveal()).status).toBe(404)
    h.tables.contact_dni[0].account_id = 'acct'
    h.failing.add('dni_access_log')
    const res = await reveal()
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain(DNI)
  })

  it('expires after 90 days without a visit', async () => {
    h.tables.lead_profiles[0].dni_saved_at = ago(91)
    expect((await reveal()).status).toBe(200) // there is a visit
    h.tables.visits[0].status = 'cancelled'
    expect((await reveal()).status).toBe(410)
  })
})

describe('expired DNI cleanup', () => {
  it('erases only what is past its time, keeping the client', async () => {
    h.tables.visits = []
    expect(await (await GET()).json()).toEqual({ count: 0 })
    h.tables.lead_profiles[0].dni_saved_at = ago(91)
    expect(await (await GET()).json()).toEqual({ count: 1 })
    expect(await (await DELETE()).json()).toEqual({ deleted: 1 })
    expect(h.tables.contact_dni).toEqual([])
    expect(h.tables.lead_profiles[0]).toMatchObject({ dni_last4: null, dni_saved_at: null })
    expect(h.tables.dni_access_log[0]).toMatchObject({ action: 'delete', user_id: 'admin' })
  })

  it('is for administrators', async () => {
    as('ana', 'agent')
    expect((await DELETE()).status).toBe(403)
    expect(h.tables.contact_dni).toHaveLength(1)
  })
})

describe('editing the record', () => {
  it('saves what an advisor may edit', async () => {
    as('luis', 'agent')
    expect((await patch({ zone: ' Centro ', interest: 'priority', property_id: 'p1' })).status).toBe(200)
    expect(h.tables.lead_profiles[0]).toMatchObject({ zone: 'Centro', interest: 'priority' })
  })

  it('masks a DNI typed into a text field', async () => {
    await patch({ looking_for: `dni ${DNI}` })
    expect(h.tables.lead_profiles[0].looking_for).toBe('dni ••••2010')
  })

  it.each([
    { consent_at: ago(0) }, { dni_last4: '1111' }, { account_id: 'other' }, { interest: 'x' }, { credit_status: 'favorable' },
    { zone: 5 }, { property_id: 'p2' }, {}, null, [],
  ])('refuses %o', async (body) => {
    const before = structuredClone(h.tables.lead_profiles)
    expect((await patch(body)).status).toBe(400)
    expect(h.tables.lead_profiles).toEqual(before)
  })

  it('refuses viewers and other accounts', async () => {
    expect((await patch({ zone: 'x' }, 'foreign')).status).toBe(404)
    as('eva', 'viewer')
    expect((await patch({ zone: 'x' })).status).toBe(403)
  })
})

describe('visits', () => {
  it('puts the client back to interested when the visit is called off', async () => {
    h.tables.lead_profiles[0].status = 'visit_scheduled'
    expect((await visit({ status: 'cancelled' })).status).toBe(200)
    expect(h.tables.lead_profiles[0].status).toBe('interested')
    Object.assign(h.tables.lead_profiles[0], { status: 'visit_scheduled', status_manual: true })
    await visit({ status: 'cancelled' })
    expect(h.tables.lead_profiles[0].status).toBe('visit_scheduled')
  })

  it('needs a date to confirm', async () => {
    expect((await visit({ status: 'confirmed' })).status).toBe(400)
    expect((await visit({ status: 'confirmed', scheduled_at: 'nope' })).status).toBe(400)
    expect((await visit({ status: 'zzz' })).status).toBe(400)
    expect((await visit({ status: 'confirmed', scheduled_at: '2027-01-09T15:00:00Z' })).status).toBe(200)
    expect(h.tables.visits[0]).toMatchObject({ status: 'confirmed', scheduled_at: '2027-01-09T15:00:00.000Z' })
    expect((await visit({ status: 'done' }, 'missing')).status).toBe(404)
  })
})
