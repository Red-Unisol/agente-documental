import { z } from "zod";

const TIEMPO_MAXIMO_MS = 15_000;

/** documentacion_ok: el recibo quedó cargado y sigue la oferta. derivada: el agente no pudo resolverla. */
export type ResultadoDeDevolucion = "documentacion_ok" | "derivada";

const esquemaDeRespuesta = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("recibida"), gestion: z.number() }),
  z.object({ tipo: z.literal("no_corresponde") }),
]);

/**
 * Le devuelve a Nexo la gestión que el reparto le dio al agente (apps/nexo/reparto/views.py), y Nexo la
 * reparte entre los vendedores con sus reglas de siempre. «no_corresponde»: Nexo no se la había dado al
 * agente (por ejemplo, alguien se la asignó a mano), así que no la reparte.
 */
export class DevolucionANexo {
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  async devolver(negociacionId: string, resultado: ResultadoDeDevolucion): Promise<"recibida" | "no_corresponde"> {
    const respuesta = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ negociacion: Number(negociacionId), resultado }),
      signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
    });
    if (!respuesta.ok) throw new Error(`Nexo respondió ${respuesta.status}`);
    return esquemaDeRespuesta.parse(await respuesta.json()).tipo;
  }
}
