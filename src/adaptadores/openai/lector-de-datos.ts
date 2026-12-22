import type OpenAI from "openai";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import type { LectorDeDatos } from "../../puertos/lector-de-datos.js";
import { esquemaJsonDe } from "../compartido/lectura.js";
import { aDatos, esquemaDeDatos, INSTRUCCIONES_DE_LECTURA_DE_DATOS, limitesDeLectura } from "../compartido/lectura-de-datos.js";
import { medirUso, parametrosDeGeneracion } from "./cliente.js";
import { contenidoDe } from "./lector-de-recibo.js";

export class LectorDeDatosOpenAI implements LectorDeDatos {
  constructor(
    private readonly cliente: OpenAI,
    private readonly modelo: string,
  ) {}

  async leer(archivo: Archivo) {
    const inicio = performance.now();
    const respuesta = await this.cliente.chat.completions.create({
      model: this.modelo,
      ...parametrosDeGeneracion(this.modelo, 0),
      messages: [
        { role: "system", content: INSTRUCCIONES_DE_LECTURA_DE_DATOS },
        { role: "user", content: [{ type: "text", text: "Leé este archivo." }, contenidoDe(archivo)] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "datos_del_archivo", strict: true, schema: esquemaJsonDe(esquemaDeDatos) } },
    }, limitesDeLectura());
    return { datos: aDatos(respuesta.choices[0]?.message.content ?? "{}"), uso: medirUso(this.modelo, respuesta.usage, inicio) };
  }
}
