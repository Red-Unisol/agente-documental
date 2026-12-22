import { describe, expect, it } from "vitest";
import { esCuilValido, separarIdentificadores } from "./identificadores.js";

// CUIL inventados, con dígito verificador correcto.
const CUIL = "20123456786";
const OTRO = "27123456780";

describe("CUIL", () => {
  it("controla el prefijo y el dígito verificador", () => {
    expect(esCuilValido(CUIL)).toBe(true);
    expect(esCuilValido(OTRO)).toBe(true);
    expect(esCuilValido("20123456780")).toBe(false);
    expect(esCuilValido("99123456786")).toBe(false);
  });

  it.each(["20123456786", "20-12345678-6", "20.12345678.6", "mi cuil es 20 12345678 6", "cuil20123456786 gracias"])("lo lee de «%s» y no lo deja en el texto", (texto) => {
    const separado = separarIdentificadores(texto);
    expect(separado.cuil).toBe(CUIL);
    expect(separado.texto).toContain("[CUIL recibido]");
    expect(separado.texto).not.toContain("12345678");
  });

  it("si hay dos distintos no elige ninguno", () => {
    const separado = separarIdentificadores(`${CUIL} o ${OTRO}`);
    expect(separado.cuil).toBeUndefined();
    expect(separado.texto).not.toMatch(/\d{7}/);
  });

  it("marca el inválido y oculta DNI y CBU", () => {
    expect(separarIdentificadores("20-12345678-0").texto).toBe("[CUIL inválido]");
    expect(separarIdentificadores("dni 12.345.678").texto).toBe("dni [número omitido]");
    expect(separarIdentificadores("0".repeat(22)).texto).toBe("[número omitido]");
  });

  it.each(["27, 12345678, 0", "27,12345678,0", "2, 7, 1, 2, 3, 4, 5, 6, 7, 8, 0"])("lo lee con comas en el medio: %s", (texto) => {
    expect(separarIdentificadores(texto)).toEqual({ texto: "[CUIL recibido]", cuil: OTRO });
  });

  it.each(["Juan, 20 12345678 6, 54 años", "20-12345678-6,3515551234", "54, 20123456786"])("la coma también separa: %s", (texto) => {
    expect(separarIdentificadores(texto).cuil).toBe(CUIL);
    expect(separarIdentificadores(texto).texto).not.toMatch(/\d{7}/);
  });

  it("oculta un DNI dictado cifra por cifra y deja los importes con decimales", () => {
    expect(separarIdentificadores("3, 0, 1, 2, 3, 4, 5, 6").texto).toBe("[número omitido]");
    expect(separarIdentificadores("cobro 350.000,50").texto).toBe("cobro 350.000,50");
    expect(separarIdentificadores("27, 12345678, 5").texto).toBe("[CUIL inválido]");
  });

  it.each(["mi dni es 30,123,456", "30, 123, 456", "30,123456", "30,123,456, tengo 54 años"])("oculta el DNI con comas: %s", (texto) => {
    expect(separarIdentificadores(texto).texto).toContain("[número omitido]");
    expect(separarIdentificadores(texto).texto).not.toContain("456");
  });

  it("varios números sueltos no son un CUIL inválido", () => {
    expect(separarIdentificadores("cobro 850.000, 45, 120").texto).toBe("cobro 850.000, 45, 120");
    expect(separarIdentificadores(`${CUIL}, 123, 456`).cuil).toBe(CUIL);
    expect(separarIdentificadores("20 12345678 6, 123, 456").cuil).toBe(CUIL);
  });

  it("no toca los números comunes", () => {
    expect(separarIdentificadores("tengo 2 hijos y cobro 850.000").texto).toBe("tengo 2 hijos y cobro 850.000");
  });
});
