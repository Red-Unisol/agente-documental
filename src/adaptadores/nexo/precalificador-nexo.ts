import { z } from "zod";
import type { DatosDelPedido } from "../../dominio/pedido/pedido-de-datos.js";
import type { CausaDePase, Precalificacion, Precalificador } from "../../puertos/precalificador.js";

const TIEMPO_MAXIMO_MS = 15_000;
// Cómo llama Nexo a cada dato (apps/nexo/gestiones/agente.py).
const CAMPOS = { situacion_laboral: "situacionLaboral", provincia: "provincia", organismo: "organismo", banco: "banco", cuil: "cuil" } as const;
const NOMBRES = ["situacion_laboral", "provincia", "organismo", "banco", "cuil"] as const;

const esquemaDeRespuesta = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("faltan"), campos: z.tuple([z.enum(NOMBRES)], z.enum(NOMBRES)) }),
  z.object({ tipo: z.literal("recibida") }),
  z.object({ tipo: z.literal("derivada") }),
  z.object({ tipo: z.literal("no_corresponde"), motivo: z.string() }),
]);

/** Nexo de verdad. El pedido se identifica con la gestión de Nexo: repetirlo no hace nada dos veces. */
export class PrecalificadorNexo implements Precalificador {
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  async precalificar(gestion: string, datos: DatosDelPedido): Promise<Precalificacion> {
    const respuesta = await this.enviar(gestion, datos);
    switch (respuesta.tipo) {
      case "faltan": {
        const [primero, ...resto] = respuesta.campos;
        return { tipo: "faltan", campos: [CAMPOS[primero], ...resto.map((campo) => CAMPOS[campo])] };
      }
      case "recibida":
        return { tipo: "recibida" };
      case "derivada":
      case "no_corresponde":
        // Ya lo sigue Nexo o una persona: el agente no tiene nada más que hacer.
        return { tipo: "ajeno" };
    }
  }

  async pasarAPersona(gestion: string, datos: DatosDelPedido, causa: CausaDePase): Promise<"persona" | "nexo"> {
    const { tipo } = await this.enviar(gestion, datos, causa);
    return tipo === "recibida" ? "nexo" : "persona";
  }

  private async enviar(gestion: string, datos: DatosDelPedido, causa?: CausaDePase) {
    const respuesta = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ gestion: Number(gestion), datos: datosParaNexo(datos), ...(causa && { pasar_a_persona: causa }) }),
      signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
    });
    if (!respuesta.ok) throw new Error(`Nexo respondió ${respuesta.status}`);
    return esquemaDeRespuesta.parse(await respuesta.json());
  }
}

/** Nexo rechaza los valores que no conoce. «Jubilado» a secas es uno: todavía no se sabe quién le paga. La caja municipal
 * y las fuerzas federales tampoco los tiene como organismo: ya los dice la situación laboral. */
export function datosParaNexo({ situacionLaboral, organismo, ...resto }: DatosDelPedido) {
  return { ...resto, ...(organismo && organismo !== "caja_municipal" && organismo !== "fuerzas_federales" && { organismo }), ...(situacionLaboral && situacionLaboral !== "Jubilado" && { situacion_laboral: situacionLaboral }) };
}
