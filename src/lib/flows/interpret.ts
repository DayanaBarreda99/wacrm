/**
 * The decisions of a conversation, with no database and no WhatsApp: what a
 * reply means at a given node, and what a node says. The runner acts on
 * them for real; the test chat only shows them.
 */

import { isValidDni, maskedDni } from "@/lib/assistant/dni";
import {
  DEFAULT_OTHER_LABEL,
  buildPropertyMenu,
  matchPropertyReply,
  propertySummary,
} from "@/lib/assistant/offers";
import {
  cleanName,
  isPlausibleName,
  looksLikeQuestion,
  matchTypedOption,
  mentionsSchedule,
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
    if (!isPlausibleName(name)) return { kind: "invalid", text: cfg.invalid_text };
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
          : matchTypedOption(message.text, optionsOf(node))?.next_node_key;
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

/**
 * What to do with a reply once interpreted. "What are you looking for?",
 * "which area?" and "what budget?" accept any words, so a question or a
 * request for a person has to be told apart from an answer there.
 */
export function routeReply(
  node: NodeLike,
  message: ParsedInbound,
  decision: ReplyDecision,
  flow: { customerFlow: boolean; aiAnswers: boolean },
): "advance" | "human" | "question" | "fallback" {
  const field =
    decision.kind === "advance" && decision.effect?.type === "save_lead" ? decision.effect.field : null;
  const openAnswer = field !== null && field !== "full_name";
  if (decision.kind === "advance" && !openAnswer) return "advance";
  if (message.kind === "text") {
    if (flow.customerFlow && wantsHuman(message.text)) return "human";
    // "¿Tienen casas con cochera?" does answer "what are you looking for?"
    if (flow.aiAnswers && field !== "looking_for" && looksLikeQuestion(message.text)) return "question";
  }
  return decision.kind === "advance" ? "advance" : "fallback";
}

/** The text that asks a `collect_input` step again after a side question. */
export function askAgainText(node: NodeLike): string {
  const cfg = node.config as unknown as CollectInputNodeConfig;
  // The name step opens with the greeting; don't greet twice.
  return (cfg.save_to === "full_name" && cfg.invalid_text) || cfg.prompt_text;
}

/** Told to the AI, which doesn't see menus or photos in the history. */
export function sideQuestionFocus(vars: Vars): string {
  return [
    typeof vars.property_name === "string" && `el cliente está viendo "${vars.property_name}".`,
    "Después de tu respuesta se le repetirá el paso en el que estaba, así que no hagas preguntas.",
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
  const fromAd = offerable.find((p) => p.id === vars.ad_property_id);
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
