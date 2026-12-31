import { extractDni, hasLongNumber, maskDni, namesDni } from "@/lib/assistant/dni";

/** The parts of a Meta message that carry words the customer wrote. */
export interface RedactableMessage {
  type: string;
  text?: { body?: string };
  image?: { caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  location?: { name?: string; address?: string };
}

const MEDIA_TYPES = new Set(["image", "video", "document", "audio", "sticker"]);

function* textSlots(message: RedactableMessage): Generator<[Record<string, unknown>, string]> {
  for (const [part, field] of [
    ["text", "body"],
    ["image", "caption"],
    ["video", "caption"],
    ["document", "caption"],
    ["document", "filename"],
    ["location", "name"],
    ["location", "address"],
  ] as const) {
    const holder = message[part] as Record<string, unknown> | undefined;
    if (typeof holder?.[field] === "string") yield [holder, field];
  }
}

/**
 * Hide ID numbers in an incoming message, in place, before anything reads it
 * further. Returns the number itself only when a step is asking for it or the
 * client calls it their DNI, and
 * whether an attachment must be dropped because it may be a photo of the ID.
 */
export async function redactInbound(
  message: RedactableMessage,
  isAwaitingDni: () => Promise<boolean>,
): Promise<{ dni: string | null; dropMedia: boolean }> {
  const slots = [...textSlots(message)];
  const texts = slots.map(([holder, field]) => holder[field] as string);
  const hasMedia = MEDIA_TYPES.has(message.type);
  if (!hasMedia && !texts.some(hasLongNumber)) return { dni: null, dropMedia: false };

  const awaitingDni = await isAwaitingDni();
  const dni = awaitingDni || texts.some(namesDni) ? extractDni(texts.join(" | ")) : null;
  slots.forEach(([holder, field], i) => {
    holder[field] = maskDni(texts[i], { awaitingDni });
  });
  return { dni, dropMedia: awaitingDni && hasMedia };
}
