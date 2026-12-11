import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { leerEntorno } from "../../configuracion/entorno.js";
import { crearModelos } from "../modelos.js";
import { LectorDeReciboAnthropic } from "./lector-de-recibo.js";
import { ModeloConversacionalAnthropic } from "./modelo-conversacional.js";

const uso = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 400, cache_creation_input_tokens: 0 };

function clienteFalso(...respuestas: object[]) {
  const pedidos: Record<string, unknown>[] = [];
  const cliente = {
    beta: {
      messages: {
        create: async (pedido: Record<string, unknown>) => {
          pedidos.push(pedido);
          return { model: pedido.model, stop_reason: "end_turn", usage: uso, ...respuestas.shift() };
        },
      },
    },
  } as unknown as Anthropic;
  return { cliente, pedidos };
}

describe("conversación con Claude", () => {
  it("devuelve las llamadas a herramientas y pide la obligatoria por las instrucciones, sin forzarla", async () => {
    const { cliente, pedidos } = clienteFalso({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "tool_use", id: "t1", name: "anotar_datos", input: { banco: "Bancor" } }] });
    const respuesta = await new ModeloConversacionalAnthropic(cliente, "claude-opus-5-5").completar({
      sistema: "Sos el asistente.",
      mensajes: [{ rol: "usuario", texto: "hola" }],
      herramientas: ["anotar_datos"],
      herramientaObligatoria: "anotar_datos",
    });
    expect(respuesta).toMatchObject({ tipo: "llamadas", llamadas: [{ id: "t1", nombre: "anotar_datos", argumentos: { banco: "Bancor" } }] });
    expect(pedidos[0]).toMatchObject({ tool_choice: { type: "auto" }, output_config: { effort: "low" }, fallbacks: "default" });
    expect(pedidos[0]?.system).toContain("llamá a la herramienta anotar_datos");
  });

  it("arma el historial con llamadas y resultados, y empieza siempre por la persona", async () => {
    const { cliente, pedidos } = clienteFalso({ content: [{ type: "text", text: " ¿De qué trabajás? " }] });
    const respuesta = await new ModeloConversacionalAnthropic(cliente, "claude-haiku-5-5").completar({
      sistema: "s",
      mensajes: [
        { rol: "asistente", texto: "Hola" },
        { rol: "usuario", texto: "" },
        { rol: "asistente_llama", llamadas: [{ id: "t1", nombre: "anotar_datos", argumentos: undefined }] },
        { rol: "resultado", llamadaId: "t1", nombre: "anotar_datos", resultado: { resultado: "falta" } },
      ],
      herramientas: [],
    });
    expect(respuesta).toMatchObject({ tipo: "texto", texto: "¿De qué trabajás?" });
    expect(pedidos[0]?.messages).toEqual([
      { role: "user", content: "(comienzo del chat)" },
      { role: "assistant", content: "Hola" },
      { role: "user", content: "(sin texto)" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "anotar_datos", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: '{"resultado":"falta"}' }] },
    ]);
    // Haiku no tiene respaldo automático: no se manda el parámetro.
    expect(pedidos[0]).not.toHaveProperty("fallbacks");
    expect(pedidos[0]).not.toHaveProperty("tools");
  });

  it("cuenta los tokens cacheados dentro de la entrada, como con OpenAI", async () => {
    const { cliente } = clienteFalso({ content: [{ type: "text", text: "ok" }] });
    const respuesta = await new ModeloConversacionalAnthropic(cliente, "claude-opus-5-5").completar({ sistema: "s", mensajes: [{ rol: "usuario", texto: "hola" }], herramientas: [] });
    expect(respuesta.uso).toMatchObject({ modelo: "claude-opus-5-5", tokensDeEntrada: 500, tokensCacheados: 400, tokensDeSalida: 20 });
  });

  it("una negativa o una respuesta cortada es un error, no un mensaje para la persona", async () => {
    const negativa = clienteFalso({ stop_reason: "refusal", content: [] });
    await expect(new ModeloConversacionalAnthropic(negativa.cliente, "claude-opus-5-5").completar({ sistema: "s", mensajes: [{ rol: "usuario", texto: "x" }], herramientas: [] })).rejects.toThrow(/negó/);
    const cortada = clienteFalso({ stop_reason: "max_tokens", content: [{ type: "text", text: "Hola, te pi" }] });
    await expect(new ModeloConversacionalAnthropic(cortada.cliente, "claude-opus-5-5").completar({ sistema: "s", mensajes: [{ rol: "usuario", texto: "x" }], herramientas: [] })).rejects.toThrow(/tokens/);
  });
});

describe("lectura de recibos con Claude", () => {
  const lectura = { legible: true, otrosDocumentos: ["dni", "dni"], liquidaciones: [{ periodo: { anio: 2026, mes: 10 }, empleador: "Ministerio", cuil: "20-12345678-6", dni: null, provincia: "Córdoba", sector: "publico", conHaberes: true }] };

  it("manda el PDF como documento, pide el formato y lo pasa a la lectura del dominio", async () => {
    const { cliente, pedidos } = clienteFalso({ content: [{ type: "text", text: JSON.stringify(lectura) }] });
    const resultado = await new LectorDeReciboAnthropic(cliente, "claude-opus-5-5").leer({ id: "a", nombre: "recibo.pdf", tipoMime: "application/pdf", bytes: new Uint8Array([1, 2]) } as never);
    expect(resultado.lectura).toMatchObject({ legible: true, otrosDocumentos: ["dni"], liquidaciones: [{ empleador: "Ministerio", dni: undefined, sector: "publico" }] });
    const pedido = pedidos[0] as { messages: { content: { type: string }[] }[]; output_config: { effort: string; format: { type: string } } };
    expect(pedido.messages[0]?.content[0]?.type).toBe("document");
    expect(pedido.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
  });

  it("rechaza un tipo de imagen que Claude no lee", async () => {
    const { cliente } = clienteFalso({ content: [] });
    await expect(new LectorDeReciboAnthropic(cliente, "claude-opus-5-5").leer({ id: "a", nombre: "foto.heic", tipoMime: "image/heic", bytes: new Uint8Array([1]) } as never)).rejects.toThrow(/heic/);
  });
});

describe("elección de proveedor", () => {
  it("sin AGENTE_PROVEEDOR sigue con OpenAI y le exige su clave", () => {
    expect(() => leerEntorno({})).toThrow(/OPENAI_API_KEY/);
    expect(leerEntorno({ OPENAI_API_KEY: "k" }).AGENTE_PROVEEDOR).toBe("openai");
  });

  it("con anthropic no pide la clave de OpenAI y arma los adaptadores de Claude", () => {
    const entorno = leerEntorno({ AGENTE_PROVEEDOR: "anthropic", ANTHROPIC_API_KEY: "k", ANTHROPIC_MODELO_LECTURA_RESPALDO: "" });
    const modelos = crearModelos(entorno);
    expect(modelos.modelo).toBeInstanceOf(ModeloConversacionalAnthropic);
    expect(modelos.lector).toBeInstanceOf(LectorDeReciboAnthropic);
    expect(modelos.lectorDeRespaldo).toBeUndefined();
  });
});
