import type { SupabaseClient } from "@supabase/supabase-js";

import { usesLeadData } from "@/lib/flows/interpret";
import type { FlowRow } from "@/lib/flows/types";

export interface AssistantFlowNode {
  id: string;
  node_key: string;
  node_type: string;
  config: Record<string, unknown>;
}

export interface AssistantFlow {
  flow: FlowRow;
  nodes: AssistantFlowNode[];
}

/** The conversation the assistant follows: the live one, or the newest draft. */
export async function loadAssistantFlow(
  db: SupabaseClient,
  accountId: string,
): Promise<AssistantFlow | null> {
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", accountId)
    .in("status", ["active", "draft"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`loadAssistantFlow failed: ${error.message}`);
  const candidates = ((flows ?? []) as FlowRow[]).sort(
    (a, b) => Number(b.status === "active") - Number(a.status === "active"),
  );
  for (const flow of candidates) {
    if (!flow.entry_node_id) continue;
    const { data: nodes, error: nodesError } = await db
      .from("flow_nodes")
      .select("id, node_key, node_type, config")
      .eq("flow_id", flow.id);
    if (nodesError) throw new Error(`loadAssistantFlow failed: ${nodesError.message}`);
    if (usesLeadData((nodes ?? []) as AssistantFlowNode[])) {
      return { flow, nodes: nodes as AssistantFlowNode[] };
    }
  }
  return null;
}

export interface StepField {
  /** `text`, `prompt_text`… or `button:0`. */
  key: string;
  value: string;
  max: number;
  optional?: boolean;
}

export interface Step {
  node_key: string;
  fields: StepField[];
}

const TEXT_FIELDS: Record<string, Omit<StepField, "value">[]> = {
  send_message: [{ key: "text", max: 1024 }],
  collect_input: [
    { key: "prompt_text", max: 1024 },
    { key: "invalid_text", max: 1024 },
  ],
  send_buttons: [
    { key: "text", max: 1024 },
    { key: "retry_text", max: 1024 },
  ],
  property_menu: [
    { key: "text", max: 1024 },
    { key: "retry_text", max: 1024 },
    { key: "other_label", max: 20 },
  ],
  send_property: [{ key: "pdf_caption", max: 1024, optional: true }],
};
const BUTTON_MAX = 20;

interface Button {
  title: string;
}

/** The words of a step a person may change without touching how it works. */
export function stepFields(node: Pick<AssistantFlowNode, "node_type" | "config">): StepField[] {
  const fields = (TEXT_FIELDS[node.node_type] ?? [])
    .filter((f) => !["invalid_text", "retry_text"].includes(f.key) || node.config[f.key])
    .map((f) => ({ ...f, value: String(node.config[f.key] ?? "") }));
  const buttons = node.node_type === "send_buttons" ? (node.config.buttons as Button[]) : [];
  return [
    ...fields,
    ...buttons.map((b, i) => ({ key: `button:${i}`, value: b.title, max: BUTTON_MAX })),
  ];
}

/** The node's config with new words, or `null` if one isn't acceptable. */
export function applyStepTexts(
  node: Pick<AssistantFlowNode, "node_type" | "config">,
  texts: Record<string, unknown>,
): Record<string, unknown> | null {
  const fields = stepFields(node);
  const config = structuredClone(node.config);
  for (const [key, raw] of Object.entries(texts)) {
    const field = fields.find((f) => f.key === key);
    if (!field || typeof raw !== "string") return null;
    const value = raw.trim();
    if ((!value && !field.optional) || value.length > field.max) return null;
    if (key.startsWith("button:")) (config.buttons as Button[])[Number(key.slice(7))].title = value;
    else config[key] = value;
  }
  return config;
}

/** Steps in the order a customer meets them. */
export function listSteps({ flow, nodes }: AssistantFlow): Step[] {
  const byKey = new Map(nodes.map((n) => [n.node_key, n]));
  const seen = new Set<string>();
  const queue = [flow.entry_node_id as string];
  const steps: Step[] = [];
  while (queue.length > 0) {
    const key = queue.shift()!;
    const node = byKey.get(key);
    if (!node || seen.has(key)) continue;
    seen.add(key);
    const fields = stepFields(node);
    if (fields.length > 0) steps.push({ node_key: key, fields });
    const c = node.config;
    const buttons = (c.buttons as { next_node_key: string }[] | undefined) ?? [];
    queue.push(
      ...[
        c.true_next, c.false_next, c.next_node_key, c.none_next, c.unavailable_next,
        ...buttons.map((b) => b.next_node_key), c.other_next,
      ].filter((k): k is string => typeof k === "string"),
    );
  }
  return steps;
}
