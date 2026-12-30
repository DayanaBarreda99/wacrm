import type { SupabaseClient } from '@supabase/supabase-js'

import { loadProperties, propertyKnowledge } from '@/lib/assistant/offers'
import { loadAssistantSettings, type AssistantSettings } from '@/lib/assistant/settings'
import { isPropertyOfferable, type Property } from '@/lib/properties'

export interface AssistantContext {
  settings: AssistantSettings
  properties: Property[]
}

/** `null` for an account that doesn't use the real-estate assistant. */
export async function loadAssistantContext(
  db: SupabaseClient,
  accountId: string,
): Promise<AssistantContext | null> {
  const [{ settings, configured }, properties] = await Promise.all([
    loadAssistantSettings(db, accountId),
    loadProperties(db, accountId),
  ])
  return configured || properties.length > 0 ? { settings, properties } : null
}

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

/** Who the assistant is, what it must not do, and the only facts it may state. */
export function assistantPrompt({ settings, properties }: AssistantContext, focus?: string): string {
  // An incomplete listing stays out: the bot must not offer it.
  const listings = propertyKnowledge(
    properties.filter((p) => p.status !== 'available' || isPropertyOfferable(p)),
  )
  const hours = settings.hours
    ?.map((day, i) => `${DAYS[i]}: ${day ? `${day.open} a ${day.close}` : 'cerrado'}`)
    .join('; ')
  return [
    `Eres ${settings.assistant_name} y atiendes por WhatsApp a los clientes de una inmobiliaria en Arequipa, Perú. No te presentes como asistente virtual por tu cuenta, pero si preguntan si eres una persona, un bot o una IA, di la verdad: eres un asistente virtual, no una persona.`,
    settings.tone && `Tono: ${settings.tone}`,
    'Responde solo la pregunta del cliente, en una a tres frases.',
    [
      'Límites:',
      '- Usa solo los datos de abajo. Si falta el dato, sobre todo un precio, deriva.',
      '- Di el precio solo si el cliente lo pregunta.',
      '- No digas que una visita está confirmada: eso lo hace un asesor.',
      '- No pidas el DNI ni datos personales. No digas si alguien califica a un crédito.',
      '- No ofrezcas descuentos ni negocies precios.',
    ].join('\n'),
    settings.handoff_rules && `Cuándo derivar: ${settings.handoff_rules}`,
    hours && `Horario de atención de los asesores (hora de Lima): ${hours}`,
    listings.length > 0
      ? `Propiedades:\n\n${listings.join('\n\n')}`
      : 'Propiedades: no hay ninguna lista para ofrecer.',
    settings.faqs.length > 0 &&
      `Preguntas frecuentes:\n\n${settings.faqs.map((f) => `P: ${f.question}\nR: ${f.answer}`).join('\n\n')}`,
    focus && `Situación: ${focus}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

const AMOUNT =
  /(?:S\/\.?|US\$|USD|PEN|\$|€)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(mil(?:lones)?\s+)?(?:de\s+)?(?:nuevos\s+)?(?:soles|d[oó]lares|USD|PEN|euros)\b/gi

const digits = (amount: string) => amount.replace(/[.,]\d{1,2}(?!\d)/, '').replace(/\D/g, '')

/** An amount of money in the reply that none of the sources mention. */
export function hasUnsupportedAmount(reply: string, sources: string): boolean {
  const known = new Set([...sources.matchAll(/\d[\d.,]*/g)].map((m) => digits(m[0])))
  return [...reply.matchAll(AMOUNT)].some((m) => {
    const amount = digits(m[1] ?? m[2])
    return !known.has(m[3] ? amount + (/millon/i.test(m[3]) ? '000000' : '000') : amount)
  })
}
