/**
 * Flow runner.
 *
 * The single entry point `dispatchInboundToFlows` is called by the
 * WhatsApp webhook on every inbound message *for an account that has
 * opted into the Flows beta*. It decides whether the message belongs
 * to an active conversation flow (advance it) or matches the entry
 * trigger of an active flow (start a new run) — and reports back to
 * the webhook so the webhook knows whether to also fire automations.
 *
 * Architecture in a sentence: the runner walks the customer through
 * a DB-stored node graph, suspending only at nodes that need
 * customer input. Each tap or text reply wakes it back up.
 *
 * What lives here vs elsewhere:
 *   - Pure decision logic (which button matched, where to advance to,
 *     when to fallback) — here.
 *   - DB shape (table reads/writes) — here.
 *   - Meta API calls — `meta-send.ts` (engineSendInteractive*).
 *   - Policy resolution (reprompt vs handoff vs end) — `fallback.ts`.
 *   - Type definitions — `types.ts`.
 *
 * Concurrency model:
 *   - Idempotency on `meta_message_id`: the runner refuses to advance
 *     an active run twice for the same Meta message — protects against
 *     Meta's retries.
 *   - Optimistic UPDATE with `current_node_key` precondition: two
 *     simultaneous taps for the same run collide at the DB layer; the
 *     second is a no-op.
 *   - Partial unique index `idx_one_active_run_per_contact`: two
 *     simultaneous starts for the same contact collide; the second
 *     INSERT raises 23505 and the runner catches & exits.
 */

import { supabaseAdmin } from "./admin-client";
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendMedia,
  engineSendText,
} from "./meta-send";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import {
  consentQuestion,
  interpolateOptionalVars,
  interpolateVars,
  propertyMenuShortcut,
  renderNode,
  usesLeadData,
  type OutgoingMessage,
  type ReplyEffect,
  answerAndRepeat,
  fixedReply,
  isUnanswered,
  planReply,
  renderRetry,
  visitShortcut,
  sideQuestionFocus,
  type ReplyDecision,
  VOLUNTEERED_CONSENT,
  asksForDni,
  dniStep,
  goodbyeText,
  takeDni,
  type GivenDni,
} from "./interpret";
import { handOverToAdvisor } from "@/lib/assistant/handoff";
import {
  alertAdvisors,
  loadLead,
  raiseInterest,
  requestVisit,
  saveDni,
  saveDniWithConsent,
  saveLead,
} from "@/lib/assistant/leads";
import { loadProperties, matchAd } from "@/lib/assistant/offers";
import { loadAssistantSettings } from "@/lib/assistant/settings";
import { maskedDni } from "@/lib/assistant/dni";
import { isDniExpired } from "@/lib/assistant/lead-types";
import { asksIfBot, asksPrice, saysGoodbye, wantsVisit } from "@/lib/assistant/intent";
import { looksLikeQuestion, normalizeText } from "@/lib/assistant/text-match";
import { answerSideQuestion } from "@/lib/ai/side-question";
import { isPropertyOfferable } from "@/lib/properties";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import { removeContactTag } from "@/lib/contacts/tag-write";
import { checkRunTimeout, markRunTimedOut, type RunTimeoutCheck } from "./timeout";
import {
  type AnyMessageTriggerConfig,
  type CollectInputNodeConfig,
  type ConditionNodeConfig,
  type DispatchInboundInput,
  type DispatchInboundResult,
  type FlowNodeRow,
  type FlowRow,
  type FlowRunRow,
  type HandoffNodeConfig,
  type LeadActionNodeConfig,
  type ParsedInbound,
  type PropertyMenuNodeConfig,
  type SendButtonsNodeConfig,
  type SendListNodeConfig,
  type SendMediaNodeConfig,
  type SendMessageNodeConfig,
  type SendPropertyNodeConfig,
  type SetTagNodeConfig,
  type StartNodeConfig,
  type KeywordTriggerConfig,
  AUTO_ADVANCING_NODE_TYPES,
  MAX_NODES_PER_ADVANCE,
} from "./types";

export { matchReplyId } from "./interpret";

// ============================================================
// Pure helpers — extracted so engine.test.ts can exercise them
// without a Supabase / Meta mock.
// ============================================================

/**
 * Case-insensitive contains/exact match against a list of keywords.
 * Used by the trigger evaluator. Stable enough that the v3 builder
 * UI can preview matches by passing canned strings.
 */
export function matchesKeywordTrigger(
  text: string,
  cfg: KeywordTriggerConfig,
): boolean {
  if (!text || !cfg.keywords?.length) return false;
  const matchType = cfg.match_type ?? "contains";
  const haystack = cfg.case_sensitive ? text : text.toLowerCase();
  for (const raw of cfg.keywords) {
    if (!raw) continue;
    const needle = cfg.case_sensitive ? raw : raw.toLowerCase();
    if (matchType === "exact" ? haystack === needle : haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}

/**
 * The strings an inbound message offers to a flow's *entry* trigger.
 *
 * Typed text offers itself. A button / list tap offers two: the visible
 * title — what the customer would have typed had the button not been
 * there — and the stable reply_id, because the automation engine's
 * `interactive_reply` trigger routes on the id, so an author moving a
 * menu into a flow reaches for the same value.
 *
 * Matching the id does mean a keyword that happens to be a substring of
 * an id can fire (ids are author-controlled slugs, defaulting to
 * `btn_1`). That is the same substring semantic keyword triggers
 * already have for typed text, and the alternative — ignoring the id —
 * silently breaks the author who keyed on it.
 */
export function entryTriggerTexts(message: ParsedInbound): string[] {
  if (message.kind === "text") return [message.text];
  return [...new Set([message.reply_title, message.reply_id])].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
}

/** Nodes that advance to a next_node_key without waiting for input. */
export function isAutoAdvancing(node_type: string): boolean {
  return AUTO_ADVANCING_NODE_TYPES.has(node_type);
}

export type ActiveRunClosure =
  | { kind: "cancel"; reason: "flow_not_active" | "current_node_removed" }
  | { kind: "fail"; reason: "active_run_missing_current_node" }
  | { kind: "timeout"; check: RunTimeoutCheck };

export function closureForActiveRun(args: {
  run: Pick<FlowRunRow, "current_node_key" | "last_advanced_at">;
  flow: Pick<FlowRow, "status" | "fallback_policy"> | null;
  nodeKeys: ReadonlySet<string> | { has(key: string): boolean };
  now: Date;
}): ActiveRunClosure | null {
  if (!args.flow || args.flow.status !== "active") {
    return { kind: "cancel", reason: "flow_not_active" };
  }
  const check = checkRunTimeout(
    args.run.last_advanced_at,
    args.flow.fallback_policy,
    args.now,
  );
  if (check.timedOut) return { kind: "timeout", check };
  if (!args.run.current_node_key) {
    return { kind: "fail", reason: "active_run_missing_current_node" };
  }
  if (!args.nodeKeys.has(args.run.current_node_key)) {
    return { kind: "cancel", reason: "current_node_removed" };
  }
  return null;
}

/** Nodes that send a prompt and suspend awaiting a customer reply. */
export function isSuspending(node_type: string): boolean {
  return (
    node_type === "send_buttons" ||
    node_type === "send_list" ||
    node_type === "property_menu" ||
    node_type === "collect_input"
  );
}

/** Nodes that end the run. */
export function isTerminal(node_type: string): boolean {
  return node_type === "handoff" || node_type === "end";
}

/**
 * Evaluate a `condition` node's predicate against the current run
 * state. Exported pure for unit testing — the engine wraps it with a
 * DB lookup for `tag` / `contact_field` subjects.
 */
export function evaluateConditionPredicate(args: {
  operator: ConditionNodeConfig["operator"];
  /**
   * Resolved value of the subject. `undefined` means the subject is
   * absent (no var with that key / no such tag / contact field is
   * null). Pure function: caller does the DB lookup.
   */
  subjectValue: string | undefined;
  /** The configured comparison value, when applicable. */
  configValue: string | undefined;
}): boolean {
  switch (args.operator) {
    case "present":
      return args.subjectValue !== undefined && args.subjectValue !== "";
    case "absent":
      return args.subjectValue === undefined || args.subjectValue === "";
    case "equals":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue === (args.configValue ?? "");
    case "contains":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue.includes(args.configValue ?? "");
  }
}

// ============================================================
// DB I/O — wrapped in tiny helpers so the dispatch flow stays
// readable. Errors surface as thrown — the entry point catches.
// ============================================================

type AdminClient = ReturnType<typeof supabaseAdmin>;

async function loadActiveRunForContact(
  db: AdminClient,
  accountId: string,
  contactId: string,
): Promise<FlowRunRow | null> {
  // The partial unique index `idx_one_active_run_per_contact` was
  // rebuilt in migration 017 over `(account_id, contact_id)` — so
  // "two active runs for one contact in one account" is impossible
  // by design. But a future migration glitch or manual SQL could
  // create one, and .maybeSingle() throws on >1 row — which would
  // kill dispatch for that contact's webhook entirely. .limit(1) is
  // forgiving: pick the newest, let the cron sweep clean up the
  // stale one.
  const { data, error } = await db
    .from("flow_runs")
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("status", "active")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) {
    console.error("[flows] loadActiveRunForContact error:", error.message);
    return null;
  }
  const rows = (data as FlowRunRow[] | null) ?? [];
  return rows[0] ?? null;
}

async function loadFlow(
  db: AdminClient,
  flowId: string,
): Promise<FlowRow | null> {
  const { data, error } = await db
    .from("flows")
    .select("*")
    .eq("id", flowId)
    .maybeSingle();
  if (error) throw new Error(`loadFlow failed: ${error.message}`);
  return (data as FlowRow | null) ?? null;
}

/**
 * Load every node of a flow in one round trip and key them by
 * `node_key`. The advance loop is then in-memory — a 5-node
 * auto-advancing chain costs one SELECT, not five.
 */
async function loadAllNodes(
  db: AdminClient,
  flowId: string,
): Promise<Map<string, FlowNodeRow>> {
  const { data, error } = await db
    .from("flow_nodes")
    .select("*")
    .eq("flow_id", flowId);
  if (error) throw new Error(`loadAllNodes failed: ${error.message}`);
  const map = new Map<string, FlowNodeRow>();
  for (const row of (data ?? []) as FlowNodeRow[]) {
    map.set(row.node_key, row);
  }
  return map;
}

async function logEvent(
  db: AdminClient,
  flowRunId: string,
  event_type:
    | "started"
    | "node_entered"
    | "message_sent"
    | "reply_received"
    | "fallback_fired"
    | "handoff"
    | "timeout"
    | "error"
    | "completed",
  node_key: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await db.from("flow_run_events").insert({
    flow_run_id: flowRunId,
    event_type,
    node_key,
    payload,
  });
  if (error) {
    // Logging failure is non-fatal — surface but don't throw.
    console.error("[flows] logEvent error:", error.message);
  }
}

/**
 * Idempotency check — has a `reply_received` event with this Meta
 * message_id already been recorded for any of the contact's flow
 * runs? If yes, the inbound is a duplicate (Meta retry) and we
 * exit without re-advancing.
 *
 * Implementation note: scoped to runs belonging to this user/contact
 * so the lookup is cheap (the index on flow_run_events(flow_run_id,
 * event_type) plus the small set of runs per contact).
 */
async function isDuplicateInbound(
  db: AdminClient,
  accountId: string,
  contactId: string,
  metaMessageId: string,
): Promise<boolean> {
  // Fetch ALL run ids for this contact in this account (active +
  // historical). Bounded by how many flows the customer has been
  // through — small.
  const { data: runs } = await db
    .from("flow_runs")
    .select("id")
    .eq("account_id", accountId)
    .eq("contact_id", contactId);
  if (!runs?.length) return false;
  const runIds = runs.map((r) => (r as { id: string }).id);

  const { count } = await db
    .from("flow_run_events")
    .select("id", { count: "exact", head: true })
    .in("flow_run_id", runIds)
    .eq("event_type", "reply_received")
    .filter("payload->>meta_message_id", "eq", metaMessageId);
  return (count ?? 0) > 0;
}

/** Words that start over even inside the cooldown of an `any_message` flow. */
export const RESTART_WORDS = new Set(["hola", "menu", "inicio", "empezar"]);
const DEFAULT_COOLDOWN_HOURS = 24;

/** A person took this chat over: the bot stays quiet until it is resumed. */
async function isBotPaused(
  db: AdminClient,
  conversationId: string,
): Promise<{ paused: boolean; assigned: boolean }> {
  const { data, error } = await db
    .from("conversations")
    .select("ai_autoreply_disabled, assigned_agent_id")
    .eq("id", conversationId)
    .maybeSingle();
  if (error) throw new Error(`isBotPaused failed: ${error.message}`);
  const row = data as { ai_autoreply_disabled?: boolean; assigned_agent_id?: string | null } | null;
  return { paused: !!row?.ai_autoreply_disabled, assigned: !!row?.assigned_agent_id };
}

/** Whether this contact finished this flow too recently to greet them again. */
async function isCoolingDown(
  db: AdminClient,
  flow: FlowRow,
  contactId: string,
  message: ParsedInbound,
): Promise<boolean> {
  if (message.kind === "text" && RESTART_WORDS.has(normalizeText(message.text))) return false;
  const hours =
    (flow.trigger_config as AnyMessageTriggerConfig).cooldown_hours ?? DEFAULT_COOLDOWN_HOURS;
  const { data, error } = await db
    .from("flow_runs")
    .select("ended_at")
    .eq("account_id", flow.account_id)
    .eq("contact_id", contactId)
    .eq("flow_id", flow.id)
    .eq("status", "completed")
    .order("ended_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`isCoolingDown failed: ${error.message}`);
  const endedAt = (data as { ended_at: string | null }[] | null)?.[0]?.ended_at;
  if (!endedAt || Date.now() - Date.parse(endedAt) >= hours * 60 * 60 * 1000) return false;
  if (message.kind !== "text" || !wantsVisit(message.text)) return true;
  // Now they want a visit. With one already requested, an advisor is on it.
  const { data: open, error: visitsError } = await db
    .from("visits")
    .select("id")
    .eq("account_id", flow.account_id)
    .eq("contact_id", contactId)
    .in("status", ["pending", "confirmed"])
    .limit(1);
  if (visitsError) throw new Error(`isCoolingDown failed: ${visitsError.message}`);
  return !!open?.length;
}

/** "How much was it?" once the conversation is over still gets its answer. */
async function answerAfterRun(
  db: AdminClient,
  input: DispatchInboundInput,
): Promise<DispatchInboundResult | null> {
  const { accountId, contactId, conversationId, message } = input;
  if (message.kind !== "text") return null;
  if (![looksLikeQuestion, asksIfBot, asksPrice, saysGoodbye].some((asks) => asks(message.text))) return null;
  const { data: flows } = await db
    .from("flows")
    .select("id")
    .eq("account_id", accountId)
    .eq("status", "active")
    .eq("trigger_type", "any_message");
  const { data: runs } = await db
    .from("flow_runs")
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("status", "completed")
    .in("flow_id", ((flows ?? []) as { id: string }[]).map((f) => f.id))
    .order("ended_at", { ascending: false })
    .limit(1);
  const run = (runs as FlowRunRow[] | null)?.[0];
  const bot = await isBotPaused(db, conversationId);
  if (!run || bot.paused || bot.assigned) return null;
  const [properties, { settings }] = await Promise.all([
    loadProperties(db, accountId),
    loadAssistantSettings(db, accountId),
  ]);
  const text =
    fixedReply(message.text, run.vars, { properties, faqs: settings.faqs }) ??
    (saysGoodbye(message.text) ? goodbyeText(run.vars, { again: true }) : null);
  if (!text) return null;
  const done = { consumed: true, flow_run_id: run.id } as const;
  if (await isDuplicateInbound(db, accountId, contactId, message.meta_message_id)) {
    return { ...done, outcome: "duplicate_inbound_ignored" };
  }
  await logEvent(db, run.id, "reply_received", null, {
    meta_message_id: message.meta_message_id,
    reply_kind: "text",
  });
  await engineSendText({ accountId, userId: input.userId, conversationId, contactId, text });
  return { ...done, outcome: "fallback_fired" };
}

async function findEntryFlow(
  db: AdminClient,
  input: DispatchInboundInput & { isFirstInboundMessage: boolean },
): Promise<FlowRow | null> {
  const { accountId, message, isFirstInboundMessage: isFirstInbound } = input;
  // A tap used to be rejected outright here, on the reasoning that
  // interactive replies are responses to existing prompts. That holds
  // only while a prompt is outstanding — and this function runs solely
  // when the contact has NO active run, so there is nothing the tap
  // could be answering. What it actually blocked was issue #490: an
  // *automation* sends the buttons, the customer taps one, and the flow
  // whose keyword matches that button never starts. Retyping the label
  // by hand worked, which is the tell — same words, different envelope.
  const candidates = entryTriggerTexts(message);

  // Pull all active flows for this account. Active set is bounded
  // (the builder discourages double-trigger overlap; partial index
  // makes the lookup index-supported).
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", accountId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error || !flows) return null;

  const typed = flows as FlowRow[];
  if (typed.length === 0) return null;
  const bot = await isBotPaused(db, input.conversationId);
  if (bot.paused) return null;

  for (const flow of typed) {
    if (flow.trigger_type === "keyword") {
      const cfg = flow.trigger_config as KeywordTriggerConfig;
      if (candidates.some((text) => matchesKeywordTrigger(text, cfg))) {
        return flow;
      }
    } else if (flow.trigger_type === "first_inbound_message" && isFirstInbound) {
      // Also reachable by a tap now: a broadcast template with a
      // quick-reply button can genuinely be what prompts a contact's
      // first-ever inbound. The automations dispatcher has always
      // treated a tap that way (the webhook pushes
      // `first_inbound_message` regardless of envelope) — flows were
      // the inconsistent half.
      return flow;
    }
    // 'manual' triggers do not auto-start from inbound messages.
  }

  // The catch-all goes last, so a more specific flow always wins.
  const catchAll = typed.find((flow) => flow.trigger_type === "any_message");
  if (!catchAll || bot.assigned) return null;
  return (await isCoolingDown(db, catchAll, input.contactId, message)) ? null : catchAll;
}

// ============================================================
// Node executors — each handles ONE node type. send_buttons and
// send_list also persist `last_prompt_message_id` so the inbox
// thread can quote the prompt the customer is replying to.
// ============================================================

async function sendButtonsAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendButtonsNodeConfig;
  // Every customer-visible string is interpolated against run.vars —
  // same treatment send_message / collect_input already get (#553).
  // `reply_id` is deliberately NOT interpolated: it is the routing key
  // matchReplyId compares the tapped button against, so it must reach
  // Meta byte-for-byte as authored. Interpolation can push a title past
  // Meta's 20-char cap; meta-api's validator throws a descriptive error
  // and the caller logs it — we never truncate silently.
  const { whatsapp_message_id } = await engineSendInteractiveButtons({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    buttons: cfg.buttons.map((b) => ({
      id: b.reply_id,
      title: interpolateVars(b.title, run.vars),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_buttons",
    whatsapp_message_id,
  });
  // Look up our internal message id so we can stash it on the run.
  // Cheap — indexed on `messages.message_id`.
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function sendListAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendListNodeConfig;
  // See sendButtonsAndSuspend — interpolate every visible string,
  // never the row `reply_id`.
  const { whatsapp_message_id } = await engineSendInteractiveList({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    buttonLabel: interpolateVars(cfg.button_label, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    sections: cfg.sections.map((s) => ({
      title: interpolateOptionalVars(s.title, run.vars),
      rows: s.rows.map((r) => ({
        id: r.reply_id,
        title: interpolateVars(r.title, run.vars),
        description: interpolateOptionalVars(r.description, run.vars),
      })),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_list",
    whatsapp_message_id,
  });
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function executeHandoff(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as unknown as HandoffNodeConfig;
  await logEvent(db, run.id, "handoff", node.node_key, {
    note: cfg.note ?? null,
    assigned_to: cfg.assign_to ?? null,
  });
  await endRun(db, run.id, "handed_off", "handoff_node");
  await handOver(run, {
    db,
    note: cfg.note ? interpolateVars(cfg.note, run.vars) : null,
    assignTo: cfg.assign_to,
    notifyCustomer: !!cfg.notify_customer,
  });
}

async function handOver(
  run: FlowRunRow,
  args: { db: AdminClient; note?: string | null; assignTo?: string; notifyCustomer: boolean },
): Promise<void> {
  if (!run.conversation_id || !run.contact_id) return;
  await handOverToAdvisor(args.db, {
    accountId: run.account_id,
    userId: run.user_id,
    contactId: run.contact_id,
    conversationId: run.conversation_id,
    note: args.note,
    assignTo: args.assignTo,
    notifyCustomer: args.notifyCustomer,
  });
}

/** A step broke. End the run and give the customer to a person, not to silence. */
async function failToAdvisor(
  db: AdminClient,
  run: FlowRunRow,
  nodeKey: string,
  reason: string,
  err: unknown,
): Promise<{ outcome: "handed_off" }> {
  await logEvent(db, run.id, "error", nodeKey, {
    reason,
    detail: err instanceof Error ? err.message : String(err),
  });
  await endRun(db, run.id, "failed", reason);
  await handOver(run, { db, notifyCustomer: true });
  return { outcome: "handed_off" };
}

async function setVars(
  db: AdminClient,
  run: FlowRunRow,
  patch: Record<string, unknown>,
): Promise<void> {
  const vars = { ...run.vars, ...patch };
  const { error } = await db.from("flow_runs").update({ vars }).eq("id", run.id);
  if (error) throw new Error(`setVars failed: ${error.message}`);
  run.vars = vars;
}

async function deliver(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
  message: OutgoingMessage,
  aiGenerated?: boolean,
): Promise<void> {
  const base = {
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
  };
  const send = () => {
    switch (message.kind) {
      case "text":
        return engineSendText({ ...base, text: message.text, ...(aiGenerated ? { aiGenerated } : {}) });
      case "media":
        return engineSendMedia({
          ...base,
          kind: message.media,
          link: message.link,
          caption: message.caption,
          filename: message.filename,
        });
      case "buttons":
        return engineSendInteractiveButtons({
          ...base,
          bodyText: message.text,
          headerText: message.header,
          footerText: message.footer,
          buttons: message.options.map(({ id, title }) => ({ id, title })),
        });
      case "list":
        return engineSendInteractiveList({
          ...base,
          bodyText: message.text,
          headerText: message.header,
          footerText: message.footer,
          buttonLabel: message.button_label,
          sections: message.sections,
        });
    }
  };
  const { whatsapp_message_id } = await send();
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: node.node_type,
    whatsapp_message_id,
  });
}

function leadRef(run: FlowRunRow) {
  return { accountId: run.account_id, contactId: run.contact_id! };
}

async function runLeadAction(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
  nodes: Map<string, FlowNodeRow>,
): Promise<void> {
  const cfg = node.config as unknown as LeadActionNodeConfig;
  const propertyId = (run.vars.property_id as string | undefined) ?? null;
  switch (cfg.action) {
    case "mark_interested":
      return raiseInterest(db, leadRef(run), "interested", { property_id: propertyId });
    case "save_consent": {
      const question = consentQuestion(nodes.values(), node.node_key, run.vars);
      if (!question) throw new Error("no question leads to this consent step");
      return saveLead(db, leadRef(run), {
        consent_at: new Date().toISOString(),
        consent_text: question,
      });
    }
    case "request_visit": {
      const requestedText = run.vars[cfg.time_var || "visit_time"];
      if (typeof requestedText !== "string" || !requestedText) throw new Error("no visit time");
      const conversationId = run.conversation_id;
      await requestVisit(db, {
        ...leadRef(run),
        conversationId,
        flowRunId: run.id,
        propertyId,
        requestedText,
      });
      return alertAdvisors(db, { ...leadRef(run), conversationId, type: "visit_requested" });
    }
    default:
      throw new Error(`unknown lead action: ${String(cfg.action)}`);
  }
}

async function applyReplyEffect(
  db: AdminClient,
  run: FlowRunRow,
  effect: ReplyEffect,
): Promise<void> {
  switch (effect.type) {
    case "save_lead":
      return saveLead(db, leadRef(run), { [effect.field]: effect.value });
    case "save_dni":
      return saveDni(db, leadRef(run), effect.dni);
    case "choose_property":
      return saveLead(db, leadRef(run), { property_id: effect.property_id });
  }
}

/**
 * Resolve a condition node's subject value from DB / run state, then
 * call the pure `evaluateConditionPredicate`. Splits out so the
 * predicate itself stays unit-testable without a Supabase mock.
 *
 * Subject sources:
 *   - `var` → `flow_runs.vars[subject_key]` (captured by collect_input
 *     or http_fetch in v2).
 *   - `tag` → present iff `contact_tags(contact_id, tag_id)` exists.
 *     `subject_key` IS the tag UUID; the SELECT returns 1 row or 0.
 *   - `contact_field` → one of name/email/phone/company on `contacts`.
 */
async function evaluateConditionNode(
  db: AdminClient,
  run: FlowRunRow,
  cfg: ConditionNodeConfig,
): Promise<boolean> {
  let subjectValue: string | undefined;
  if (cfg.subject === "var") {
    const v = run.vars[cfg.subject_key];
    subjectValue = typeof v === "string" ? v : v === undefined ? undefined : String(v);
  } else if (cfg.subject === "tag") {
    const { count } = await db
      .from("contact_tags")
      .select("contact_id", { count: "exact", head: true })
      .eq("contact_id", run.contact_id!)
      .eq("tag_id", cfg.subject_key);
    // For tags, "present" really is the only meaningful test — the
    // `present`/`absent` operators are the natural fit. equals/contains
    // against a tag UUID would still work mechanically (compare its
    // existence to the value).
    subjectValue = (count ?? 0) > 0 ? cfg.subject_key : undefined;
  } else {
    const ALLOWED = ["name", "email", "phone", "company"] as const;
    type AllowedField = (typeof ALLOWED)[number];
    if (!ALLOWED.includes(cfg.subject_key as AllowedField)) {
      throw new Error(`unsupported contact_field: ${cfg.subject_key}`);
    }
    const { data } = await db
      .from("contacts")
      .select(cfg.subject_key)
      .eq("id", run.contact_id!)
      .maybeSingle();
    const raw = (data as Record<string, unknown> | null)?.[cfg.subject_key];
    subjectValue = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  }
  return evaluateConditionPredicate({
    operator: cfg.operator,
    subjectValue,
    configValue: cfg.value,
  });
}

async function endRun(
  db: AdminClient,
  runId: string,
  status: "completed" | "handed_off" | "paused_by_agent" | "cancelled" | "failed",
  reason: string,
): Promise<void> {
  await db
    .from("flow_runs")
    .update({
      status,
      ended_at: new Date().toISOString(),
      end_reason: reason,
    })
    .eq("id", runId)
    .eq("status", "active");
}

// ============================================================
// The synchronous advance loop. Walks through auto-advance nodes
// until it hits one that suspends (send_buttons/send_list) or
// terminates (handoff/end). Each suspending node persists the
// new current_node_key before returning.
// ============================================================

async function advanceFromNodeKey(
  db: AdminClient,
  run: FlowRunRow,
  startNodeKey: string,
  nodes: Map<string, FlowNodeRow>,
): Promise<{ outcome: "advanced" | "completed" | "handed_off" }> {
  let currentKey: string | null = startNodeKey;
  for (let safety = 0; safety < MAX_NODES_PER_ADVANCE; safety += 1) {
    if (!currentKey) {
      await logEvent(db, run.id, "error", null, {
        reason: "next_node_key was null mid-advance",
      });
      await endRun(db, run.id, "failed", "missing_next_node");
      return { outcome: "completed" };
    }
    const node: FlowNodeRow | null = nodes.get(currentKey) ?? null;
    if (!node) {
      await logEvent(db, run.id, "error", currentKey, {
        reason: "node_not_found",
      });
      await endRun(db, run.id, "failed", "node_not_found");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "node_entered", node.node_key, {
      node_type: node.node_type,
    });

    if (node.node_type === "start") {
      currentKey = (node.config as unknown as StartNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "send_message") {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_message",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_text_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_text_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_media") {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendMedia({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          kind: cfg.media_type,
          link: cfg.media_url,
          caption: cfg.caption
            ? interpolateVars(cfg.caption, run.vars)
            : undefined,
          filename: cfg.filename,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_media",
          media_type: cfg.media_type,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_media_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_media_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "collect_input") {
      // Send the prompt and suspend. Customer's next TEXT reply will
      // wake us up via handleReplyForActiveRun's collect_input branch.
      const cfg = node.config as unknown as CollectInputNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "collect_input",
          whatsapp_message_id,
        });
        const { data: msg } = await db
          .from("messages")
          .select("id")
          .eq("message_id", whatsapp_message_id)
          .maybeSingle();
        await db
          .from("flow_runs")
          .update({
            last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
          })
          .eq("id", run.id);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_input_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "collect_input_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "condition") {
      const cfg = node.config as unknown as ConditionNodeConfig;
      let branch: "true" | "false";
      try {
        branch = (await evaluateConditionNode(db, run, cfg))
          ? "true"
          : "false";
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "condition_evaluation_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "condition_evaluation_failed");
        return { outcome: "completed" };
      }
      currentKey =
        branch === "true" ? cfg.true_next : cfg.false_next;
      await logEvent(db, run.id, "node_entered", node.node_key, {
        condition_result: branch,
        advancing_to: currentKey,
      });
      continue;
    }
    if (node.node_type === "set_tag") {
      const cfg = node.config as unknown as SetTagNodeConfig;
      try {
        if (cfg.mode === "add") {
          await addContactTagAndDispatch({
            db,
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
            context: {
              conversation_id: run.conversation_id ?? undefined,
              vars: run.vars,
            },
          });
        } else {
          await removeContactTag(db, {
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
          });
        }
      } catch (err) {
        // Non-fatal — log + advance. A tag-write failure shouldn't
        // strand the customer mid-flow.
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "set_tag_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    const shortcut = visitShortcut(node, run.vars, [...nodes.values()]);
    if (shortcut) {
      if (Object.keys(shortcut.vars).length > 0) await setVars(db, run, shortcut.vars);
      currentKey = shortcut.next;
      continue;
    }
    if (node.node_type === "send_buttons") {
      // Same failure contract as send_message / send_media /
      // collect_input above: log + fail the run. Previously an
      // exception here (Meta error, or meta-api's length validation —
      // now reachable via interpolation, see sendButtonsAndSuspend)
      // escaped to dispatchInboundToFlows' catch, which only
      // console.error'd and left the run active + stuck on the prior
      // node with nothing in flow_run_events.
      try {
        await sendButtonsAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_buttons_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_buttons_failed");
        return { outcome: "completed" };
      }
      // Persist the new current_node_key via optimistic UPDATE.
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_list") {
      try {
        await sendListAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_list_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_list_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "property_menu") {
      const cfg = node.config as unknown as PropertyMenuNodeConfig;
      try {
        const properties = await loadProperties(db, run.account_id);
        const shortcut = propertyMenuShortcut(cfg, run.vars, properties);
        if (shortcut) {
          if (shortcut.vars) await setVars(db, run, shortcut.vars);
          if (shortcut.property_id) {
            await saveLead(db, leadRef(run), { property_id: shortcut.property_id });
          }
          currentKey = shortcut.next;
          continue;
        }
        for (const message of renderNode(node, run.vars, properties)) {
          await deliver(db, run, node, message);
        }
      } catch (err) {
        return failToAdvisor(db, run, node.node_key, "property_menu_failed", err);
      }
      await advanceCurrentNodeKey(db, run.id, run.current_node_key, node.node_key);
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_property") {
      const cfg = node.config as unknown as SendPropertyNodeConfig;
      try {
        const messages = renderNode(node, run.vars, await loadProperties(db, run.account_id));
        for (const message of messages) await deliver(db, run, node, message);
        currentKey = messages.length > 0 ? cfg.next_node_key : cfg.unavailable_next;
      } catch (err) {
        return failToAdvisor(db, run, node.node_key, "send_property_failed", err);
      }
      continue;
    }
    if (node.node_type === "lead_action") {
      try {
        await runLeadAction(db, run, node, nodes);
      } catch (err) {
        return failToAdvisor(db, run, node.node_key, "lead_action_failed", err);
      }
      currentKey = (node.config as unknown as LeadActionNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "handoff") {
      await executeHandoff(db, run, node);
      return { outcome: "handed_off" };
    }
    if (node.node_type === "end") {
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "end_node");
      return { outcome: "completed" };
    }
    // Unknown node type — shouldn't happen given the CHECK constraint.
    await logEvent(db, run.id, "error", node.node_key, {
      reason: `unknown_node_type:${node.node_type}`,
    });
    await endRun(db, run.id, "failed", "unknown_node_type");
    return { outcome: "completed" };
  }
  // Safety break — log + fail.
  await logEvent(db, run.id, "error", currentKey, {
    reason: "advance_loop_safety_break",
  });
  await endRun(db, run.id, "failed", "advance_loop_overflow");
  return { outcome: "completed" };
}

/**
 * Optimistic UPDATE — only advance current_node_key when it matches
 * the value we read at the top of dispatch. If another webhook beat
 * us, the row's pointer has already moved and our UPDATE returns
 * zero rows; we treat that as a no-op and let the other run continue.
 */
async function advanceCurrentNodeKey(
  db: AdminClient,
  runId: string,
  expectedOldKey: string | null,
  newKey: string,
): Promise<boolean> {
  // PostgREST: when expectedOldKey is null we can't `.eq` (would match
  // any row); use `.is('current_node_key', null)` instead.
  let q = db
    .from("flow_runs")
    .update({
      current_node_key: newKey,
      last_advanced_at: new Date().toISOString(),
    })
    .eq("id", runId)
    .eq("status", "active");
  if (expectedOldKey === null) {
    q = q.is("current_node_key", null);
  } else {
    q = q.eq("current_node_key", expectedOldKey);
  }
  const { data, error } = await q.select("id");
  if (error) {
    console.error("[flows] advanceCurrentNodeKey error:", error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

async function claimReplyTransition(
  db: AdminClient,
  run: FlowRunRow,
  nextNodeKey: string,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  const { data, error } = await db
    .from("flow_runs")
    .update({
      ...extra,
      current_node_key: nextNodeKey,
      transition_seq: nextSeq,
      reprompt_count: 0,
      last_advanced_at: new Date().toISOString(),
    })
    .eq("id", run.id)
    .eq("status", "active")
    .eq("current_node_key", fromKey)
    .eq("transition_seq", run.transition_seq ?? 0)
    .select("id");
  if (error) {
    console.error("[flows] claimReplyTransition error:", error.message);
    return false;
  }
  if (!Array.isArray(data) || data.length !== 1) return false;
  run.current_node_key = nextNodeKey;
  run.transition_seq = nextSeq;
  run.reprompt_count = 0;
  return true;
}

async function closeActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  closure: ActiveRunClosure,
  now: Date,
): Promise<void> {
  if (closure.kind === "timeout") {
    await markRunTimedOut(db, run.id, closure.check, "timed_out_on_reply", now);
    return;
  }
  await endRun(
    db,
    run.id,
    closure.kind === "cancel" ? "cancelled" : "failed",
    closure.reason,
  );
}

// ============================================================
// Public entry point — the webhook calls this on every inbound.
// ============================================================

export async function dispatchInboundToFlows(
  input: DispatchInboundInput & { isFirstInboundMessage: boolean },
): Promise<DispatchInboundResult> {
  const db = supabaseAdmin();
  let ownedRunId: string | null = null;
  try {
    const activeRun = await loadActiveRunForContact(
      db,
      input.accountId,
      input.contactId,
    );

    // Idempotency — only matters if there's already a run for this
    // contact. For new runs, the partial unique index catches duplicate
    // starts at INSERT time.
    if (activeRun) {
      ownedRunId = activeRun.id;
      const dupe = await isDuplicateInbound(
        db,
        input.accountId,
        input.contactId,
        input.message.meta_message_id,
      );
      if (dupe) {
        return {
          consumed: true,
          flow_run_id: activeRun.id,
          outcome: "duplicate_inbound_ignored",
        };
      }
      // One SELECT for the whole flow's nodes — advance loop is now
      // in-memory. See loadAllNodes.
      const [runFlow, nodes] = await Promise.all([
        loadFlow(db, activeRun.flow_id),
        loadAllNodes(db, activeRun.flow_id),
      ]);
      const now = new Date();
      const closure = closureForActiveRun({
        run: activeRun,
        flow: runFlow,
        nodeKeys: nodes,
        now,
      });
      if (!closure) {
        // Someone took the chat over without writing yet: stop here too.
        const bot = await isBotPaused(db, input.conversationId);
        if (bot.paused || (bot.assigned && runFlow!.trigger_type === "any_message")) {
          await endRun(db, activeRun.id, "paused_by_agent", "taken_over");
          return { consumed: false, flow_run_id: activeRun.id, outcome: "no_match" };
        }
        return handleReplyForActiveRun(
          db,
          activeRun,
          runFlow!,
          input.message,
          nodes,
        );
      }
      await closeActiveRun(db, activeRun, closure, now);
      ownedRunId = null;
    }

    // No active run → look for a flow whose entry trigger matches.
    const flow = await findEntryFlow(db, input);
    if (!flow || !flow.entry_node_id) {
      return (await answerAfterRun(db, input)) ?? { consumed: false, outcome: "no_match" };
    }
    const nodes = await loadAllNodes(db, flow.id);
    return startNewRun(db, flow, input, nodes);
  } catch (err) {
    console.error(
      "[flows] dispatchInboundToFlows threw:",
      err instanceof Error ? err.message : err,
    );
    if (ownedRunId) {
      return { consumed: true, flow_run_id: ownedRunId, outcome: "run_error" };
    }
    return { consumed: false, outcome: "no_match" };
  }
}

async function handleReplyForActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  flow: FlowRow,
  inbound: ParsedInbound,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  // Note: we intentionally do NOT persist the raw customer text. A
  // `collect_input` prompt that asks "what's your card number?" would
  // otherwise leave the PAN sitting in flow_run_events.payload forever,
  // visible to anyone with access to the runs viewer or the events
  // table. Length is enough for "did they actually reply?" debugging;
  // for the captured value itself, the `node_entered` event already
  // records `captured_key` + `captured_length` after the var is stored.
  await logEvent(db, run.id, "reply_received", run.current_node_key, {
    meta_message_id: inbound.meta_message_id,
    reply_kind: inbound.kind,
    reply_id: inbound.kind === "interactive_reply" ? inbound.reply_id : null,
    text_length: inbound.kind === "text" ? inbound.text.length : null,
  });

  const currentNode = nodes.get(run.current_node_key!)!;

  const customerFlow = usesLeadData(nodes.values());
  const [properties, faqs] = customerFlow
    ? await Promise.all([
        loadProperties(db, run.account_id),
        loadAssistantSettings(db, run.account_id).then((r) => r.settings.faqs),
      ])
    : [[], []];
  const policy = resolveFallbackPolicy(flow.fallback_policy);
  const allNodes = [...nodes.values()];
  const context = () => ({ nodes: allNodes, vars: run.vars, properties });
  const given = takeDni(currentNode, inbound, allNodes, run.vars);
  if (given) {
    try {
      await keepGivenDni(db, leadRef(run), given);
      await setVars(db, run, given.vars);
    } catch (err) {
      const failed = await failToAdvisor(db, run, currentNode.node_key, "save_answer_failed", err);
      return { consumed: true, flow_run_id: run.id, outcome: failed.outcome };
    }
  }
  const message = given?.rest ?? inbound;
  const plan = planReply(currentNode, message, {
    ...context(),
    faqs,
    customerFlow,
    aiAnswers: !!policy.ai_answers,
    gaveDni: !!given,
  });
  // Claiming the step makes a repeated delivery harmless.
  const sameStep = () => claimFallbackTransition(db, run, { reprompt_count: run.reprompt_count });
  const send = async (messages: OutgoingMessage[], aiGenerated = false) => {
    try {
      for (const [i, prompt] of messages.entries()) {
        await deliver(db, run, currentNode, prompt, aiGenerated && i === 0);
      }
    } catch (err) {
      await logEvent(db, run.id, "error", currentNode.node_key, {
        reason: "reprompt_send_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const advance = async (
    decision: Extract<ReplyDecision, { kind: "advance" }>,
    say?: string,
  ): Promise<DispatchInboundResult> => {
    const vars = decision.vars ? { ...run.vars, ...decision.vars } : run.vars;
    if (!(await claimReplyTransition(db, run, decision.next, decision.vars ? { vars } : {}))) {
      return lostReplyRace(db, run, currentNode.node_key);
    }
    run.vars = vars;
    if (decision.captured) {
      await logEvent(db, run.id, "node_entered", currentNode.node_key, {
        captured_key: decision.captured,
        captured_length: String(vars[decision.captured]).length,
      });
    }
    if (decision.effect) {
      try {
        await applyReplyEffect(db, run, decision.effect);
      } catch (err) {
        const failed = await failToAdvisor(db, run, currentNode.node_key, "save_answer_failed", err);
        return { consumed: true, flow_run_id: run.id, outcome: failed.outcome };
      }
    }
    if (say) await send([{ kind: "text", text: say }]);
    const { outcome } = await advanceFromNodeKey(db, run, decision.next, nodes);
    return { consumed: true, flow_run_id: run.id, outcome };
  };
  if (plan.then === "advance") return advance(plan.decision, plan.say);

  const giveToPerson = async (reason: string): Promise<DispatchInboundResult> => {
    const claimed = await claimFallbackTransition(db, run, {
      reprompt_count: run.reprompt_count,
      status: "handed_off",
      ended_at: new Date().toISOString(),
      end_reason: reason,
    });
    if (!claimed) return lostReplyRace(db, run, currentNode.node_key);
    await logEvent(db, run.id, "handoff", currentNode.node_key, { reason });
    await handOver(run, { db, notifyCustomer: true });
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  };

  // Asking for a person works at every step of a customer flow.
  if (plan.then === "human") return giveToPerson("asked_for_person");

  if (plan.then === "goodbye") {
    const claimed = await claimFallbackTransition(db, run, {
      reprompt_count: run.reprompt_count,
      status: "completed",
      ended_at: new Date().toISOString(),
      end_reason: "client_goodbye",
    });
    if (!claimed) return lostReplyRace(db, run, currentNode.node_key);
    await logEvent(db, run.id, "completed", currentNode.node_key, { reason: "client_goodbye" });
    await send([{ kind: "text", text: plan.say }]);
    return { consumed: true, flow_run_id: run.id, outcome: "completed" };
  }

  if (plan.then === "answer") {
    if (!(await sameStep())) return lostReplyRace(db, run, currentNode.node_key);
    await send(answerAndRepeat(currentNode, plan.say, context()));
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }

  const { decision } = plan;
  if (plan.then === "question") {
    // Claimed before and after the AI thinks, so it doesn't answer a step
    // the customer already left.
    if (!(await sameStep())) return lostReplyRace(db, run, currentNode.node_key);
    const answer = await answerSideQuestion(db, {
      accountId: run.account_id,
      conversationId: run.conversation_id!,
      focus: sideQuestionFocus(run.vars),
    });
    if (answer.kind !== "off") {
      if ((await isBotPaused(db, run.conversation_id!)).paused) {
        await endRun(db, run.id, "paused_by_agent", "taken_over");
        return { consumed: true, flow_run_id: run.id, outcome: "no_match" };
      }
      if (answer.kind === "handoff") return giveToPerson("ai_handoff");
      if (!(await sameStep())) return lostReplyRace(db, run, currentNode.node_key);
      await send(answerAndRepeat(currentNode, answer.text, context()), true);
      return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
    }
    // No AI: an open question like "which area?" takes the words as given.
    if (decision.kind === "advance") return advance(decision);
  }

  // No match → fallback. Apply the policy.
  if (plan.then === "fallback" && plan.vars) await setVars(db, run, plan.vars);
  const newReprompts = run.reprompt_count + 1;
  const action = decideFallback({ policy, reprompt_count: newReprompts });
  if (action.type === "ignore") {
    await logEvent(db, run.id, "fallback_fired", run.current_node_key, {
      action: action.type,
      reprompt_count: newReprompts,
    });
    // Don't consume — let automations have a shot at it.
    return { consumed: false, flow_run_id: run.id, outcome: "no_match" };
  }

  const fallbackClaim: Record<string, unknown> =
    action.type === "reprompt"
      ? { reprompt_count: newReprompts }
      : {
          reprompt_count: newReprompts,
          status: action.type === "handoff" ? "handed_off" : "completed",
          ended_at: new Date().toISOString(),
          end_reason:
            action.type === "handoff"
              ? "fallback_exhausted"
              : "fallback_exhausted_end",
        };
  if (!(await claimFallbackTransition(db, run, fallbackClaim))) {
    return lostReplyRace(db, run, currentNode.node_key);
  }
  await logEvent(db, run.id, "fallback_fired", currentNode.node_key, {
    action: action.type,
    reprompt_count: newReprompts,
  });
  if (action.type === "reprompt") {
    // Same node, no current_node_key change. A send failure is logged but
    // does not end the run: the customer still has the original prompt on
    // screen and can retry.
    await send(
      renderRetry(
        currentNode,
        newReprompts,
        context(),
        {
          invalidText: decision.kind === "invalid" ? decision.text : undefined,
          unanswered: customerFlow && isUnanswered(plan, message),
        },
      ),
    );
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }
  if (action.type === "handoff") {
    await logEvent(db, run.id, "handoff", run.current_node_key, {
      reason: "fallback_exhausted",
    });
    await handOver(run, { db, notifyCustomer: true });
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  return { consumed: true, flow_run_id: run.id, outcome: "completed" };
}

async function claimFallbackTransition(
  db: AdminClient,
  run: FlowRunRow,
  update: Record<string, unknown>,
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  const { data, error } = await db
    .from("flow_runs")
    .update({ ...update, transition_seq: nextSeq })
    .eq("id", run.id)
    .eq("status", "active")
    .eq("current_node_key", fromKey)
    .eq("transition_seq", run.transition_seq ?? 0)
    .select("id");
  if (error) {
    console.error("[flows] claimFallbackTransition error:", error.message);
    return false;
  }
  if (!Array.isArray(data) || data.length !== 1) return false;
  run.transition_seq = nextSeq;
  run.reprompt_count = update.reprompt_count as number;
  return true;
}

async function lostReplyRace(
  db: AdminClient,
  run: FlowRunRow,
  nodeKey: string,
): Promise<DispatchInboundResult> {
  await logEvent(db, run.id, "error", nodeKey, {
    reason: "lost_race_during_reply",
  });
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: "duplicate_inbound_ignored",
  };
}

function keepGivenDni(db: AdminClient, ref: ReturnType<typeof leadRef>, given: GivenDni): Promise<void> {
  return saveDniWithConsent(db, ref, given.dni, {
    question: given.question,
    fallbackText: VOLUNTEERED_CONSENT,
  });
}

/** What the bot already knows when a conversation starts. */
async function startingVars(
  db: AdminClient,
  input: DispatchInboundInput,
  nodes: FlowNodeRow[],
): Promise<Record<string, unknown>> {
  const ref = { accountId: input.accountId, contactId: input.contactId };
  const [{ settings }, lead, properties] = await Promise.all([
    loadAssistantSettings(db, input.accountId),
    loadLead(db, ref),
    input.ad ? loadProperties(db, input.accountId) : [],
  ]);
  let dni: Record<string, unknown> = {};
  const given = takeDni(null, input.message, nodes, {});
  if (given) {
    try {
      await keepGivenDni(db, ref, given);
      dni = given.vars;
    } catch (err) {
      // It will be asked for when they book.
      console.error("[flows] saving the DNI failed:", err instanceof Error ? err.message : err);
    }
  } else if (lead?.dni_last4 && lead.consent_at && lead.dni_saved_at && !isDniExpired(lead, [])) {
    const step = dniStep(nodes);
    if (step) dni = { [String(step.config.var_key)]: maskedDni(lead.dni_last4) };
  }
  const fromAd = matchAd(input.ad, properties.filter(isPropertyOfferable));
  return {
    assistant_name: settings.assistant_name,
    ...(lead?.full_name ? { name: lead.full_name, returning: true } : {}),
    ...(input.message.kind === "text" && wantsVisit(input.message.text) ? { visit_intent: true } : {}),
    ...(fromAd ? { ad_property_id: fromAd.id } : {}),
    ...dni,
  };
}

/**
 * Whether the contact is right now being asked for their ID number, so the
 * webhook hides it before anything is stored. Unsure counts as yes.
 */
export async function isAwaitingDni(accountId: string, contactId: string): Promise<boolean> {
  const db = supabaseAdmin();
  const { data: runs, error } = await db
    .from("flow_runs")
    .select("flow_id, current_node_key")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("status", "active")
    .limit(1);
  if (error) return true;
  const run = (runs as Pick<FlowRunRow, "flow_id" | "current_node_key">[] | null)?.[0];
  if (!run?.current_node_key) return false;
  try {
    const nodes = await loadAllNodes(db, run.flow_id);
    const node = nodes.get(run.current_node_key);
    return !!node && asksForDni(node, [...nodes.values()]);
  } catch {
    return true;
  }
}

async function startNewRun(
  db: AdminClient,
  flow: FlowRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  // INSERT — partial unique index `idx_one_active_run_per_contact`
  // catches concurrent inserts with 23505. We catch and return as
  // consumed:true (the parallel webhook handles it).
  const { data: inserted, error: insErr } = await db
    .from("flow_runs")
    .insert({
      flow_id: flow.id,
      // Tenancy: NOT NULL post-017. The partial unique index
      // `idx_one_active_run_per_contact` is over (account_id,
      // contact_id) WHERE status='active', so two accounts sharing
      // a contact phone number each run their own flows independently.
      account_id: flow.account_id,
      // Audit: preserves the flow's author on the run row for log
      // attribution.
      user_id: flow.user_id,
      contact_id: input.contactId,
      conversation_id: input.conversationId,
      status: "active",
      current_node_key: flow.entry_node_id,
      vars: usesLeadData(nodes.values()) ? await startingVars(db, input, [...nodes.values()]) : {},
    })
    .select("*")
    .maybeSingle();
  if (insErr) {
    // 23505 = unique_violation → another webhook is starting the run.
    const msg = insErr.message ?? "";
    if (msg.includes("23505") || msg.includes("duplicate key")) {
      return { consumed: true, outcome: "duplicate_inbound_ignored" };
    }
    console.error("[flows] startNewRun insert error:", insErr.message);
    return { consumed: false, outcome: "no_match" };
  }
  const run = inserted as FlowRunRow;
  await logEvent(db, run.id, "started", flow.entry_node_id, {
    flow_id: flow.id,
    trigger_type: flow.trigger_type,
    meta_message_id: input.message.meta_message_id,
  });
  // Bump the flow's execution counter — used by the builder UI to
  // surface "X runs since activation" on the flow card.
  //
  // Atomic RPC (migration 012) rather than read-modify-write: two
  // concurrent webhooks starting runs for different contacts on the
  // same flow would otherwise both read N and both write N+1, losing
  // a count. Mirrors the automations engine's use of
  // `increment_automation_execution_count` (migration 007).
  const { error: incErr } = await db.rpc("increment_flow_execution_count", {
    p_flow_id: flow.id,
  });
  if (incErr) {
    // Non-fatal — the run itself succeeded; only the counter is off.
    console.error("[flows] execution_count rpc error:", incErr.message);
  }

  // Run the advance loop starting from the entry node.
  const outcome = await advanceFromNodeKey(db, run, flow.entry_node_id!, nodes);
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: outcome.outcome === "advanced" ? "started" : outcome.outcome,
  };
}
