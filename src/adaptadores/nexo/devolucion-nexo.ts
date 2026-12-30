import { z } from "zod";

const TIEMPO_MAXIMO_MS = 15_000;

/**
 * documentacion_ok: el recibo quedó cargado y sigue la oferta. derivada: el agente no pudo resolverla. cobranzas y
 * beneficios: la persona pregunta por algo que atiende ese equipo.
 */
export type ResultadoDeDevolucion = "documentacion_ok" | "derivada" | "cobranzas" | "beneficios";

const esquemaDeRespuesta = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("recibida"), gestion: z.number() }),
  z.object({ tipo: z.literal("no_corresponde") }),
]);

const esquemaDelRetorno = z.object({ tipo: z.enum(["pedida", "enviada", "no_se_pudo", "ventana_abierta", "no_corresponde"]) });
export type ResultadoDelRetorno = z.infer<typeof esquemaDelRetorno>["tipo"];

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
    return esquemaDeRespuesta.parse(await this.pedir(this.url, { negociacion: Number(negociacionId), resultado })).tipo;
  }

  /**
   * Que Nexo le mande a la persona la plantilla de retorno, porque WhatsApp ya no deja que el agente le escriba. La
   * gestión sigue con el agente. Repetir el pedido no manda otra: dice si ya salió («enviada»), si falta saberlo («pedida»)
   * o si WhatsApp no la aceptó («no_se_pudo»). La ruta está al lado de la de devoluciones.
   */
  async pedirRetorno(negociacionId: string): Promise<ResultadoDelRetorno> {
    const url = new URL("retorno", this.url).toString();
    return esquemaDelRetorno.parse(await this.pedir(url, { negociacion: Number(negociacionId) })).tipo;
  }

  private async pedir(url: string, cuerpo: Record<string, unknown>): Promise<unknown> {
    const respuesta = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
    });
    if (!respuesta.ok) throw new Error(`Nexo respondió ${respuesta.status}`);
    return respuesta.json();
  }
}
