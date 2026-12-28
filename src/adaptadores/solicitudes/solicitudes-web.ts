import { z } from "zod";

const TIEMPO_MAXIMO_MS = 90_000; // El alta consulta Vimarx y guarda el archivo.
const ESPERAS_MS = [10_000, 60_000];

export interface PedidoDeSolicitud {
  negociacionId: string;
  /** Usuario de Bitrix a cuyo nombre queda: el del agente, vinculado a un vendedor en Solicitudes Web. */
  vendedorBitrixId: string;
  lineaNexo: string;
  /** El celular va como lo guarda Solicitudes Web: +54 y 10 dígitos. */
  titular: { nombre: string; apellido: string; cuit: string; fechaNacimiento?: string; celular?: string; cbu?: string; email?: string };
  /** El bruto del recibo aceptado. */
  montoRecibo?: number;
  /** El que dio la persona por chat; Solicitudes Web busca la localidad entre las de Vimarx. */
  domicilio?: { calle: string; numero?: string; localidad: string; provincia?: string };
  recibo: { nombre: string; contenidoBase64: string };
  constanciaCbu?: { nombre: string; contenidoBase64: string };
}

const esquemaDeRespuesta = z.object({
  resultado: z.enum(["creada", "ya_existe", "no_creada", "en_proceso"]),
  motivo: z.string().optional(),
  // Si quedó enviada a Riesgo; un Solicitudes Web sin el envío no lo manda.
  enviada: z.boolean().optional(),
  motivoEnvio: z.string().optional(),
  solicitudId: z.string().optional(),
});

/**
 * Alta de la solicitud en Solicitudes Web (redunisol-platform, módulo nexo-integration). Repetir el pedido es
 * seguro: hay una sola solicitud por negociación, así que lo que falla por un rato se reintenta.
 */
export class SolicitudesWeb {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly esperar: (ms: number) => Promise<void> = (ms) => new Promise((listo) => setTimeout(listo, ms)),
  ) {}

  /** Id de la solicitud creada (o que ya existía). Falla con el motivo, sin datos de la persona. */
  async crear(pedido: PedidoDeSolicitud): Promise<string> {
    for (const espera of [...ESPERAS_MS, undefined]) {
      const intento = await this.intentar(pedido);
      if ("solicitudId" in intento) return intento.solicitudId;
      if (!intento.reintentar || espera === undefined) throw new Error(intento.motivo);
      await this.esperar(espera);
    }
    throw new Error("sin respuesta");
  }

  private async intentar(pedido: PedidoDeSolicitud): Promise<{ solicitudId: string } | { motivo: string; reintentar: boolean }> {
    let respuesta: Response;
    try {
      respuesta = await fetch(new URL("/integrations/nexo/v1/solicitudes", this.url), {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(pedido),
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
      });
    } catch {
      return { motivo: "no respondió", reintentar: true };
    }
    if (!respuesta.ok) return { motivo: `respondió ${respuesta.status}`, reintentar: respuesta.status >= 500 };
    const cuerpo = esquemaDeRespuesta.safeParse(await respuesta.json().catch(() => undefined));
    if (!cuerpo.success) return { motivo: "respuesta inválida", reintentar: false };
    const { resultado, motivo, solicitudId, enviada, motivoEnvio } = cuerpo.data;
    // Cargada pero sin enviar a Riesgo: es una falla para el agente (pasa el caso a un vendedor), sin reintento.
    if (solicitudId && enviada === false) return { motivo: `cargada pero no enviada a Riesgo: ${motivoEnvio ?? "sin motivo"}`, reintentar: false };
    if (solicitudId && (resultado === "creada" || resultado === "ya_existe")) return { solicitudId };
    return { motivo: motivo ?? resultado, reintentar: resultado === "en_proceso" };
  }
}
