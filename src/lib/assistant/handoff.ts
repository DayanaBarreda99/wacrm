import type { SupabaseClient } from "@supabase/supabase-js";

import { engineSendText } from "@/lib/flows/meta-send";
import { alertAdvisors } from "./leads";
import { DEFAULT_ASSISTANT_SETTINGS, handoffMessage, loadAssistantSettings } from "./settings";

/**
 * Give the conversation to a person: tell the customer, pause the bot on
 * this thread and alert the team. Each part is best effort, so a WhatsApp
 * outage still leaves the thread paused and the team warned.
 */
export async function handOverToAdvisor(
  db: SupabaseClient,
  args: {
    accountId: string;
    userId: string;
    contactId: string;
    conversationId: string;
    /** Internal note for whoever picks the thread up. */
    note?: string | null;
    assignTo?: string | null;
    notifyCustomer?: boolean;
  },
): Promise<void> {
  if (args.notifyCustomer ?? true) {
    try {
      const settings = await loadAssistantSettings(db, args.accountId).then(
        (loaded) => loaded.settings,
        () => DEFAULT_ASSISTANT_SETTINGS,
      );
      await engineSendText({
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        text: handoffMessage(settings),
      });
    } catch (err) {
      console.error("[assistant] hand-over message failed:", err instanceof Error ? err.message : err);
    }
  }
  const { error } = await db
    .from("conversations")
    .update({
      status: "pending",
      ai_autoreply_disabled: true,
      ...(args.note ? { ai_handoff_summary: args.note } : {}),
      ...(args.assignTo ? { assigned_agent_id: args.assignTo } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", args.conversationId)
    .eq("account_id", args.accountId);
  if (error) console.error("[assistant] pausing the bot failed:", error.message);
  await alertAdvisors(db, { ...args, type: "human_requested" });
}
