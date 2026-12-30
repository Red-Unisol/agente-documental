import { crearModelos } from "../adaptadores/modelos.js";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojDelSistema, RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { atenderMensaje, type ResultadoDeAtencion } from "../aplicacion/atender-mensaje.js";
import { configuracionInicial } from "../aplicacion/configuracion-inicial.js";
import { clasificarRevision, conAvisoDeRechazo, conCorreccionPedida, pasarAVendedor } from "../aplicacion/correccion-de-riesgo.js";
import type { GestionDeSolicitudes } from "../puertos/solicitudes.js";
import { conEnlace, conPlantilla } from "../aplicacion/enlace-del-prestamo.js";
import type { Dependencias } from "../aplicacion/dependencias.js";
import { leerEntorno } from "../configuracion/entorno.js";
import { type Archivo, conMensaje, type Conversacion, nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion, Ficha } from "../dominio/tipos.js";

const TIPOS_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".pdf": "application/pdf", ".ogg": "audio/ogg", ".wav": "audio/wav" };

export interface Simulacion {
  conversacionId: string;
  crm: CrmSimulado;
  enviar(texto: string, rutaDeArchivo?: string): Promise<ResultadoDeAtencion>;
  conversacion(): Promise<Conversacion>;
}

export async function iniciarSimulacion(ficha: Ficha, hoy?: Date, negociacion?: EstadoDeNegociacion, conEnlaceDelPrestamo = false, riesgo?: DecisionDeRiesgo, previos: { de: "socio" | "equipo"; texto: string }[] = []): Promise<Simulacion> {
  const entorno = leerEntorno();
  const crm = new CrmSimulado(negociacion);
  crm.bajarRecibo = ({ ruta }) => cargarArchivo(ruta);
  const conversaciones = new ConversacionesEnMemoria();
  const dependencias: Dependencias = {
    ...crearModelos(entorno),
    crm,
    solicitudes: solicitudesSimuladas,
    conversaciones,
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: hoy ? new RelojFijo(hoy) : new RelojDelSistema(),
  };
  const conversacionId = "simulada";
  const nueva = previos.reduce(
    (conversacion, { de, texto }) => conMensaje(conversacion, { ...(de === "socio" ? { direccion: "entrante" as const } : { direccion: "saliente" as const, autor: "equipo" as const }), texto, at: dependencias.reloj.ahora() }),
    nuevaConversacion(conversacionId, "chat-simulado", ficha),
  );
  await conversaciones.guardar(conEnlaceDelPrestamo ? preaprobada(nueva, dependencias.reloj.ahora()) : riesgo ? await conDecision(nueva, riesgo, dependencias) : nueva);

  return {
    conversacionId,
    crm,
    async enviar(texto, rutaDeArchivo) {
      const archivo = rutaDeArchivo ? await cargarArchivo(rutaDeArchivo) : undefined;
      return atenderMensaje({ conversacionId, texto, ...(archivo && { archivos: [archivo] }) }, dependencias);
    },
    async conversacion() {
      const actual = await conversaciones.obtener(conversacionId);
      if (!actual) throw new Error("La conversación simulada no existe");
      return actual;
    },
  };
}

// La charla arranca con la solicitud ya decidida por Riesgo: devuelta con ese comentario, o rechazada.
export type DecisionDeRiesgo = { decision: "revisar"; comentario: string } | { decision: "rechazada" } | { decision: "en_analisis" } | { decision: "preaprobada_con_plantilla" };

const solicitudesSimuladas: GestionDeSolicitudes = {
  estado: async () => undefined,
  corregir: async () => ({ resultado: "reenviada" }),
  desestimar: async () => ({ resultado: "desestimada" }),
  // «Andagala» no figura; el resto sí.
  buscarLocalidad: async (texto) => (/andagala/i.test(texto) ? { resultado: "parecidas", opciones: ["ANDALGALA"] } : { resultado: "encontrada", localidad: { id: "1", nombre: texto } }),
};

async function conDecision(nueva: Conversacion, riesgo: DecisionDeRiesgo, dependencias: Dependencias): Promise<Conversacion> {
  const ahora = dependencias.reloj.ahora();
  const cargada: Conversacion = { ...nueva, estado: "documentacion_cargada", solicitud: { reciboArchivoId: "recibo", recibo: {}, desde: ahora.toISOString() } };
  if (riesgo.decision === "en_analisis") return cargada;
  if (riesgo.decision === "preaprobada_con_plantilla") return conPlantilla(cargada, ahora, true);
  if (riesgo.decision === "rechazada") return conAvisoDeRechazo(cargada, ahora).conversacion;
  const pedido = await clasificarRevision(riesgo.comentario, dependencias);
  return pedido ? conCorreccionPedida(cargada, "revision-simulada", pedido, ahora).conversacion : pasarAVendedor(cargada, dependencias, `Riesgo pidió: ${riesgo.comentario}`);
}

function preaprobada(nueva: Conversacion, ahora: Date): Conversacion {
  const cargada: Conversacion = { ...nueva, estado: "documentacion_cargada", solicitud: { reciboArchivoId: "recibo", recibo: {}, desde: ahora.toISOString() } };
  return conEnlace(cargada, { url: "https://solicitudes.example.test/prestamo/enlace-de-prueba", venceEn: new Date(ahora.getTime() + 72 * 60 * 60 * 1000).toISOString() }, ahora).conversacion;
}

export async function cargarArchivo(ruta: string): Promise<Archivo> {
  const tipoMime = TIPOS_MIME[extname(ruta).toLowerCase()];
  if (!tipoMime) throw new Error(`Tipo de archivo no soportado: ${ruta}`);
  return { id: `archivo-${Date.now()}`, nombre: basename(ruta), tipoMime, bytes: new Uint8Array(await readFile(ruta)) };
}
