import { describe, expect, it } from "vitest";
import { cbuEnTexto, cbuEsValido, datosFaltantes, textoDeDatos } from "./datos.js";

const CBU = "2850590940090418135201";

describe("CBU", () => {
  it("valida los dos dígitos verificadores", () => {
    expect(cbuEsValido(CBU)).toBe(true);
    expect(cbuEsValido("2850590840090418135201")).toBe(false);
    expect(cbuEsValido("2850590940090418135209")).toBe(false);
    expect(cbuEsValido("285059094009041813520")).toBe(false);
  });

  it("lo encuentra en un texto aunque venga con espacios o guiones, y descarta los inválidos", () => {
    expect(cbuEnTexto(`mi cbu es ${CBU}`)).toBe(CBU);
    expect(cbuEnTexto("CBU: 2850590-9 4009041813520-1")).toBe(CBU);
    expect(cbuEnTexto("2850590940090418135209")).toBeUndefined();
    expect(cbuEnTexto("mi dni es 12345678")).toBeUndefined();
  });
});

describe("datos para la solicitud", () => {
  const base = { reciboArchivoId: "a1", recibo: {}, desde: "2026-12-22T15:00:00.000Z" };

  it("pide primero el CBU y después el domicilio, sin repetir el CBU", () => {
    expect(datosFaltantes(base)).toEqual(["cbu", "domicilio"]);
    expect(textoDeDatos(base)).toContain("Pedí ahora: la constancia de CBU");
    const conCbu = { ...base, cbu: CBU };
    expect(datosFaltantes(conCbu)).toEqual(["domicilio"]);
    expect(textoDeDatos(conCbu)).toContain("Pedí ahora: el domicilio");
    expect(textoDeDatos(conCbu)).not.toContain(CBU);
    expect(datosFaltantes({ ...conCbu, domicilio: { calle: "San Martín", localidad: "Valle Viejo" } })).toEqual([]);
  });
});
