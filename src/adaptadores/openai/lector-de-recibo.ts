import type OpenAI from "openai";
import type { ChatCompletionContentPart } from "openai/resources/chat/completions";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import type { LectorDeRecibo, ResultadoDeLectura } from "../../puertos/lector-de-recibo.js";
import { aLectura, esquemaDeLectura, esquemaJsonDe, INSTRUCCIONES_DE_LECTURA } from "../compartido/lectura.js";
import { medirUso, parametrosDeGeneracion } from "./cliente.js";

export class LectorDeReciboOpenAI implements LectorDeRecibo {
  constructor(
    private readonly cliente: OpenAI,
    private readonly modelo: string,
  ) {}

  async leer(archivo: Archivo): Promise<ResultadoDeLectura> {
    const inicio = performance.now();
    const respuesta = await this.cliente.chat.completions.create({
      model: this.modelo,
      ...parametrosDeGeneracion(this.modelo, 0),
      messages: [
        { role: "system", content: INSTRUCCIONES_DE_LECTURA },
        { role: "user", content: [{ type: "text", text: "Leé este archivo." }, contenidoDe(archivo)] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "lectura_de_documento", strict: true, schema: esquemaJsonDe(esquemaDeLectura) } },
    });
    const lectura = aLectura(respuesta.choices[0]?.message.content ?? "{}");
    return { lectura, uso: medirUso(this.modelo, respuesta.usage, inicio) };
  }
}

export function contenidoDe(archivo: Archivo): ChatCompletionContentPart {
  const base64 = Buffer.from(archivo.bytes).toString("base64");
  if (archivo.tipoMime === "application/pdf") {
    return { type: "file", file: { filename: archivo.nombre, file_data: `data:application/pdf;base64,${base64}` } };
  }
  return { type: "image_url", image_url: { url: `data:${archivo.tipoMime};base64,${base64}`, detail: "high" } };
}
