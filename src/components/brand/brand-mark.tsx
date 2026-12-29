import { BRAND_MARK_PATH, BRAND_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** The brand symbol. Decorative: always pair it with the brand name. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground",
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-[62%]"
      >
        <path d={BRAND_MARK_PATH} />
      </svg>
    </span>
  );
}

/** Symbol + name, shown at the top of the sign-in and invite cards. */
export function BrandLockup({ className }: { className?: string }) {
  return (
    <div className={cn("mb-4 flex items-center justify-center gap-2.5", className)}>
      <BrandMark className="size-10 rounded-xl" />
      <span className="text-2xl font-semibold tracking-tight text-foreground">
        {BRAND_NAME}
      </span>
    </div>
  );
}
