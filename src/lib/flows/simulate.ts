import type { SideAnswer } from "@/lib/ai/side-question";
import { handoffMessage, type AssistantSettings } from "@/lib/assistant/settings";
import { saysGoodbye, wantsVisit } from "@/lib/assistant/intent";
import { normalizeText } from "@/lib/assistant/text-match";
import type { Property } from "@/lib/properties";
import { RESTART_WORDS, evaluateConditionPredicate } from "./engine";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import {
  answerAndRepeat,
  dniStep,
  fixedReply,
  goodbyeText,
  isUnanswered,
  planReply,
  propertyMenuShortcut,
  renderNode,
  renderRetry,
  sideQuestionFocus,
  takeDni,
  usesLeadData,
  visitShortcut,
  type OutgoingMessage,
} from "./interpret";
import type { ConditionNodeConfig, HandoffNodeConfig, ParsedInbound } from "./types";

/**
 * The test chat: walks a flow with the runner's own decisions
 * (`interpret.ts`) but only reports what would happen. Nothing is saved and
 * nothing is sent.
 */

export interface SimulationState {
  node_key: string | null;
  vars: Record<string, unknown>;
  reprompts: number;
  status: "active" | "completed" | "handed_off";
}

/** What the live bot would also do on this turn. */
export type SimulationEvent =
  | "record"
  | "interested"
  | "consent"
  | "dni"
  | "visit"
  | "ai"
  | "no_ai"
  | "handoff"
  | "paused"
  | "ended"
  | "error";

interface SimNode {
  node_key: string;
  node_type: string;
  config: Record<string, unknown>;
}

const LEAD_ACTION_EVENT: Record<string, SimulationEvent> = {
  mark_interested: "interested",
  save_consent: "consent",
  request_visit: "visit",
};
const MAX_STEPS = 64;

export async function simulateTurn(args: {
  flow: { entry_node_id: string; fallback_policy: unknown };
  nodes: SimNode[];
  properties: Property[];
  settings: AssistantSettings;
  /** `null` for the first message. */
  state: SimulationState | null;
  message: ParsedInbound;
  answer: (focus: string) => Promise<SideAnswer>;
}): Promise<{ messages: OutgoingMessage[]; events: SimulationEvent[]; state: SimulationState }> {
  const { flow, properties, settings, answer } = args;
  const nodes = new Map(args.nodes.map((n) => [n.node_key, n]));
  const messages: OutgoingMessage[] = [];
  const events: SimulationEvent[] = [];
  let state: SimulationState = args.state
    ? { ...args.state, vars: { ...args.state.vars } }
    : { node_key: null, vars: {}, reprompts: 0, status: "completed" };
  const done = () => ({ messages, events, state });
  const say = (text: string) => messages.push({ kind: "text", text });

  const handOff = (tellClient = true) => {
    if (tellClient) say(handoffMessage(settings));
    events.push("handoff");
    state = { ...state, status: "handed_off" };
    return done();
  };

  const walk = (from: string) => {
    let key: string | null = from;
    for (let step = 0; step < MAX_STEPS && key; step += 1) {
      const node = nodes.get(key);
      if (!node) break;
      const cfg = node.config;
      const booked = visitShortcut(node, state.vars, args.nodes);
      if (booked) {
        Object.assign(state.vars, booked.vars);
        key = booked.next;
        continue;
      }
      switch (node.node_type) {
        case "condition": {
          const condition = cfg as unknown as ConditionNodeConfig;
          const value = condition.subject === "var" ? state.vars[condition.subject_key] : undefined;
          const matches = evaluateConditionPredicate({
            operator: condition.operator,
            subjectValue: value == null ? undefined : String(value),
            configValue: condition.value,
          });
          key = matches ? condition.true_next : condition.false_next;
          continue;
        }
        case "property_menu": {
          const shortcut = propertyMenuShortcut(cfg as never, state.vars, properties);
          if (shortcut) {
            Object.assign(state.vars, shortcut.vars);
            key = shortcut.next;
            continue;
          }
          break;
        }
        case "send_property": {
          const shown = renderNode(node, state.vars, properties);
          messages.push(...shown);
          key = (shown.length > 0 ? cfg.next_node_key : cfg.unavailable_next) as string;
          continue;
        }
        case "lead_action":
          events.push(LEAD_ACTION_EVENT[String(cfg.action)] ?? "error");
          key = cfg.next_node_key as string;
          continue;
        case "handoff":
          return handOff(!!(cfg as unknown as HandoffNodeConfig).notify_customer);
        case "end":
          events.push("ended");
          state = { ...state, node_key: null, status: "completed" };
          return done();
        case "send_buttons":
        case "send_list":
        case "collect_input":
          break;
        default:
          messages.push(...renderNode(node, state.vars, properties));
          key = cfg.next_node_key as string;
          continue;
      }
      // Only the steps that wait for an answer get here.
      messages.push(...renderNode(node, state.vars, properties));
      state = { ...state, node_key: key, reprompts: 0, status: "active" };
      return done();
    }
    events.push("error");
    state = { ...state, status: "handed_off" };
    return done();
  };

  if (state.status === "handed_off") {
    events.push("paused");
    return done();
  }
  if (state.status === "completed") {
    const { message } = args;
    const text = message.kind === "text" ? message.text : "";
    const visit = wantsVisit(text);
    const restarts = RESTART_WORDS.has(normalizeText(text)) || (visit && !state.vars.visit_time);
    if (args.state && !restarts) {
      const fixed = fixedReply(text, state.vars, { properties, faqs: settings.faqs });
      if (fixed) {
        say(fixed);
        return done();
      }
      if (saysGoodbye(text)) {
        say(goodbyeText(state.vars, { again: true }));
        return done();
      }
      const reply = await answer("");
      if (reply.kind === "handoff") return handOff();
      if (reply.kind === "answer") say(reply.text);
      events.push(reply.kind === "answer" ? "ai" : "no_ai");
      return done();
    }
    const name = state.vars.name;
    const dniKey = String(dniStep(args.nodes)?.config.var_key);
    const dni = state.vars[dniKey];
    const given = takeDni(null, message, args.nodes, {});
    if (given) events.push("consent", "dni");
    state.vars = {
      assistant_name: settings.assistant_name,
      ...(name ? { name, returning: true } : {}),
      ...(visit ? { visit_intent: true } : {}),
      ...(dni ? { [dniKey]: dni } : {}),
      ...given?.vars,
    };
    return walk(flow.entry_node_id);
  }

  const node = state.node_key ? nodes.get(state.node_key) : undefined;
  if (!node) {
    events.push("error");
    return done();
  }
  const policy = resolveFallbackPolicy(flow.fallback_policy);
  const given = takeDni(node, args.message, args.nodes, state.vars);
  if (given) {
    Object.assign(state.vars, given.vars);
    events.push("consent", "dni");
  }
  const message = given?.rest ?? args.message;
  const context = { nodes: args.nodes, vars: state.vars, properties };
  const customerFlow = usesLeadData(args.nodes);
  const plan = planReply(node, message, {
    ...context,
    faqs: settings.faqs,
    customerFlow,
    aiAnswers: !!policy.ai_answers,
    gaveDni: !!given,
  });
  if (plan.then === "human") return handOff();
  if (plan.then === "goodbye") {
    say(plan.say);
    events.push("ended");
    state = { ...state, node_key: null, status: "completed" };
    return done();
  }
  if (plan.then === "answer") {
    messages.push(...answerAndRepeat(node, plan.say, context));
    return done();
  }
  const { decision } = plan;
  if (plan.then === "question") {
    const reply = await answer(sideQuestionFocus(state.vars));
    if (reply.kind === "handoff") return handOff();
    if (reply.kind === "answer") {
      messages.push(...answerAndRepeat(node, reply.text, context));
      events.push("ai");
      return done();
    }
    events.push("no_ai");
  }
  if (plan.then === "advance" && plan.say) say(plan.say);
  if (decision.kind === "advance") {
    Object.assign(state.vars, decision.vars);
    if (decision.effect) events.push(decision.effect.type === "save_dni" ? "dni" : "record");
    return walk(decision.next);
  }

  if (plan.then === "fallback") Object.assign(state.vars, plan.vars);
  state.reprompts += 1;
  const action = decideFallback({ policy, reprompt_count: state.reprompts });
  if (action.type === "handoff") return handOff();
  if (action.type === "end") {
    events.push("ended");
    state = { ...state, node_key: null, status: "completed" };
  } else if (action.type === "reprompt") {
    messages.push(
      ...renderRetry(node, state.reprompts, context, {
        invalidText: decision.kind === "invalid" ? decision.text : undefined,
        unanswered: customerFlow && isUnanswered(plan, message),
      }),
    );
  }
  return done();
}
