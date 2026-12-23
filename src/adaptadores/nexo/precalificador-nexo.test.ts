import { afterEach, describe, expect, it, vi } from "vitest";
import { datosParaNexo, PrecalificadorNexo } from "./precalificador-nexo.js";

const nexo = new PrecalificadorNexo("http://nexo/api/agente/pedidos", "clave");

function responder(cuerpo: unknown, status = 200) {
  const fetch = vi.fn(async (_url: string, _opciones: RequestInit) => new Response(JSON.stringify(cuerpo), { status }));
  vi.stubGlobal("fetch", fetch);
  return () => JSON.parse(String(fetch.mock.calls[0]?.[1].body)) as unknown;
}

afterEach(() => vi.unstubAllGlobals());

describe("Nexo", () => {
  it("traduce los datos que faltan", async () => {
    const enviado = responder({ tipo: "faltan", campos: ["situacion_laboral", "cuil"] });
    expect(await nexo.precalificar("500", { provincia: "Catamarca" })).toEqual({ tipo: "faltan", campos: ["situacionLaboral", "cuil"] });
    expect(enviado()).toEqual({ gestion: 500, datos: { provincia: "Catamarca" } });
  });

  it("no manda «Jubilado» a secas y sí la causa al pasarlo a una persona", async () => {
    const enviado = responder({ tipo: "derivada" });
    expect(await nexo.pasarAPersona("500", { situacionLaboral: "Jubilado", banco: "Otros" }, "no_responde")).toBe("persona");
    expect(enviado()).toEqual({ gestion: 500, datos: { banco: "Otros" }, pasar_a_persona: "no_responde" });
  });

  it("no manda los organismos que Nexo no conoce: ya los dice la situación laboral", async () => {
    const enviado = responder({ tipo: "recibida" });
    await nexo.precalificar("500", { situacionLaboral: "Retirado de fuerzas federales", organismo: "fuerzas_federales" });
    expect(enviado()).toEqual({ gestion: 500, datos: { situacion_laboral: "Retirado de fuerzas federales" } });
    expect(datosParaNexo({ organismo: "caja_municipal" })).toEqual({});
    expect(datosParaNexo({ organismo: "anses" })).toEqual({ organismo: "anses" });
  });

  it("avisa cuando Nexo no lo pasa a una persona porque ya sabe que no califica", async () => {
    responder({ tipo: "recibida" });
    expect(await nexo.pasarAPersona("500", {}, "no_puede_dar_un_dato")).toBe("nexo");
  });

  it("si el chat ya siguió por otro lado, el agente se calla", async () => {
    responder({ tipo: "no_corresponde", motivo: "sin_gestion" });
    expect(await nexo.precalificar("500", {})).toEqual({ tipo: "ajeno" });
  });

  it("un error o una respuesta desconocida no se toma como válida", async () => {
    responder({ code: "unauthorized" }, 401);
    await expect(nexo.precalificar("500", {})).rejects.toThrow("401");
    responder({ tipo: "otra cosa" });
    await expect(nexo.precalificar("500", {})).rejects.toThrow();
  });
});
