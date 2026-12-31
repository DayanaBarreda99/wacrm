import Image from "next/image";

import { BRAND_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";
import logo from "./looma-logo.png";

/** The logo. It is white, so it always goes on the brand blue. */
export function BrandLogo({ className }: { className?: string }) {
  return <Image src={logo} alt={BRAND_NAME} priority className={cn("h-10 w-auto", className)} />;
}

/** The logo on its blue, shown at the top of the sign-in and invite cards. */
export function BrandLockup({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "brand-surface mb-4 flex w-full items-center justify-center rounded-xl border-b-4 border-primary bg-card py-6",
        className,
      )}
    >
      <BrandLogo className="h-24" />
    </div>
  );
}
