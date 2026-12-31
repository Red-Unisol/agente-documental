import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { leerEntorno, modelosElegidos } from "../../configuracion/entorno.js";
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
    expect(pedidos[0]).toMatchObject({ system: "Sos el asistente.", tool_choice: { type: "auto" }, output_config: { effort: "low" }, fallbacks: "default" });
    expect(pedidos[0]?.messages).toEqual([{ role: "user", content: "hola" }, { role: "system", content: "Antes de escribir la respuesta, llamá a la herramienta anotar_datos." }]);
    // La vuelta siguiente reenvía la respuesta tal cual, razonamiento incluido.
    expect(respuesta).toMatchObject({ original: [{ type: "thinking" }, { type: "tool_use" }] });
  });

  it("arma el historial con llamadas y resultados, y empieza siempre por la persona", async () => {
    const { cliente, pedidos } = clienteFalso({ content: [{ type: "text", text: " ¿De qué trabajás? " }] });
    const respuesta = await new ModeloConversacionalAnthropic(cliente, "claude-haiku-5-5").completar({
      sistema: "s",
      mensajes: [
        { rol: "asistente", texto: "Hola" },
        { rol: "usuario", texto: "" },
        { rol: "asistente_llama", llamadas: [{ id: "t1", nombre: "anotar_datos", argumentos: undefined }, { id: "t2", nombre: "pasar_a_persona", argumentos: {} }] },
        { rol: "resultado", llamadaId: "t1", nombre: "anotar_datos", resultado: { resultado: "falta" } },
        { rol: "resultado", llamadaId: "t2", nombre: "pasar_a_persona", resultado: { resultado: "derivado" } },
      ],
      herramientas: [],
    });
    expect(respuesta).toMatchObject({ tipo: "texto", texto: "¿De qué trabajás?" });
    expect(pedidos[0]?.messages).toEqual([
      { role: "user", content: "(comienzo del chat)" },
      { role: "assistant", content: "Hola" },
      { role: "user", content: "(sin texto)" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "anotar_datos", input: {} }, { type: "tool_use", id: "t2", name: "pasar_a_persona", input: {} }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: '{"resultado":"falta"}' },
          { type: "tool_result", tool_use_id: "t2", content: '{"resultado":"derivado"}' },
        ],
      },
    ]);
    expect(pedidos[0]).toMatchObject({ betas: ["thinking-binding-controls-2026-08-01"], thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } } });
    // Haiku no tiene respaldo automático: no se manda el parámetro.
    expect(pedidos[0]).not.toHaveProperty("fallbacks");
    expect(pedidos[0]).not.toHaveProperty("tools");
  });

  it("cuenta los tokens cacheados dentro de la entrada", async () => {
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
  const lectura = { legible: true, otrosDocumentos: ["dni", "dni"], liquidaciones: [{ periodo: { anio: 2026, mes: 10 }, empleador: "Ministerio", cuil: "20-12345678-6", dni: null, provincia: "Córdoba", sector: "publico", conHaberes: true, bruto: 1234567.89, apellido: "PEREZ", nombres: "JUAN" }], cbu: null };

  it("manda el PDF como documento, pide el formato y lo pasa a la lectura del dominio", async () => {
    const { cliente, pedidos } = clienteFalso({ content: [{ type: "text", text: JSON.stringify(lectura) }] });
    const resultado = await new LectorDeReciboAnthropic(cliente, "claude-opus-5-5").leer({ id: "a", nombre: "recibo.pdf", tipoMime: "application/pdf", bytes: new Uint8Array([1, 2]) } as never);
    expect(resultado.lectura).toMatchObject({ legible: true, otrosDocumentos: ["dni"], liquidaciones: [{ empleador: "Ministerio", dni: undefined, sector: "publico", bruto: 1234567.89, apellido: "PEREZ", nombres: "JUAN" }] });
    const pedido = pedidos[0] as { messages: { content: { type: string }[] }[]; output_config: { effort: string; format: { type: string } } };
    expect(pedido.messages[0]?.content[0]?.type).toBe("document");
    expect(pedido.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
    // Claude rechaza límites numéricos en el esquema.
    expect(JSON.stringify(pedido.output_config)).not.toMatch(/"(minimum|maximum)"/);
  });

  it("reenvía la respuesta original con razonamiento en la vuelta siguiente", async () => {
    const { cliente, pedidos } = clienteFalso({ content: [{ type: "text", text: "ok" }] });
    const original = [{ type: "thinking", thinking: "", signature: "firma" }, { type: "tool_use", id: "t1", name: "anotar_datos", input: {} }];
    await new ModeloConversacionalAnthropic(cliente, "claude-opus-5-5").completar({
      sistema: "s",
      mensajes: [{ rol: "usuario", texto: "hola" }, { rol: "asistente_llama", llamadas: [{ id: "t1", nombre: "anotar_datos", argumentos: {} }], original }, { rol: "resultado", llamadaId: "t1", nombre: "anotar_datos", resultado: {} }],
      herramientas: [],
    });
    expect((pedidos[0]?.messages as { content: unknown }[])[1]?.content).toEqual(original);
  });

  it("rechaza un tipo de imagen que Claude no lee", async () => {
    const { cliente } = clienteFalso({ content: [] });
    await expect(new LectorDeReciboAnthropic(cliente, "claude-opus-5-5").leer({ id: "a", nombre: "foto.heic", tipoMime: "image/heic", bytes: new Uint8Array([1]) } as never)).rejects.toThrow(/heic/);
  });
});

describe("elección de modelos", () => {
  it("usa Claude aunque en el servidor queden variables de OpenAI", () => {
    const entorno = leerEntorno({ AGENTE_PROVEEDOR: "openai", OPENAI_API_KEY: "k", OPENAI_MODELO_CONVERSACION: "otro", ANTHROPIC_API_KEY: "k" });
    expect(modelosElegidos(entorno)).toEqual({ conversacion: "claude-opus-5-5", lectura: "claude-opus-5-5" });
    expect(crearModelos(entorno).modelo).toBeInstanceOf(ModeloConversacionalAnthropic);
  });

  it("arma los adaptadores de Claude, sin segunda lectura si la variable va vacía", () => {
    const entorno = leerEntorno({ ANTHROPIC_API_KEY: "k", ANTHROPIC_MODELO_LECTURA_RESPALDO: "" });
    const modelos = crearModelos(entorno);
    expect(modelos.modelo).toBeInstanceOf(ModeloConversacionalAnthropic);
    expect(modelos.lector).toBeInstanceOf(LectorDeReciboAnthropic);
    expect(modelos.lectorDeRespaldo).toBeUndefined();
  });
});
