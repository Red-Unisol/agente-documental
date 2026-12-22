import type Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { BetaContentBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import type { LectorDeRecibo, ResultadoDeLectura } from "../../puertos/lector-de-recibo.js";
import { aLectura, esquemaDeLectura, esquemaJsonDe, INSTRUCCIONES_DE_LECTURA } from "../compartido/lectura.js";
import { BETA_RESPALDO, conRespaldo, type Esfuerzo, exigirRespuestaCompleta, medirUso } from "./cliente.js";

const MAXIMO_DE_TOKENS = 16000;
// Claude no acepta en el esquema límites numéricos (mínimo, máximo): el SDK los pasa a la descripción.
// El rango igual se controla al leer la respuesta (aLectura).
const ESQUEMA = transformJSONSchema(esquemaJsonDe(esquemaDeLectura));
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
      output_config: { effort: this.esfuerzo, format: { type: "json_schema", schema: ESQUEMA } },
      ...(conRespaldo(this.modelo) && { betas: [BETA_RESPALDO], fallbacks: "default" as const }),
    });
    exigirRespuestaCompleta(respuesta.stop_reason, this.modelo);
    const texto = respuesta.content.flatMap((bloque) => (bloque.type === "text" ? [bloque.text] : [])).join("");
    return { lectura: aLectura(texto), uso: medirUso(respuesta.model || this.modelo, respuesta.usage, inicio) };
  }
}

export function contenidoDe(archivo: Archivo): BetaContentBlockParam {
  const data = Buffer.from(archivo.bytes).toString("base64");
  if (archivo.tipoMime === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  const tipo = archivo.tipoMime === "image/jpg" ? "image/jpeg" : archivo.tipoMime;
  if (!IMAGENES.includes(tipo as TipoDeImagen)) throw new Error(`Claude no lee archivos ${archivo.tipoMime}`);
  return { type: "image", source: { type: "base64", media_type: tipo as TipoDeImagen, data } };
}
