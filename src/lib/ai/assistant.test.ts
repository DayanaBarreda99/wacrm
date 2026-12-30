import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_ASSISTANT_SETTINGS } from '@/lib/assistant/settings'
import type { Property } from '@/lib/properties'
import { assistantPrompt, hasUnsupportedAmount } from './assistant-context'
import type { AiConfig } from './types'

const h = vi.hoisted(() => ({
  config: null as unknown,
  assistant: null as unknown,
  tables: { messages: [] as Record<string, unknown>[] },
  claim: true,
}))
vi.mock('./config', () => ({ loadAiConfig: async () => h.config }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: async () => [] }))
vi.mock('./usage', () => ({ logAiUsage: async () => {} }))
vi.mock('./assistant-context', async (original) => ({
  ...(await original<typeof import('./assistant-context')>()),
  loadAssistantContext: async () => h.assistant,
}))

import { answerSideQuestion } from './side-question'

const property = {
  id: 'p', kind: 'house', name: 'Casa de prueba', price: 320000, currency: 'PEN',
  photo_url: '/p.jpg', pdf_url: '/p.pdf', status: 'available', zone: 'Zona de prueba',
} as Property
const context = { settings: DEFAULT_ASSISTANT_SETTINGS, properties: [property] }
const CONFIG = {
  provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'k', systemPrompt: null,
  autoReplyEnabled: true, autoReplyMaxPerConversation: 5,
} as AiConfig

let requests: Record<string, unknown>[] = []
function reply(body: unknown, status = 200) {
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify(body), { status })
  })
}
const says = (text: string) =>
  reply({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] })

const db = {
  from: () => {
    const chain: Record<string, unknown> = {
      limit: async () => ({ data: h.tables.messages, error: null }),
    }
    for (const m of ['select', 'eq', 'order']) chain[m] = () => chain
    return chain
  },
  rpc: async () => ({ data: h.claim, error: null }),
} as never
const ask = () => answerSideQuestion(db, { accountId: 'a', conversationId: 'c', focus: 'el paso' })

beforeEach(() => {
  requests = []
  h.config = CONFIG
  h.assistant = context
  h.claim = true
  h.tables.messages = [
    { sender_type: 'customer', content_text: 'mi dni es 40302010, ¿cuánto cuesta?' },
  ]
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('loose questions', () => {
  it('asks Haiku 5.5 with the facts and never with a DNI', async () => {
    says('Cuesta S/ 320,000.')
    expect(await ask()).toEqual({ kind: 'answer', text: 'Cuesta S/ 320,000.' })
    expect(requests[0]).toMatchObject({
      model: 'claude-haiku-5-5', max_tokens: 4096, output_config: { effort: 'low' },
    })
    expect(JSON.stringify(requests)).not.toContain('40302010')
    expect(requests[0].system).toContain('Casa de prueba')
    expect(requests[0].system).toContain('el paso')
  })

  it.each([
    ['an invented price', () => says('Te la dejo en S/ 290,000.')],
    ['not knowing', () => says('[[HANDOFF]]')],
    ['a refusal', () => reply({ stop_reason: 'refusal', content: [] })],
    ['a cut-off answer', () => reply({ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'La casa' }] })],
    ['a provider error', () => reply({ error: { message: 'x' } }, 500)],
  ])('hands over on %s', async (_name, arrange) => {
    arrange()
    expect(await ask()).toEqual({ kind: 'handoff' })
  })

  it('hands over once the reply limit is used up', async () => {
    says('Hola')
    h.claim = false
    expect(await ask()).toEqual({ kind: 'handoff' })
  })

  it('stays out when the AI is not set up', async () => {
    h.config = null
    expect(await ask()).toEqual({ kind: 'off' })
    expect(requests).toEqual([])
  })

  it('does not send effort to models that reject it', async () => {
    h.config = { ...CONFIG, model: 'claude-haiku-4-5' }
    says('Hola')
    await ask()
    expect(requests[0]).not.toHaveProperty('output_config')
  })
})

describe('what the assistant knows', () => {
  it('leaves out incomplete listings and says when there is none', () => {
    const prompt = assistantPrompt({ ...context, properties: [{ ...property, pdf_url: null } as Property] })
    expect(prompt).not.toContain('Casa de prueba')
    expect(prompt).toContain('no hay ninguna')
  })

  it.each([
    ['Cuesta S/ 320,000.00', false],
    ['Cuesta 320 mil soles', false],
    ['Son US$ 95,000', true],
    ['Unos 100 mil dólares', true],
    ['Tiene 3 dormitorios y 120 m²', false],
  ])('%s → invented: %s', (text, expected) => {
    expect(hasUnsupportedAmount(text, 'Precio: S/ 320,000.00')).toBe(expected)
  })
})
