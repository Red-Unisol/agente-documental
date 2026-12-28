import { describe, expect, it } from "vitest";
import { type Enumeraciones, FichasDesdeBitrix, fichaDeNegociacion } from "./fichas-bitrix.js";
import { mapeoDelEmbudoDePrueba } from "./mapeo.js";

const { campos } = mapeoDelEmbudoDePrueba(1);
const etiquetas: Enumeraciones = {
  [campos.provincia]: new Map([["10", "Catamarca"]]),
  [campos.situacionLaboral]: new Map([["20", "Empleado Publico Provincial"]]),
  [campos.convenio]: new Map([["30", "Amejuca"]]),
};

describe("fichaDeNegociacion", () => {
  it("arma la ficha de una negociación con todos los datos", () => {
    const ficha = fichaDeNegociacion(
      { ID: "7", [campos.dni]: "12.345.678", [campos.provincia]: "10", [campos.situacionLaboral]: "20", [campos.convenio]: "30", [campos.empleador]: "Ministerio de Educación" },
      "Mariana",
      etiquetas,
      campos,
    );
    expect(ficha).toEqual({
      negociacionId: "7",
      nombre: "Mariana",
      dni: "12345678",
      provincia: "Catamarca",
      convenio: "Amejuca",
      sectorDeclarado: "publico",
      empleadorDeclarado: "Ministerio de Educación",
      situacionDeclarada: "Empleado Publico Provincial",
    });
  });

  it("como llega en el embudo real: sin DNI, sin convenio y sin empleador, con CUIL y línea", () => {
    const ficha = fichaDeNegociacion({ ID: "8", [campos.dni]: "", [campos.cuil]: "20123456786", [campos.linea]: "AMEJUCA Premium", [campos.provincia]: "10", [campos.situacionLaboral]: "20" }, "Mariana", etiquetas, campos);

    expect(ficha.dni).toBe("12345678");
    expect(ficha.convenio).toBe("AMEJUCA Premium");
    expect(ficha.empleadorDeclarado).toBeUndefined();
  });

  it("toma el documento del CUIL aunque Bitrix lo devuelva como número con decimales", () => {
    expect(fichaDeNegociacion({ ID: "9", [campos.cuil]: "20083334445.00" }, "Juan", etiquetas, campos).dni).toBe("8333444");
  });

  it("sin DNI ni CUIL la ficha queda sin documento, y la verificación deriva", () => {
    expect(fichaDeNegociacion({ ID: "10" }, "Juan", etiquetas, campos).dni).toBe("");
  });
});

describe("email que ya dejó", () => {
  const leer = (contacto: unknown, prospecto?: unknown) => {
    const pedidos: string[] = [];
    const cliente = { llamar: async (metodo: string) => {
      pedidos.push(metodo);
      if (metodo === "crm.deal.get") return { ID: "7", CONTACT_ID: "1", LEAD_ID: "2" };
      if (metodo === "crm.contact.get") return contacto;
      if (metodo === "crm.lead.get") { if (!prospecto) throw new Error("no existe"); return prospecto; }
      return {};
    } };
    return { ficha: new FichasDesdeBitrix(cliente as never, mapeoDelEmbudoDePrueba(1)).deNegociacion("7"), pedidos };
  };

  it("lo toma del contacto y, si no está, del prospecto", async () => {
    const delContacto = leer({ NAME: "Ana", EMAIL: [{ VALUE: "sin arroba" }, { VALUE: " Ana@Example.test " }] });
    expect(await delContacto.ficha).toMatchObject({ nombre: "Ana", email: "ana@example.test" });
    expect(delContacto.pedidos).not.toContain("crm.lead.get");
    expect((await leer({ NAME: "Ana" }, { EMAIL: [{ VALUE: "ana@example.test" }] }).ficha).email).toBe("ana@example.test");
  });

  it("sin email, o si el prospecto no se puede leer, la ficha va sin él", async () => {
    expect(await leer({ NAME: "Ana" }).ficha).not.toHaveProperty("email");
  });
});
