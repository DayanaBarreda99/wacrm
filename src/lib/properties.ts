import { MEDIA_MAX_BYTES_BY_KIND } from "@/lib/storage/upload-media";

export const PROPERTY_KINDS = ["house", "apartment"] as const;
export type PropertyKind = (typeof PROPERTY_KINDS)[number];

export const PROPERTY_STATUSES = ["available", "reserved", "unavailable"] as const;
export type PropertyStatus = (typeof PROPERTY_STATUSES)[number];

/** Row of `properties` (migration 075). */
export interface Property {
  id: string;
  account_id: string;
  name: string;
  kind: PropertyKind;
  zone: string | null;
  price: number | null;
  currency: string;
  area_m2: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  features: string | null;
  photo_url: string | null;
  pdf_url: string | null;
  /** Optional (migration 078). */
  video_url?: string | null;
  status: PropertyStatus;
  created_at: string;
  updated_at: string;
}

export type MissingPropertyField = "price" | "photo" | "pdf";

/** What still has to be filled in before the bot may offer the listing. */
export function missingPropertyFields(
  property: Pick<Property, "price" | "photo_url" | "pdf_url">,
): MissingPropertyField[] {
  const missing: MissingPropertyField[] = [];
  if (!property.price) missing.push("price");
  if (!property.photo_url) missing.push("photo");
  if (!property.pdf_url) missing.push("pdf");
  return missing;
}

export function isPropertyOfferable(
  property: Pick<Property, "price" | "photo_url" | "pdf_url" | "status">,
): boolean {
  return property.status === "available" && missingPropertyFields(property).length === 0;
}

/** What WhatsApp delivers: JPEG/PNG images and MP4 video (an iPhone .mov is refused). */
export const PROPERTY_FILE_TYPES = {
  photo: ["image/jpeg", "image/png"],
  pdf: ["application/pdf"],
  video: ["video/mp4"],
} as const;
export type PropertyFileSlot = keyof typeof PROPERTY_FILE_TYPES;

const MEDIA_KIND = { photo: "image", pdf: "document", video: "video" } as const;

export function propertyFileError(
  slot: PropertyFileSlot,
  file: Pick<File, "type" | "size">,
): `${PropertyFileSlot}${"Type" | "Size"}` | null {
  if (!(PROPERTY_FILE_TYPES[slot] as readonly string[]).includes(file.type)) {
    return `${slot}Type`;
  }
  const max = MEDIA_MAX_BYTES_BY_KIND[MEDIA_KIND[slot]];
  return file.size > max ? `${slot}Size` : null;
}

/** Parse an optional numeric field: `null` when blank, `undefined` when invalid. */
export function parseOptionalNumber(
  value: string,
  { integer = false, min = 0 }: { integer?: boolean; min?: number } = {},
): number | null | undefined {
  if (!value.trim()) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return undefined;
  if (integer && !Number.isInteger(parsed)) return undefined;
  return parsed;
}
