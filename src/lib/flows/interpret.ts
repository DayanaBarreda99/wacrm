/**
 * The decisions of a conversation, with no database and no WhatsApp: what a
 * reply means at a given node, and what a node says. The runner acts on
 * them for real; the test chat only shows them.
 */

import { isValidDni, maskedDni, withoutDni } from "@/lib/assistant/dni";
import {
  DEFAULT_OTHER_LABEL,
  buildPropertyMenu,
  matchPropertyReply,
  priceReply,
  propertySummary,
} from "@/lib/assistant/offers";
import { knownAnswer } from "@/lib/assistant/known-answers";
import type { Faq } from "@/lib/assistant/settings";
import { asksIfBot, asksPrice, declines, losesInterest, saysGoodbye, wantsVisit, yesOrNo } from "@/lib/assistant/intent";
import {
  cleanName,
  findSchedule,
  isPlausibleName,
  looksLikeQuestion,
  matchTypedOption,
  mentionsSchedule,
  normalizeText,
  wantsHuman,
} from "@/lib/assistant/text-match";
import { isPropertyOfferable, type Property } from "@/lib/properties";
import type {
  CollectInputNodeConfig,
  LeadField,
  ParsedInbound,
  PropertyMenuNodeConfig,
  SendButtonsNodeConfig,
  SendListNodeConfig,
  SendMediaNodeConfig,
  SendMessageNodeConfig,
  SendPropertyNodeConfig,
} from "./types";

type Vars = Record<string, unknown>;
interface NodeLike {
  node_key: string;
  node_type: string;
  config: Record<string, unknown>;
}

const MAX_ANSWER = 300;

/** Tiny `{{vars.foo}}` interpolation. Missing vars render as empty string. */
export function interpolateVars(template: string, vars: Vars): string {
  if (!template) return "";
  return template.replace(/\{\{vars\.([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
    const v = vars[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

/** Same, but an absent optional field stays absent. */
export function interpolateOptionalVars(
  template: string | undefined,
  vars: Vars,
): string | undefined {
  return template === undefined || template === null ? undefined : interpolateVars(template, vars);
}

// ============================================================
// Replies
// ============================================================

export type ReplyEffect =
  | { type: "save_lead"; field: LeadField; value: string }
  | { type: "save_dni"; dni: string }
  | { type: "choose_property"; property_id: string };

export type ReplyDecision =
  | { kind: "advance"; next: string; vars?: Vars; captured?: string; effect?: ReplyEffect }
  /** The answer can't be accepted; `text` replaces the prompt when asking again. */
  | { kind: "invalid"; text?: string }
  | { kind: "unknown" };

const UNKNOWN: ReplyDecision = { kind: "unknown" };

/** The button that books a visit, recognised by its own words. */
function visitOption(node: NodeLike) {
  if (node.node_type !== "send_buttons") return undefined;
  return optionsOf(node).find((o) => wantsVisit(o.title));
}

function matchTyped(node: NodeLike, text: string): string | undefined {
  const options = optionsOf(node);
  const visit = visitOption(node);
  if (visit && wantsVisit(text)) return visit.next_node_key;
  const typed = matchTypedOption(text, options);
  if (typed) return typed.next_node_key;
  const answer = yesOrNo(text);
  if (!visit) {
    // "Sí, acepto", "Sí, enviar": any way of saying yes is that button.
    const yes = options.filter((o) => /^si\b/.test(normalizeText(o.title)) || yesOrNo(o.title) === "yes");
    return answer === "yes" && yes.length === 1 ? yes[0].next_node_key : undefined;
  }
  if (options.length !== 2) return undefined;
  // "Does it fit?" with two ways out: yes books, no looks for something else.
  if (answer === "yes") return visit.next_node_key;
  return answer === "no" ? options.find((o) => o !== visit)?.next_node_key : undefined;
}

function optionsOf(node: NodeLike): { title: string; next_node_key: string }[] {
  if (node.node_type === "send_buttons") {
    return (node.config as unknown as SendButtonsNodeConfig).buttons ?? [];
  }
  return ((node.config as unknown as SendListNodeConfig).sections ?? []).flatMap((s) => s.rows ?? []);
}

/**
 * Given a node + the customer's reply_id, return the next_node_key
 * to advance to, or `null` if no option matches.
 */
export function matchReplyId(
  node: { node_type: string; config: Record<string, unknown> },
  reply_id: string,
): string | null {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    const hit = cfg.buttons?.find((b) => b.reply_id === reply_id);
    return hit?.next_node_key ?? null;
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    for (const section of cfg.sections ?? []) {
      const hit = section.rows?.find((r) => r.reply_id === reply_id);
      if (hit) return hit.next_node_key;
    }
    return null;
  }
  return null;
}

function interpretAnswer(cfg: CollectInputNodeConfig, message: ParsedInbound): ReplyDecision {
  if (message.kind !== "text" || !cfg.var_key || !cfg.next_node_key) return UNKNOWN;
  const advance = (value: string, effect?: ReplyEffect): ReplyDecision => ({
    kind: "advance",
    next: cfg.next_node_key,
    vars: { [cfg.var_key]: value },
    captured: cfg.var_key,
    effect,
  });

  if (cfg.validation === "dni") {
    if (!message.dni || !isValidDni(message.dni)) return { kind: "invalid", text: cfg.invalid_text };
    // The run only ever keeps the masked number.
    return advance(maskedDni(message.dni.slice(-4)), { type: "save_dni", dni: message.dni });
  }

  const text = message.text.trim();
  if (!text) return UNKNOWN;
  if (cfg.validation === "schedule" && !mentionsSchedule(text)) {
    return { kind: "invalid", text: cfg.invalid_text };
  }
  if (cfg.save_to === "full_name") {
    const name = cleanName(text);
    if (!isPlausibleName(name) || wantsVisit(text) || yesOrNo(name)) return { kind: "invalid", text: cfg.invalid_text };
    return advance(name, { type: "save_lead", field: "full_name", value: name });
  }
  if (cfg.save_to) {
    const value = text.slice(0, MAX_ANSWER);
    return advance(value, { type: "save_lead", field: cfg.save_to, value });
  }
  return advance(text);
}

export function interpretReply(
  node: NodeLike,
  message: ParsedInbound,
  properties: Property[] = [],
): ReplyDecision {
  switch (node.node_type) {
    case "send_buttons":
    case "send_list": {
      const next =
        message.kind === "interactive_reply"
          ? matchReplyId(node, message.reply_id)
          : matchTyped(node, message.text);
      return next ? { kind: "advance", next } : UNKNOWN;
    }
    case "property_menu": {
      const cfg = node.config as unknown as PropertyMenuNodeConfig;
      const picked = matchPropertyReply(
        message.kind === "interactive_reply" ? { id: message.reply_id } : { text: message.text },
        properties.filter(isPropertyOfferable),
        cfg.other_label || DEFAULT_OTHER_LABEL,
      );
      if (picked === "other") return { kind: "advance", next: cfg.other_next };
      if (!picked) return UNKNOWN;
      return {
        kind: "advance",
        next: cfg.next_node_key,
        vars: { property_id: picked.id, property_name: picked.name },
        effect: { type: "choose_property", property_id: picked.id },
      };
    }
    case "collect_input":
      return interpretAnswer(node.config as unknown as CollectInputNodeConfig, message);
    default:
      return UNKNOWN;
  }
}

export const BOT_TRUTH =
  "Soy un asistente virtual de la inmobiliaria, no una persona. Si prefieres hablar con alguien del equipo, escribe «asesor».";

/** Answers that never need the AI: the truth about the bot, the price when asked, and what the team wrote down. */
export function fixedReply(
  text: string,
  vars: Vars,
  { properties, faqs }: { properties: Property[]; faqs: Faq[] },
  { featuresToo = true } = {},
): string | null {
  if (asksIfBot(text)) return BOT_TRUTH;
  if (asksPrice(text)) return priceReply(text, vars.property_id, properties);
  return knownAnswer(text, { faqs, properties, currentId: vars.property_id, featuresToo });
}

/** The question "when?" that follows the DNI one; its answer may come in the same message. */
function scheduleStep(node: NodeLike, nodes: NodeLike[]): CollectInputNodeConfig | null {
  if (node.node_type !== "collect_input" || node.config.validation !== "dni") return null;
  const next = nodes.find((n) => n.node_key === node.config.next_node_key);
  return next?.node_type === "collect_input" && next.config.validation === "schedule"
    ? (next.config as unknown as CollectInputNodeConfig)
    : null;
}

/** Whether a step is asking for the ID number: the question itself, or the consent before it. */
export function asksForDni(node: NodeLike, nodes: NodeLike[]): boolean {
  if (node.node_type === "collect_input") return node.config.validation === "dni";
  return node.node_type === "send_buttons" && leadsToConsent(node, nodes) && !!dniStep(nodes);
}

export function dniStep(nodes: NodeLike[]): NodeLike | undefined {
  return nodes.find((n) => n.node_type === "collect_input" && n.config.validation === "dni");
}

/** What is still missing once the ID number is known: the time, or nothing. */
function afterDni(nodes: NodeLike[], vars: Vars): string | null {
  const step = dniStep(nodes);
  if (!step) return null;
  const when = scheduleStep(step, nodes);
  return when && vars[when.var_key] ? when.next_node_key : (step.config.next_node_key as string);
}

/** Recorded when the client wrote the number before being asked for it. */
export const VOLUNTEERED_CONSENT = "El cliente escribió su DNI por iniciativa propia para agendar su visita.";

export interface GivenDni {
  dni: string;
  /** Goes into the run, masked. */
  vars: Vars;
  /** The question on screen when they answered with the number; `null` if none was. */
  question: string | null;
  /** The rest of what they wrote. */
  rest: ParsedInbound;
}

/**
 * An ID number written at any step but its own, which handles it already.
 * The caller saves it with the consent, then plans the rest of the message.
 */
export function takeDni(node: NodeLike | null, message: ParsedInbound, nodes: NodeLike[], vars: Vars): GivenDni | null {
  const step = dniStep(nodes);
  if (!step || node?.node_key === step.node_key) return null;
  if (message.kind !== "text" || !message.dni || !isValidDni(message.dni)) return null;
  const { dni, ...rest } = message;
  return {
    dni,
    vars: { [step.config.var_key as string]: maskedDni(dni.slice(-4)) },
    question: node && asksForDni(node, nodes) ? interpolateVars(String(node.config.text), vars) : null,
    rest: { ...rest, text: withoutDni(message.text) },
  };
}

/** The next move after `takeDni`, or `null` to plan the rest as any reply. */
function planAfterDni(node: NodeLike, text: string, flow: PlanContext): ReplyPlan | null {
  if (wantsHuman(text)) return { then: "human" };
  const visit = visitOption(node);
  if (visit || asksForDni(node, flow.nodes)) {
    const step = dniStep(flow.nodes)!;
    const when = scheduleStep(step, flow.nodes);
    const time = when && findSchedule(text);
    const vars: Vars = time ? { [when.var_key]: time } : {};
    const next = visit?.next_node_key ?? afterDni(flow.nodes, { ...flow.vars, ...vars })!;
    const asked = looksLikeQuestion(text) && !time;
    const say = fixedReply(text, flow.vars, flow) ?? (asked ? NO_ANSWER[0] : undefined);
    return { then: "advance", decision: { kind: "advance", next, vars }, say };
  }
  // Nothing else in the message: thank them and carry on with the step.
  if (!normalizeText(text) || saysGoodbye(text)) return { then: "answer", say: "Gracias, ya anoté tu DNI." };
  return null;
}

/** Where wanting a visit leads from an open question: the chosen listing, or the menu. */
function visitTarget(nodes: NodeLike[], vars: Vars, properties: Property[]): string | null {
  if (offeredProperty(vars, properties)) {
    for (const node of nodes) {
      const option = visitOption(node);
      if (option) return option.next_node_key;
    }
  }
  if (!properties.some(isPropertyOfferable)) return null;
  return nodes.find((n) => n.node_type === "property_menu")?.node_key ?? null;
}

/** Someone who already asked for a visit isn't asked whether they'd like one, nor for a DNI they already gave. */
export function visitShortcut(
  node: NodeLike,
  vars: Vars,
  nodes: NodeLike[],
): { next: string; vars: Vars } | null {
  const step = node.node_type === "send_buttons" && asksForDni(node, nodes) ? dniStep(nodes) : undefined;
  if (step && vars[step.config.var_key as string]) return { next: afterDni(nodes, vars)!, vars: {} };
  const option = vars.visit_intent ? visitOption(node) : undefined;
  return option ? { next: option.next_node_key, vars: { visit_intent: null } } : null;
}

type Advance = Extract<ReplyDecision, { kind: "advance" }>;

export type ReplyPlan =
  | { then: "advance"; decision: Advance; say?: string }
  /** Answer and stay on the step. */
  | { then: "answer"; say: string }
  | { then: "human" }
  /** They said goodbye or no: answer kindly and end, sending nothing to anybody. */
  | { then: "goodbye"; say: string }
  /** For the AI; without it, take `decision` as it is. */
  | { then: "question"; decision: ReplyDecision }
  | { then: "fallback"; decision: ReplyDecision; vars?: Vars };

interface PlanContext {
  nodes: NodeLike[];
  vars: Vars;
  properties: Property[];
  faqs: Faq[];
  customerFlow: boolean;
  aiAnswers: boolean;
  /** `takeDni` just took the number out of this message. */
  gaveDni?: boolean;
}

/** Whether a run can file a visit request from this step, which a goodbye leaves unsent. */
function hasUnsentRequest(node: NodeLike, nodes: NodeLike[]): boolean {
  return (
    node.node_type === "send_buttons" &&
    optionsOf(node).some(
      (o) => nodes.find((n) => n.node_key === o.next_node_key)?.config.action === "request_visit",
    )
  );
}

export function goodbyeText(vars: Vars, { unsent = false, again = false } = {}): string {
  const name = typeof vars.name === "string" && vars.name ? `, ${vars.name}` : "";
  if (again) return `¡Gracias a ti${name}! Que tengas un buen día.`;
  return (
    `¡Gracias por escribirnos${name}!${unsent ? " No envié la solicitud de visita." : ""} ` +
    "Si más adelante quieres retomarlo, escríbeme «hola». ¡Que tengas un buen día!"
  );
}

/**
 * What to do with a reply. "What are you looking for?", "which area?" and
 * "what budget?" accept any words, so a question, a wish to visit or a
 * request for a person has to be told apart from an answer there.
 */
export function planReply(
  node: NodeLike,
  message: ParsedInbound,
  flow: PlanContext,
): ReplyPlan {
  const { nodes, vars, properties } = flow;
  const decision = interpretReply(node, message, properties);
  const settle = (patch?: Vars): ReplyPlan =>
    decision.kind === "advance"
      ? { then: "advance", decision: patch ? { ...decision, vars: { ...decision.vars, ...patch } } : decision }
      : { then: "fallback", decision, vars: patch };
  if (message.kind !== "text") return settle();
  const { text } = message;

  const field =
    decision.kind === "advance" && decision.effect?.type === "save_lead" ? decision.effect.field : null;
  const openAnswer = field !== null && field !== "full_name";
  const settled = decision.kind === "advance" && !openAnswer;

  if (flow.gaveDni) {
    const plan = planAfterDni(node, text, flow);
    if (plan) return plan;
  } else if (flow.customerFlow) {
    // A plain "no" to "does it fit?" is an answer: they want something else.
    const answersFit = !!visitOption(node) && decision.kind === "advance";
    // "Ok, gracias" is a yes; "gracias" alone is not.
    const leaves = saysGoodbye(text) && yesOrNo(text) !== "yes";
    if (leaves || (!answersFit && (declines(text) || losesInterest(text)))) {
      return { then: "goodbye", say: goodbyeText(vars, { unsent: hasUnsentRequest(node, nodes) }) };
    }
  }
  if (flow.customerFlow) {
    if (asksIfBot(text)) return { then: "answer", say: BOT_TRUTH };
    if (!openAnswer || looksLikeQuestion(text)) {
      const chosen = decision.kind === "advance" ? decision.vars?.property_id : undefined;
      const say = fixedReply(text, chosen ? { property_id: chosen } : vars, flow, {
        // "¿Tienen casas con piscina?" there describes what they want.
        featuresToo: field !== "looking_for",
      });
      if (say && !settled) return { then: "answer", say };
      if (say && node.node_type !== "collect_input") {
        return { then: "advance", decision: decision as Advance, say };
      }
    }
    if (!settled && wantsHuman(text)) return { then: "human" };
    if (openAnswer && wantsVisit(text)) {
      const next = visitTarget(nodes, vars, properties);
      if (next) return { then: "advance", decision: { kind: "advance", next, vars: { visit_intent: true } } };
    }
    const atMenu = node.node_type === "property_menu";
    if ((atMenu || node.config.save_to === "full_name") && wantsVisit(text, { explicit: atMenu })) {
      return settle({ visit_intent: true });
    }
  }
  const when = scheduleStep(node, nodes);
  if (when) {
    const time = findSchedule(text);
    const patch = time ? { [when.var_key]: time } : undefined;
    if (decision.kind === "advance" && (time || vars[when.var_key])) {
      return {
        then: "advance",
        decision: { ...decision, next: when.next_node_key, vars: { ...decision.vars, ...patch } },
      };
    }
    // The time came without a number, not with a mistyped one.
    if (patch && !text.includes("•")) {
      const missing = `Anoté: {{vars.${when.var_key}}}. Solo me falta tu número de DNI (8 dígitos).`;
      return { then: "fallback", decision: { kind: "invalid", text: missing }, vars: patch };
    }
    if (patch) return settle(patch);
    if (yesOrNo(text) === "yes") {
      const known = vars[when.var_key];
      const ask = `Perfecto. Escríbeme tu número de DNI (8 dígitos)${known ? "" : " y el día y la hora que te convienen"}.`;
      return { then: "fallback", decision: { kind: "invalid", text: ask } };
    }
  }
  // "¿Tienen casas con cochera?" does answer "what are you looking for?"
  if (!settled && flow.aiAnswers && field !== "looking_for" && looksLikeQuestion(text)) {
    return { then: "question", decision };
  }
  return settle();
}

/**
 * An answer to a side question, then the step again. Buttons travel under
 * the answer itself, so their question isn't repeated; the consent question
 * is the exception, because its button accepts exactly that text.
 */
export function answerAndRepeat(
  node: NodeLike,
  answer: string,
  flow: { nodes: NodeLike[]; vars: Vars; properties: Property[] },
): OutgoingMessage[] {
  if (node.node_type === "collect_input") {
    const cfg = node.config as unknown as CollectInputNodeConfig;
    // The name step opens with the greeting; don't greet twice.
    const again = (cfg.save_to === "full_name" && cfg.invalid_text) || cfg.prompt_text;
    return [
      { kind: "text", text: answer },
      { kind: "text", text: interpolateVars(again, flow.vars) },
    ];
  }
  const step = renderNode(node, flow.vars, flow.properties);
  const [first] = step;
  if (
    step.length === 1 &&
    (first.kind === "buttons" || first.kind === "list") &&
    answer.length <= MAX_BODY &&
    !leadsToConsent(node, flow.nodes)
  ) {
    return [{ ...first, text: answer, header: undefined, footer: undefined }];
  }
  return [{ kind: "text", text: answer }, ...step];
}

const MAX_BODY = 1024;
const SECOND_RETRY =
  "No te entendí bien. Toca una de estas opciones o escribe «asesor» para hablar con una persona.";

function leadsToConsent(node: NodeLike, nodes: NodeLike[]): boolean {
  return optionsOf(node).some((option) => {
    const next = nodes.find((n) => n.node_key === option.next_node_key);
    return next?.node_type === "lead_action" && next.config.action === "save_consent";
  });
}

const NO_ANSWER = [
  "Ese dato no lo tengo confirmado y prefiero no inventarlo. Si escribes «asesor», te comunico con una persona que te lo responda.",
  "Tampoco tengo confirmado ese dato. Escribe «asesor» y te atiende una persona.",
];

/** A question with no answer on record. A reply with a visit time in it is not one. */
export function isUnanswered(plan: ReplyPlan, message: ParsedInbound): boolean {
  const patched = plan.then === "fallback" && plan.vars;
  return message.kind === "text" && !patched && looksLikeQuestion(message.text);
}

/** The step again after a reply nobody understood, in other words each time. */
export function renderRetry(
  node: NodeLike,
  attempt: number,
  flow: { nodes: NodeLike[]; vars: Vars; properties: Property[] },
  { invalidText, unanswered }: { invalidText?: string; unanswered?: boolean } = {},
): OutgoingMessage[] {
  if (unanswered) return answerAndRepeat(node, NO_ANSWER[attempt <= 1 ? 0 : 1], flow);
  if (node.node_type === "collect_input" && invalidText) {
    return [{ kind: "text", text: interpolateVars(invalidText, flow.vars) }];
  }
  const step = renderNode(node, flow.vars, flow.properties);
  const retry = node.config.retry_text;
  if (typeof retry !== "string" || !retry) return step;
  const text = attempt <= 1 ? interpolateVars(retry, flow.vars) : SECOND_RETRY;
  return step.map((m) => (m.kind === "buttons" || m.kind === "list" ? { ...m, text } : m));
}

/** Told to the AI, which doesn't see menus or photos in the history. */
export function sideQuestionFocus(vars: Vars): string {
  return [
    typeof vars.property_name === "string" && `el cliente está viendo "${vars.property_name}".`,
    "Después de tu respuesta sigue el paso en el que estaba, así que no hagas preguntas.",
  ]
    .filter(Boolean)
    .join(" ");
}

// ============================================================
// Messages
// ============================================================

export type OutgoingMessage =
  | { kind: "text"; text: string }
  | { kind: "buttons"; text: string; header?: string; footer?: string; options: { id: string; title: string }[] }
  | {
      kind: "list";
      text: string;
      header?: string;
      footer?: string;
      button_label: string;
      sections: { title?: string; rows: { id: string; title: string; description?: string }[] }[];
    }
  | {
      kind: "media";
      media: "image" | "video" | "document";
      link: string;
      caption?: string;
      filename?: string;
    };

const LIST_BUTTON_LABEL = "Ver opciones";

/** Where a listing node goes without waiting, or `null` when it has something to show. */
export function propertyMenuShortcut(
  cfg: PropertyMenuNodeConfig,
  vars: Vars,
  properties: Property[],
): { next: string; vars?: Vars; property_id?: string } | null {
  const offerable = properties.filter(isPropertyOfferable);
  // The one in the ad; with a single listing there is nothing to choose.
  const fromAd =
    offerable.find((p) => p.id === vars.ad_property_id) ?? (offerable.length === 1 ? offerable[0] : undefined);
  if (fromAd) {
    return {
      next: cfg.next_node_key,
      // Used once: coming back to this menu must offer the choice again.
      vars: { ad_property_id: null, property_id: fromAd.id, property_name: fromAd.name },
      property_id: fromAd.id,
    };
  }
  return offerable.length === 0 ? { next: cfg.none_next } : null;
}

/** The listing a `send_property` step may show, or `null` when it can't be offered. */
export function offeredProperty(vars: Vars, properties: Property[]): Property | null {
  const property = properties.find((p) => p.id === vars.property_id);
  return property && isPropertyOfferable(property) ? property : null;
}

/** What a node sends to the customer. Empty for nodes that say nothing. */
export function renderNode(
  node: NodeLike,
  vars: Vars,
  properties: Property[] = [],
): OutgoingMessage[] {
  switch (node.node_type) {
    case "send_message": {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      return [{ kind: "text", text: interpolateVars(cfg.text, vars) }];
    }
    case "collect_input": {
      const cfg = node.config as unknown as CollectInputNodeConfig;
      return [{ kind: "text", text: interpolateVars(cfg.prompt_text, vars) }];
    }
    case "send_media": {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      return [
        {
          kind: "media",
          media: cfg.media_type,
          link: cfg.media_url,
          caption: interpolateOptionalVars(cfg.caption, vars),
          filename: cfg.filename,
        },
      ];
    }
    case "send_buttons": {
      const cfg = node.config as unknown as SendButtonsNodeConfig;
      return [
        {
          kind: "buttons",
          text: interpolateVars(cfg.text, vars),
          header: interpolateOptionalVars(cfg.header_text, vars),
          footer: interpolateOptionalVars(cfg.footer_text, vars),
          options: cfg.buttons.map((b) => ({ id: b.reply_id, title: interpolateVars(b.title, vars) })),
        },
      ];
    }
    case "send_list": {
      const cfg = node.config as unknown as SendListNodeConfig;
      return [
        {
          kind: "list",
          text: interpolateVars(cfg.text, vars),
          header: interpolateOptionalVars(cfg.header_text, vars),
          footer: interpolateOptionalVars(cfg.footer_text, vars),
          button_label: interpolateVars(cfg.button_label, vars),
          sections: cfg.sections.map((s) => ({
            title: interpolateOptionalVars(s.title, vars),
            rows: s.rows.map((r) => ({
              id: r.reply_id,
              title: interpolateVars(r.title, vars),
              description: interpolateOptionalVars(r.description, vars),
            })),
          })),
        },
      ];
    }
    case "property_menu": {
      const cfg = node.config as unknown as PropertyMenuNodeConfig;
      const menu = buildPropertyMenu(
        properties.filter(isPropertyOfferable),
        cfg.other_label || DEFAULT_OTHER_LABEL,
      );
      const text = interpolateVars(cfg.text, vars);
      return menu.kind === "buttons"
        ? [{ kind: "buttons", text, options: menu.options }]
        : [{ kind: "list", text, button_label: LIST_BUTTON_LABEL, sections: [{ rows: menu.options }] }];
    }
    case "send_property": {
      const property = offeredProperty(vars, properties);
      if (!property) return [];
      const cfg = node.config as unknown as SendPropertyNodeConfig;
      return [
        { kind: "media", media: "image", link: property.photo_url!, caption: propertySummary(property) },
        ...(property.video_url
          ? [{ kind: "media" as const, media: "video" as const, link: property.video_url }]
          : []),
        {
          kind: "media",
          media: "document",
          link: property.pdf_url!,
          filename: `${property.name}.pdf`,
          caption: interpolateOptionalVars(cfg.pdf_caption, vars) || undefined,
        },
      ];
    }
    default:
      return [];
  }
}

/** The question whose button leads to a consent step: what the customer agreed to. */
export function consentQuestion(
  nodes: Iterable<NodeLike>,
  consentNodeKey: string,
  vars: Vars,
): string | null {
  for (const node of nodes) {
    if (node.node_type !== "send_buttons") continue;
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    if (cfg.buttons?.some((b) => b.next_node_key === consentNodeKey)) {
      return interpolateVars(cfg.text, vars);
    }
  }
  return null;
}

/** Whether a flow works with customers' records, and so needs them loaded. */
export function usesLeadData(nodes: Iterable<NodeLike>): boolean {
  for (const node of nodes) {
    if (["property_menu", "send_property", "lead_action"].includes(node.node_type)) return true;
    if (node.node_type === "collect_input" && (node.config.save_to || node.config.validation === "dni")) {
      return true;
    }
  }
  return false;
}
