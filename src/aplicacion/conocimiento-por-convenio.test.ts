import { describe, expect, it } from "vitest";
import type { Ficha } from "../dominio/tipos.js";
import { conocimientoDelConvenio, familiaDelConvenio } from "./conocimiento-por-convenio.js";

const ficha = (convenio: string, resto: Partial<Ficha> = {}): Ficha => ({ negociacionId: "1", nombre: "Ana", dni: "1", provincia: "Córdoba", convenio, sectorDeclarado: "publico", ...resto });

describe("conocimiento por convenio", () => {
  it.each([
    ["AMEJUCA Premium", "Catamarca", "catamarca"],
    ["EMPLEADOS_PUBLICOS_CATAMARCA", "Catamarca", "catamarca"],
    ["CBU", "Córdoba", "cordoba_cbu"],
    ["Celesol", "Córdoba", "cordoba_cbu"],
    ["Caja Nuevo", "Córdoba", "cordoba_caja"],
    ["Fiat", "Córdoba", "cordoba_caja"],
    ["Haberes Premium", "Santa Fe", "santa_fe"],
    ["Red Mutual - paii", "Buenos Aires", "jubilados_nacionales"],
    ["sin informar", "Córdoba", undefined],
  ])("%s de %s", (convenio, provincia, familia) => {
    expect(familiaDelConvenio(ficha(convenio, { provincia }))).toBe(familia);
  });

  it("UNC y DASPU no toman las respuestas de otra línea", () => {
    expect(familiaDelConvenio(ficha("Red Mutual - paii", { situacionDeclarada: "DASPU" }))).toBeUndefined();
    expect(familiaDelConvenio(ficha("Club Mutual CBU"))).toBeUndefined();
  });

  it("el depósito en otra cuenta depende del convenio, y cada uno ve sólo el suyo", () => {
    expect(conocimientoDelConvenio(ficha("CBU"))).toContain("billetera (Mercado Pago, por ejemplo): sí");
    const caja = conocimientoDelConvenio(ficha("Caja Nuevo"));
    expect(caja).toContain("billetera: no");
    expect(caja).not.toContain("25 de Agosto");
  });

  it("sin convenio conocido, sólo lo que vale para todos", () => {
    const texto = conocimientoDelConvenio(ficha("sin informar"));
    expect(texto).toContain("redunisol.com.ar");
    expect(texto).toContain("lo confirma el equipo");
    expect(texto).not.toMatch(/Mercado Pago|cuota social/);
  });
});
