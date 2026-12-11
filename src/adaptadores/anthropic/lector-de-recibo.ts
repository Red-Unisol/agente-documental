import type Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import type { LectorDeRecibo, ResultadoDeLectura } from "../../puertos/lector-de-recibo.js";
import { aLectura, esquemaDeLectura, esquemaJsonDe, INSTRUCCIONES_DE_LECTURA } from "../compartido/lectura.js";
import { type Esfuerzo, exigirRespuestaCompleta, medirUso, respaldoPorRechazo } from "./cliente.js";

const MAXIMO_DE_TOKENS = 16000;
const IMAGENES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type TipoDeImagen = (typeof IMAGENES)[number];

export class LectorDeReciboAnthropic implements LectorDeRecibo {
  constructor(
    private readonly cliente: Anthropic,
    private readonly modelo: string,
    private readonly esfuerzo: Esfuerzo = "medium",
  ) {}

  async leer(archivo: Archivo): Promise<ResultadoDeLectura> {
    const inicio = performance.now();
    const respuesta = await this.cliente.beta.messages.create({
      model: this.modelo,
      max_tokens: MAXIMO_DE_TOKENS,
      system: INSTRUCCIONES_DE_LECTURA,
      messages: [{ role: "user", content: [contenidoDe(archivo), { type: "text", text: "Leé este archivo." }] }],
      output_config: { effort: this.esfuerzo, format: { type: "json_schema", schema: esquemaJsonDe(esquemaDeLectura) } },
      ...respaldoPorRechazo(this.modelo),
    });
    exigirRespuestaCompleta(respuesta.stop_reason, this.modelo);
    const texto = respuesta.content.flatMap((bloque) => (bloque.type === "text" ? [bloque.text] : [])).join("");
    return { lectura: aLectura(texto), uso: medirUso(respuesta.model || this.modelo, respuesta.usage, inicio) };
  }
}

function contenidoDe(archivo: Archivo): BetaContentBlockParam {
  const data = Buffer.from(archivo.bytes).toString("base64");
  if (archivo.tipoMime === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  if (!IMAGENES.includes(archivo.tipoMime as TipoDeImagen)) throw new Error(`Claude no lee archivos ${archivo.tipoMime}`);
  return { type: "image", source: { type: "base64", media_type: archivo.tipoMime as TipoDeImagen, data } };
}
