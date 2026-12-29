import { ImageResponse } from "next/og";
import { BRAND_COLOR, BRAND_MARK_PATH, BRAND_ON_COLOR } from "./brand";

/** Shared drawing for the generated favicon and Apple touch icon. */
export function brandIcon(size: number, radius: number) {
  const glyph = Math.round(size * 0.68);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: BRAND_COLOR,
          borderRadius: radius,
        }}
      >
        <svg
          width={glyph}
          height={glyph}
          viewBox="0 0 24 24"
          fill="none"
          stroke={BRAND_ON_COLOR}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={BRAND_MARK_PATH} />
        </svg>
      </div>
    ),
    { width: size, height: size },
  );
}
