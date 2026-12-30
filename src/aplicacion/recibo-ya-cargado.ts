import { type Archivo, type Conversacion, conArchivo } from "../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion } from "../dominio/tipos.js";
import type { ConfiguracionDelAgente } from "../puertos/repositorios.js";
import type { Dependencias } from "./dependencias.js";
import { ejecutarHerramienta } from "./ejecutar-herramienta.js";

// El recibo que la negociación ya tiene cuando la persona escribe (lo subió en el formulario web, o lo cargó un
// vendedor). Se revisa igual que uno mandado por el chat: si sirve, no se le pide; si no, se le dice qué falló.

// Sólo no poder bajarlo o leerlo se resuelve pidiéndolo. Si falla lo que se hace con el resultado, el turno falla y la
// próxima vez se revisa de nuevo: un recibo que sirve no puede quedar como que no.
class NoSePudoLeer extends Error {}
const alLeer = (error: unknown): never => {
  throw new NoSePudoLeer(error instanceof Error ? error.message : String(error));
};

export const DATO_DEL_RECIBO = "Recibo cargado en la negociación";

// Ya se miró ese archivo y no alcanzó: la conversación sigue activa y el recibo falta, aunque el campo tenga algo.
function noAlcanzo(conversacion: Conversacion, estado: EstadoDeNegociacion): boolean {
  return conversacion.estado === "activa" && estado.reciboPorRevisar !== undefined && conversacion.reciboYaMirado === estado.reciboPorRevisar.id;
}

export function faltaElRecibo(conversacion: Conversacion, estado: EstadoDeNegociacion): boolean {
  return estado.hayQuePedirElRecibo || noAlcanzo(conversacion, estado);
}

export function estadoParaElModelo(conversacion: Conversacion, estado: EstadoDeNegociacion): EstadoDeNegociacion {
  if (!noAlcanzo(conversacion, estado)) return estado;
  const datos = estado.datos.map((dato) => (dato.etiqueta === DATO_DEL_RECIBO ? { ...dato, valor: "hay uno, pero no sirve: hace falta otro" } : dato));
  return { ...estado, hayQuePedirElRecibo: true, datos };
}

// Una vez por archivo: si alguien carga otro, el id cambia y se mira. Si no se puede bajar o leer, se le pide a la persona.
export async function revisarElYaCargado(
  conversacion: Conversacion,
  estado: EstadoDeNegociacion | undefined,
  configuracion: ConfiguracionDelAgente,
  dependencias: Dependencias,
): Promise<{ conversacion: Conversacion; aviso?: string }> {
  const cargado = estado?.reciboPorRevisar;
  if (conversacion.estado !== "activa" || !cargado || conversacion.reciboYaMirado === cargado.id) return { conversacion };
  const mirada: Conversacion = { ...conversacion, reciboYaMirado: cargado.id };
  try {
    const archivo = await dependencias.crm.bajarRecibo(cargado).catch(alLeer);
    const lector = { leer: (uno: Archivo) => dependencias.lector.leer(uno).catch(alLeer) };
    const llamada = { id: "recibo-ya-cargado", nombre: "revisar_recibo", argumentos: {} };
    const { conversacion: revisada, resultado } = await ejecutarHerramienta(llamada, { conversacion: conArchivo(mirada, archivo), configuracion, dependencias: { ...dependencias, lector } });
    return { conversacion: revisada, aviso: avisoPara(revisada, resultado as { motivos?: string[]; efecto?: string }) };
  } catch (error) {
    if (!(error instanceof NoSePudoLeer)) throw error;
    console.error(`Recibo ya cargado en la negociación ${conversacion.ficha.negociacionId}: ${error.message}`);
    return { conversacion: mirada };
  }
}

function avisoPara(revisada: Conversacion, { motivos = [], efecto = "" }: { motivos?: string[]; efecto?: string }): string {
  if (revisada.estado === "juntando_datos") return "Ya se revisó y sirve. No se lo pidas: contale en una frase que ya tenés su recibo y pedile lo que falta en DATOS PARA LA SOLICITUD.";
  if (revisada.estado === "derivada") return `Ya se revisó. ${efecto} No le pidas el recibo.`;
  return `Ya se revisó y no sirve: ${motivos.join("; ")}. Contale en una frase que viste el que había dejado y qué falló, y pedile el que hace falta.`;
}
