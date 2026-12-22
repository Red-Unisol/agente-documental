import type Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import type { LectorDeDatos } from "../../puertos/lector-de-datos.js";
import { esquemaJsonDe } from "../compartido/lectura.js";
import { aDatos, esquemaDeDatos, INSTRUCCIONES_DE_LECTURA_DE_DATOS, limitesDeLectura } from "../compartido/lectura-de-datos.js";
import { BETA_RESPALDO, conRespaldo, type Esfuerzo, exigirRespuestaCompleta, medirUso } from "./cliente.js";
import { contenidoDe } from "./lector-de-recibo.js";

const MAXIMO_DE_TOKENS = 8000;
const ESQUEMA = transformJSONSchema(esquemaJsonDe(esquemaDeDatos));

export class LectorDeDatosAnthropic implements LectorDeDatos {
  constructor(
    private readonly cliente: Anthropic,
    private readonly modelo: string,
    private readonly esfuerzo: Esfuerzo = "medium",
  ) {}

  async leer(archivo: Archivo) {
    const inicio = performance.now();
    const respuesta = await this.cliente.beta.messages.create({
      model: this.modelo,
      max_tokens: MAXIMO_DE_TOKENS,
      system: INSTRUCCIONES_DE_LECTURA_DE_DATOS,
      messages: [{ role: "user", content: [contenidoDe(archivo), { type: "text", text: "Leé este archivo." }] }],
      output_config: { effort: this.esfuerzo, format: { type: "json_schema", schema: ESQUEMA } },
      ...(conRespaldo(this.modelo) && { betas: [BETA_RESPALDO], fallbacks: "default" as const }),
    }, limitesDeLectura());
    exigirRespuestaCompleta(respuesta.stop_reason, this.modelo);
    const texto = respuesta.content.flatMap((bloque) => (bloque.type === "text" ? [bloque.text] : [])).join("");
    return { datos: aDatos(texto), uso: medirUso(respuesta.model || this.modelo, respuesta.usage, inicio) };
  }
}
