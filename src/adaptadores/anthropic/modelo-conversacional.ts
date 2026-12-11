import type Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam, BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { todasLasHerramientas } from "../../dominio/agente/herramientas.js";
import type { MensajeParaElModelo, ModeloConversacional, PeticionAlModelo, RespuestaDelModelo } from "../../puertos/modelo-conversacional.js";
import { esquemaJsonDe } from "../compartido/lectura.js";
import { type Esfuerzo, exigirRespuestaCompleta, medirUso, respaldoPorRechazo } from "./cliente.js";

// El razonamiento del modelo cuenta dentro de este tope.
const MAXIMO_DE_TOKENS = 8000;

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
      system: sistemaDe(peticion),
      messages: aMensajesDeClaude(peticion.mensajes),
      output_config: { effort: this.esfuerzo },
      cache_control: { type: "ephemeral" },
      ...(peticion.herramientas.length > 0 && { tools: peticion.herramientas.map(aHerramientaDeClaude), tool_choice: { type: "auto" } }),
      ...respaldoPorRechazo(this.modelo),
    });
    exigirRespuestaCompleta(respuesta.stop_reason, this.modelo);
    const uso = medirUso(respuesta.model || this.modelo, respuesta.usage, inicio);

    const llamadas = respuesta.content.flatMap((bloque) => (bloque.type === "tool_use" ? [{ id: bloque.id, nombre: bloque.name, argumentos: bloque.input }] : []));
    if (llamadas.length > 0) return { tipo: "llamadas", llamadas, uso };
    const texto = respuesta.content.flatMap((bloque) => (bloque.type === "text" ? [bloque.text] : [])).join("\n");
    return { tipo: "texto", texto: texto.trim(), uso };
  }
}

// Varios modelos de Claude no aceptan que se los obligue a usar una herramienta, y con razonamiento
// encendido ninguno: se les pide por las instrucciones.
function sistemaDe(peticion: PeticionAlModelo): string {
  if (!peticion.herramientaObligatoria) return peticion.sistema;
  return `${peticion.sistema}\n\nANTES DE ESCRIBIR LA RESPUESTA llamá a la herramienta ${peticion.herramientaObligatoria}.`;
}

// El razonamiento no se reenvía: el agente rearma el historial en cada vuelta, y la API acepta un
// historial sin ningún bloque de razonamiento.
export function aMensajesDeClaude(mensajes: MensajeParaElModelo[]): BetaMessageParam[] {
  const convertidos: BetaMessageParam[] = mensajes.map((mensaje) => {
    switch (mensaje.rol) {
      case "usuario":
        return { role: "user", content: mensaje.texto || "(sin texto)" };
      case "asistente":
        return { role: "assistant", content: mensaje.texto || "(sin texto)" };
      case "asistente_llama":
        return {
          role: "assistant",
          content: mensaje.llamadas.map((llamada) => ({ type: "tool_use", id: llamada.id, name: llamada.nombre, input: comoObjeto(llamada.argumentos) })),
        };
      case "resultado":
        return { role: "user", content: [{ type: "tool_result", tool_use_id: mensaje.llamadaId, content: JSON.stringify(mensaje.resultado) }] };
    }
  });
  // La API exige que la conversación empiece con la persona.
  return convertidos[0]?.role === "assistant" ? [{ role: "user", content: "(comienzo del chat)" }, ...convertidos] : convertidos;
}

function aHerramientaDeClaude(nombre: keyof typeof todasLasHerramientas): BetaTool {
  const definicion = todasLasHerramientas[nombre];
  return { name: nombre, description: definicion.descripcion, input_schema: esquemaJsonDe(definicion.argumentos) as BetaTool["input_schema"] };
}

function comoObjeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}
