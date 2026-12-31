import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";

import { BrandLogo } from "@/components/brand/brand-mark";

// Shared metadata for auth pages (login / signup / forgot-password).
// None of these should be indexed — they'd compete with the marketing
// landing in SERPs and offer nothing to a searcher who hasn't already
// signed up. Each page still gets its own <title> via its own
// metadata.title override below the route group layout.
export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("Brand");
  // Two panels: the brand on its blue and the form. Stacked on phones.
  return (
    <div className="flex min-h-dvh flex-col bg-background md:flex-row">
      <div className="brand-surface flex flex-col items-center justify-center gap-4 bg-card px-8 py-8 text-foreground md:flex-1">
        <BrandLogo className="h-24 md:h-40" />
        <p>{t("tagline")}</p>
      </div>
      <div className="flex flex-1 [&>div]:min-h-0 [&>div]:w-full [&>div]:py-8">{children}</div>
    </div>
  );
}
