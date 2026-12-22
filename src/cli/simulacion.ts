import { crearModelos } from "../adaptadores/modelos.js";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojDelSistema, RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { atenderMensaje, type ResultadoDeAtencion } from "../aplicacion/atender-mensaje.js";
import { configuracionInicial } from "../aplicacion/configuracion-inicial.js";
import type { Dependencias } from "../aplicacion/dependencias.js";
import { leerEntorno } from "../configuracion/entorno.js";
import { type Archivo, type Conversacion, nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion, Ficha } from "../dominio/tipos.js";

const TIPOS_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".pdf": "application/pdf", ".ogg": "audio/ogg", ".wav": "audio/wav" };

export interface Simulacion {
  conversacionId: string;
  crm: CrmSimulado;
  enviar(texto: string, rutaDeArchivo?: string): Promise<ResultadoDeAtencion>;
  conversacion(): Promise<Conversacion>;
}

export async function iniciarSimulacion(ficha: Ficha, hoy?: Date, negociacion?: EstadoDeNegociacion): Promise<Simulacion> {
  const entorno = leerEntorno();
  const crm = new CrmSimulado(negociacion);
  const conversaciones = new ConversacionesEnMemoria();
  const dependencias: Dependencias = {
    ...crearModelos(entorno),
    crm,
    conversaciones,
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: hoy ? new RelojFijo(hoy) : new RelojDelSistema(),
  };
  const conversacionId = "simulada";
  await conversaciones.guardar(nuevaConversacion(conversacionId, "chat-simulado", ficha));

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

export async function cargarArchivo(ruta: string): Promise<Archivo> {
  const tipoMime = TIPOS_MIME[extname(ruta).toLowerCase()];
  if (!tipoMime) throw new Error(`Tipo de archivo no soportado: ${ruta}`);
  return { id: `archivo-${Date.now()}`, nombre: basename(ruta), tipoMime, bytes: new Uint8Array(await readFile(ruta)) };
}
