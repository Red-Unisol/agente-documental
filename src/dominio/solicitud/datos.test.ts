import { describe, expect, it } from "vitest";
import { cbuEnTexto, cbuEsValido, datosFaltantes, ocultarCbus, textoDeDatos, textoDeRecordatorio } from "./datos.js";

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
    expect(cbuEnTexto(`${CBU} 12345678`)).toBe(CBU);
    expect(cbuEnTexto(`dni 12345678 cbu ${CBU}`)).toBe(CBU);
  });

  it("los oculta del texto, marcando si estaban bien", () => {
    expect(ocultarCbus(`es ${CBU.slice(0, 8)}-${CBU.slice(8)}, gracias`)).toBe("es [CBU recibido], gracias");
    expect(ocultarCbus("es 2850590940090418135209")).toBe("es [CBU con algún número mal]");
    expect(ocultarCbus("mi dni es 12345678")).toBe("mi dni es 12345678");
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

describe("recordatorio", () => {
  it("nombra lo que falta, con el primer nombre", () => {
    const base = { reciboArchivoId: "a1", recibo: {}, desde: "2026-12-22T15:00:00.000Z" };
    expect(textoDeRecordatorio("Mariana Pérez", base)).toBe("Hola Mariana, tenés una solicitud en curso con Red Unisol. Para poder avanzar necesitamos la constancia de tu CBU (o los 22 números del CBU) y tu domicilio: calle, número y localidad. Podés mandarlo por este chat.");
    expect(textoDeRecordatorio("", base)).toMatch(/^Hola, tenés/);
  });
});
