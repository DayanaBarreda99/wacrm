import { describe, expect, it } from "vitest";

import { extractDni, hasLongNumber, isValidDni, maskDni, namesDni, withoutDni } from "./dni";

describe("the rest of a message with a DNI", () => {
  it.each([
    ["es ••••5678", ""], ["mi dni es ••••5678", ""], ["Mi número de DNI es: ••••5678", ""], ["••••5678 sábado 10am", "sábado 10am"],
    ["soy Ana, mi dni es ••••5678", "soy Ana"], ["este es mi dni ••••5678", ""], ["sí, ••••5678", "sí"], ["DNI ••••5678", ""],
  ])("%s", (text, rest) => expect(withoutDni(text)).toBe(rest));

  it("knows when they call it their DNI", () => {
    expect(namesDni("mi dni es 12345678")).toBe(true);
    expect(namesDni("12345678")).toBe(false);
  });
});

describe("DNI", () => {
  it("accepts exactly eight digits", () => {
    expect(isValidDni("12345678")).toBe(true);
    for (const bad of ["1234567", "123456789", "1234567a", "", " 12345678"]) {
      expect(isValidDni(bad)).toBe(false);
    }
  });

  it.each([
    ["12345678", "12345678"],
    ["mi dni es 12345678, gracias", "12345678"],
    ["12.345.678", "12345678"],
    ["12 345 678", "12345678"],
    ["1234567", null],
    ["123456789", null],
    ["12345678 o 87654321", null],
    ["12345678 987654321", "12345678"],
    [null, null],
  ])("extracts from %s", (text, dni) => {
    expect(extractDni(text)).toBe(dni);
  });

  it("masks a DNI in any chat, and leaves phones, prices and dates alone", () => {
    expect(maskDni("Soy Ana, 12345678")).toBe("Soy Ana, ••••5678");
    expect(maskDni("12-345-678")).toBe("••••5678");
    expect(maskDni("12345678 987654321")).toBe("••••5678 987654321");
    for (const text of ["987654321", "+51 987 654 321", "S/ 350,000", "150000", "26/12/2026", "-16.39886612"]) {
      expect(maskDni(text)).toBe(text);
    }
  });

  it("hides mistyped numbers too while the DNI is being asked for", () => {
    for (const text of ["1234567", "123456789", "1234 5678", "1234-5678", "123 456 78"]) {
      expect(maskDni(text, { awaitingDni: true })).not.toMatch(/\d{5}/);
      expect(maskDni(text, { awaitingDni: true })).not.toContain("1234");
      expect(hasLongNumber(text)).toBe(true);
    }
    expect(hasLongNumber("el sábado a las 10")).toBe(false);
  });
});
