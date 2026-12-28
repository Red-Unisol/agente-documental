import { z } from "zod";
import type { BusquedaDeLocalidad, CorreccionDeSolicitud, EstadoDeSolicitud, GestionDeSolicitudes, ResultadoDeCorreccion, ResultadoDeDesestimar } from "../../puertos/solicitudes.js";

const TIEMPO_MAXIMO_MS = 90_000; // El alta consulta Vimarx y guarda el archivo.
const TIEMPO_MAXIMO_CONSULTA_MS = 15_000;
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
  domicilio?: { calle: string; numero?: string; localidad: string; localidadId?: string; provincia?: string };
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

const esquemaDeEstado = z.object({ resultado: z.enum(["ok", "sin_solicitud"]), estado: z.string().optional(), cupo: z.boolean().optional(),
  revision: z.object({ id: z.string(), comentario: z.string(), desde: z.string().nullable(), vez: z.number() }).optional(),
});
const esquemaDeCorreccion = z.object({ resultado: z.enum(["reenviada", "en_proceso", "no_corresponde", "localidad_no_encontrada", "sin_solicitud", "no_se_pudo"]), motivo: z.string().optional() });
const esquemaDeDesestimar = z.object({ resultado: z.enum(["desestimada", "en_proceso", "no_corresponde", "sin_solicitud", "no_se_pudo"]), motivo: z.string().optional(), estado: z.string().optional() });
const esquemaDeEnlace = z.object({
  resultado: z.enum(["ok", "sin_solicitud", "no_preaprobada", "sin_cupo"]),
  url: z.string().url().optional(),
  venceEn: z.string().datetime().optional(),
});

const localidad = z.object({ id: z.string(), nombre: z.string() });
const esquemaDeLocalidad = z.discriminatedUnion("resultado", [
  z.object({ resultado: z.literal("encontrada"), localidad }),
  z.object({ resultado: z.literal("parecidas"), opciones: z.array(localidad).min(1) }),
  z.object({ resultado: z.literal("ninguna") }),
]);

type Accion = "estado" | "enlace" | "correccion" | "desestimar";

/**
 * Alta de la solicitud en Solicitudes Web (redunisol-platform, módulo nexo-integration). Repetir el pedido es
 * seguro: hay una sola solicitud por negociación, así que lo que falla por un rato se reintenta.
 */
export class SolicitudesWeb implements GestionDeSolicitudes {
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

  /** Si Riesgo ya preaprobó la solicitud que creó el agente y cargó el cupo: se le puede mandar el enlace. */
  async estaPreaprobada(negociacionId: string): Promise<boolean> {
    const { resultado, estado, cupo } = esquemaDeEstado.parse(await this.consultar(negociacionId, "estado", "GET"));
    return resultado === "ok" && estado === "PreAprobada" && cupo === true;
  }

  /** En qué está la solicitud que creó el agente y, si Riesgo la devolvió, qué pidió. */
  async estado(negociacionId: string): Promise<EstadoDeSolicitud | undefined> {
    const { resultado, estado, revision } = esquemaDeEstado.parse(await this.consultar(negociacionId, "estado", "GET"));
    return resultado === "ok" && estado ? { estado, ...(revision && { revision }) } : undefined;
  }

  /** Carga lo que mandó la persona y la devuelve a Riesgo. Repetirlo es seguro: no duplica archivos ni reenvíos. */
  async corregir(negociacionId: string, c: CorreccionDeSolicitud): Promise<ResultadoDeCorreccion> {
    const { revisionId, documentos, montoRecibo, domicilio, cbu, celular, email } = c;
    const cuerpo = {
      revisionId,
      documentos: documentos.map(({ tipo, archivo }) => ({ tipo, nombre: archivo.nombre, contenidoBase64: Buffer.from(archivo.bytes).toString("base64") })),
      titular: { ...(cbu && { cbu }), ...(celular && { celular }), ...(email && { email }) },
      ...(domicilio && { domicilio }),
      ...(montoRecibo !== undefined && { montoRecibo }),
    };
    const respuesta = await this.pedir(negociacionId, "correccion", "POST", cuerpo);
    // Un dato o archivo que no aceptó: repetirlo da lo mismo.
    if (respuesta.status === 400) return { resultado: "no_se_pudo", motivo: "no aceptó un dato o un archivo" };
    const { resultado, motivo } = esquemaDeCorreccion.parse(await this.cuerpoDe(respuesta, "correccion"));
    if (resultado === "no_se_pudo") return { resultado, motivo: motivo ?? "sin motivo" };
    if (resultado === "sin_solicitud") return { resultado: "no_se_pudo", motivo: "no encontró la solicitud" };
    return { resultado };
  }

  /** La persona no quiere seguir. */
  async desestimar(negociacionId: string): Promise<ResultadoDeDesestimar> {
    const { resultado, motivo, estado } = esquemaDeDesestimar.parse(await this.consultar(negociacionId, "desestimar", "POST"));
    return resultado === "desestimada" ? { resultado } : { resultado: "no_se_pudo", motivo: motivo ?? (estado ? `está en ${estado}` : resultado) };
  }

  /** Un enlace nuevo para que la persona elija monto y cuotas; los anteriores dejan de valer. */
  async pedirEnlace(negociacionId: string): Promise<{ url: string; venceEn: string } | undefined> {
    const { resultado, url, venceEn } = esquemaDeEnlace.parse(await this.consultar(negociacionId, "enlace", "POST"));
    return resultado === "ok" && url && venceEn ? { url, venceEn } : undefined;
  }

  async buscarLocalidad(texto: string, provincia: string): Promise<BusquedaDeLocalidad> {
    const consulta = new URLSearchParams({ texto, ...(provincia && { provincia }) });
    const respuesta = await fetch(new URL(`/integrations/nexo/v1/localidades?${consulta}`, this.url), {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(TIEMPO_MAXIMO_CONSULTA_MS),
    });
    if (!respuesta.ok) throw new Error(`Solicitudes Web respondió ${respuesta.status} a localidades`);
    const r = esquemaDeLocalidad.parse(await respuesta.json());
    return r.resultado === "parecidas" ? { resultado: r.resultado, opciones: r.opciones.map((o) => o.nombre.trim()) } : r;
  }

  // Sin reintentos: quien llama vuelve a preguntar en la revisión siguiente.
  private async consultar(negociacionId: string, que: Accion, method: "GET" | "POST"): Promise<unknown> {
    return this.cuerpoDe(await this.pedir(negociacionId, que, method), que);
  }

  private pedir(negociacionId: string, que: Accion, method: "GET" | "POST", cuerpo?: unknown): Promise<Response> {
    return fetch(new URL(`/integrations/nexo/v1/solicitudes/${encodeURIComponent(negociacionId)}/${que}`, this.url), {
      method,
      headers: { Authorization: `Bearer ${this.token}`, ...(cuerpo !== undefined && { "Content-Type": "application/json" }) },
      ...(cuerpo !== undefined && { body: JSON.stringify(cuerpo) }),
      signal: AbortSignal.timeout(que === "correccion" ? TIEMPO_MAXIMO_MS : TIEMPO_MAXIMO_CONSULTA_MS),
    });
  }

  private async cuerpoDe(respuesta: Response, que: Accion): Promise<unknown> {
    if (!respuesta.ok) throw new Error(`Solicitudes Web respondió ${respuesta.status} a ${que}`);
    return respuesta.json();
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
