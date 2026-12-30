import { describe, expect, it } from "vitest";
import {
  isPropertyOfferable,
  missingPropertyFields,
  parseOptionalNumber,
  propertyFileError,
} from "./properties";

const complete = { price: 100, photo_url: "/a.jpg", pdf_url: "/a.pdf", status: "available" as const };

describe("property readiness", () => {
  it("lists what is missing", () => {
    expect(missingPropertyFields({ price: null, photo_url: null, pdf_url: null })).toEqual([
      "price",
      "photo",
      "pdf",
    ]);
  });
  it("only offers complete, available listings", () => {
    expect(isPropertyOfferable(complete)).toBe(true);
    expect(isPropertyOfferable({ ...complete, price: null })).toBe(false);
    expect(isPropertyOfferable({ ...complete, status: "reserved" })).toBe(false);
  });
});

describe("propertyFileError", () => {
  it.each([
    ["photo", "image/png", 5 * 1024 * 1024, null],
    ["photo", "image/png", 5 * 1024 * 1024 + 1, "photoSize"],
    ["photo", "image/webp", 10, "photoType"],
    ["pdf", "application/pdf", 16 * 1024 * 1024, null],
    ["pdf", "application/pdf", 16 * 1024 * 1024 + 1, "pdfSize"],
    ["pdf", "image/png", 10, "pdfType"],
    ["video", "video/mp4", 16 * 1024 * 1024, null],
    ["video", "video/mp4", 16 * 1024 * 1024 + 1, "videoSize"],
    ["video", "video/quicktime", 10, "videoType"],
  ] as const)("%s %s %i → %s", (slot, type, size, expected) => {
    expect(propertyFileError(slot, { type, size })).toBe(expected);
  });
});

describe("parseOptionalNumber", () => {
  it("separates blank, valid and invalid", () => {
    expect(parseOptionalNumber(" ")).toBeNull();
    expect(parseOptionalNumber("347.02")).toBe(347.02);
    expect(parseOptionalNumber("abc")).toBeUndefined();
    expect(parseOptionalNumber("-1")).toBeUndefined();
    expect(parseOptionalNumber("0", { min: 0.01 })).toBeUndefined();
    expect(parseOptionalNumber("2.5", { integer: true })).toBeUndefined();
  });
});
