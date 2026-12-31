import { afterEach, describe, expect, it, vi } from 'vitest'

import { anonymize, cheapModel, parseSummary, summarizeLeads } from './lead-summary'
import type { AiConfig } from './types'

afterEach(() => vi.unstubAllGlobals())

describe('anonymize', () => {
  it('hides ID and phone numbers, e-mails and names', () => {
    const clean = anonymize(
      'Hola, me llamo Rosa Quispe y mi dni es 40302010, cel +51 999 000 111 o rosa@x.pe, ¿aceptan mascotas?',
      ['Rosa Quispe']
    )
    expect(clean).toContain('¿aceptan mascotas?')
    expect(clean).not.toMatch(/rosa|quispe|\d{3}|2010/i)
  })
  it.each(['40302010', '40.302.010', '40 302 010', '4030201', '4 0 3 0 2 0 1 0'])('hides %s', (n) => {
    expect(anonymize(`¿sirve ${n}?`, [])).not.toMatch(/\d/)
  })
  it('keeps the question around a name', () => {
    expect(anonymize('me llamo ana y quiero saber si tiene ascensor?', [])).toBe(
      'me llamo … y quiero saber si tiene ascensor?'
    )
  })
})

describe('cheapModel', () => {
  it('keeps a small model and replaces a large one', () => {
    expect(cheapModel({ provider: 'openai', model: 'gpt-5.4-nano' })).toBe('gpt-5.4-nano')
    expect(cheapModel({ provider: 'openai', model: 'gpt-5.4' })).toBe('gpt-5.4-mini')
    expect(cheapModel({ provider: 'anthropic', model: 'claude-opus-5-6' })).toBe('claude-haiku-5-5')
    expect(cheapModel({ provider: 'openai_compatible', model: 'own' })).toBe('own')
  })
})

describe('the summary', () => {
  it('reads JSON even with text around it, and refuses anything else', () => {
    expect(parseSummary('```json\n{"questions":["¿Precio?", 3],"reasons":[]}\n```')).toEqual({
      questions: ['¿Precio?'],
      reasons: [],
    })
    expect(parseSummary('no puedo')).toBeNull()
  })
  it("doesn't call the AI with nothing to sum up", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const result = await summarizeLeads({ provider: 'openai', model: 'gpt-5.4' } as AiConfig, [], [])
    expect(result.summary).toEqual({ questions: [], reasons: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
