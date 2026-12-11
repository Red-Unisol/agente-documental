import type Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam, BetaMessageParam, BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { todasLasHerramientas } from "../../dominio/agente/herramientas.js";
import type { MensajeParaElModelo, ModeloConversacional, PeticionAlModelo, RespuestaDelModelo } from "../../puertos/modelo-conversacional.js";
import { esquemaJsonDe } from "../compartido/lectura.js";
import { BETA_RESPALDO, conRespaldo, type Esfuerzo, exigirRespuestaCompleta, medirUso } from "./cliente.js";

// El razonamiento del modelo cuenta dentro de este tope.
const MAXIMO_DE_TOKENS = 8000;
// Dentro de un turno, el prompt del pedido cambia después de anotar datos. Un razonamiento que ya no
// corresponde se descarta en vez de dar error.
const BETA_RAZONAMIENTO = "thinking-binding-controls-2026-08-01";

export class ModeloConversacionalAnthropic implements ModeloConversacional {
  constructor(
    private readonly cliente: Anthropic,
    private readonly modelo: string,
    private readonly esfuerzo: Esfuerzo = "low",
  ) {}

  async completar(peticion: PeticionAlModelo): Promise<RespuestaDelModelo> {
    const inicio = performance.now();
    const respuesta = await this.cliente.beta.messages.create({
      model: this.modelo,
      max_tokens: MAXIMO_DE_TOKENS,
      system: peticion.sistema,
      messages: aMensajesDeClaude(peticion.mensajes, peticion.herramientaObligatoria),
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      output_config: { effort: this.esfuerzo },
      cache_control: { type: "ephemeral" },
      ...(peticion.herramientas.length > 0 && { tools: peticion.herramientas.map(aHerramientaDeClaude), tool_choice: { type: "auto" } }),
      betas: conRespaldo(this.modelo) ? [BETA_RAZONAMIENTO, BETA_RESPALDO] : [BETA_RAZONAMIENTO],
      ...(conRespaldo(this.modelo) && { fallbacks: "default" as const }),
    });
    exigirRespuestaCompleta(respuesta.stop_reason, this.modelo);
    const uso = medirUso(respuesta.model || this.modelo, respuesta.usage, inicio);

    const llamadas = respuesta.content.flatMap((bloque) => (bloque.type === "tool_use" ? [{ id: bloque.id, nombre: bloque.name, argumentos: bloque.input }] : []));
    if (llamadas.length > 0) return { tipo: "llamadas", llamadas, original: respuesta.content, uso };
    const texto = respuesta.content.flatMap((bloque) => (bloque.type === "text" ? [bloque.text] : [])).join("\n");
    return { tipo: "texto", texto: texto.trim(), uso };
  }
}

// La respuesta con llamadas se reenvía tal cual vino (con su razonamiento), como pide la API. Los
// resultados de una misma vuelta van juntos en un solo mensaje.
export function aMensajesDeClaude(mensajes: MensajeParaElModelo[], herramientaObligatoria?: string): BetaMessageParam[] {
  const convertidos: BetaMessageParam[] = [];
  for (const mensaje of mensajes) {
    const anterior = convertidos.at(-1);
    switch (mensaje.rol) {
      case "usuario":
        convertidos.push({ role: "user", content: mensaje.texto || "(sin texto)" });
        break;
      case "asistente":
        convertidos.push({ role: "assistant", content: mensaje.texto || "(sin texto)" });
        break;
      case "asistente_llama":
        convertidos.push({
          role: "assistant",
          content: Array.isArray(mensaje.original)
            ? (mensaje.original as BetaContentBlockParam[])
            : mensaje.llamadas.map((llamada) => ({ type: "tool_use", id: llamada.id, name: llamada.nombre, input: comoObjeto(llamada.argumentos) })),
        });
        break;
      case "resultado": {
        const resultado: BetaContentBlockParam = { type: "tool_result", tool_use_id: mensaje.llamadaId, content: JSON.stringify(mensaje.resultado) };
        if (anterior?.role === "user" && Array.isArray(anterior.content) && anterior.content.every((b) => b.type === "tool_result")) anterior.content.push(resultado);
        else convertidos.push({ role: "user", content: [resultado] });
        break;
      }
    }
  }
  // La API exige que la conversación empiece con la persona.
  if (convertidos[0]?.role === "assistant") convertidos.unshift({ role: "user", content: "(comienzo del chat)" });
  // Claude no deja forzar una herramienta con el razonamiento encendido: se le pide con un mensaje de sistema
  // al final, que no cambia el prompt (y así no se pierde la caché).
  if (herramientaObligatoria) convertidos.push({ role: "system", content: `Antes de escribir la respuesta, llamá a la herramienta ${herramientaObligatoria}.` });
  return convertidos;
}

function aHerramientaDeClaude(nombre: keyof typeof todasLasHerramientas): BetaTool {
  const definicion = todasLasHerramientas[nombre];
  return { name: nombre, description: definicion.descripcion, input_schema: esquemaJsonDe(definicion.argumentos) as BetaTool["input_schema"] };
}

function comoObjeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}
