import { esJubilado } from "../dominio/agente/prompt.js";
import { type Conversacion, conEvento, conMensaje } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";
import { nombreDePeriodo, periodosAdmitidos } from "../dominio/verificacion/periodo.js";
import { puedeEscribirle, saludo, VENTANA_PARA_ESCRIBIR_MS } from "./enlace-del-prestamo.js";

// Se le pidió el recibo y no lo mandó: se lo recuerda a las 4 horas de lo último que se habló (la persona o el
// agente, que puede haber entrado tarde al chat) y otra vez antes de que se cierren las 24 horas, desde el último
// mensaje de la persona, en las que WhatsApp deja escribirle. Una vez cada uno en toda la conversación.
const PRIMERO_MS = 4 * 60 * 60 * 1000;
// Cuánto antes del cierre sale el último. La revisión es cada 10 minutos: hay varias oportunidades.
const ANTES_DEL_CIERRE_MS = 60 * 60 * 1000;
// El último no sale pegado a otro mensaje del agente.
const DESDE_EL_AGENTE_MS = 30 * 60 * 1000;
// Si para el último falta menos que esto, el primero no sale: serían dos casi seguidos.
const ENTRE_LOS_DOS_MS = 2 * 60 * 60 * 1000;
const MINUTO_MS = 60 * 1000;
const ABRE = 9 * 60;
// Media hora antes de que termine el horario de escribir (21), por lo mismo.
const ULTIMA_HORA = 20 * 60 + 30;

export type PasoDelRecibo = "primero" | "ultimo";

export function pasoDelRecibo(conversacion: Conversacion, ahora: Date): PasoDelRecibo | undefined {
  if (conversacion.estado !== "activa" || esDePrueba(conversacion) || !puedeEscribirle(conversacion, ahora)) return undefined;
  const escribio = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1)?.at;
  const { primero, ultimo } = conversacion.recordatoriosDelRecibo ?? {};
  if (!escribio || ultimo) return undefined;
  const callados = ahora.getTime() - (conversacion.mensajes.at(-1)?.at ?? escribio).getTime();
  const faltan = momentoDelUltimo(escribio).getTime() - ahora.getTime();
  if (faltan <= 0) return callados >= DESDE_EL_AGENTE_MS ? "ultimo" : undefined;
  return !primero && callados >= PRIMERO_MS && faltan >= ENTRE_LOS_DOS_MS ? "primero" : undefined;
}

// Una hora antes del cierre; si a esa hora no se le escribe, en la última media hora del horario anterior.
export function momentoDelUltimo(escribio: Date): Date {
  const previsto = new Date(escribio.getTime() + VENTANA_PARA_ESCRIBIR_MS - ANTES_DEL_CIERRE_MS);
  const enArgentina = (previsto.getUTCHours() * 60 + previsto.getUTCMinutes() + 21 * 60) % (24 * 60);
  if (enArgentina >= ABRE && enArgentina <= ULTIMA_HORA) return previsto;
  const pasaron = (enArgentina - ULTIMA_HORA + 24 * 60) % (24 * 60);
  return new Date(previsto.getTime() - pasaron * MINUTO_MS);
}

export function conRecordatorioDelRecibo(conversacion: Conversacion, paso: PasoDelRecibo, diaDeGracia: number, at: Date): { conversacion: Conversacion; texto: string } {
  const recibo = `tu recibo de ${esJubilado(conversacion.ficha) ? "haberes" : "sueldo"} de ${periodosAdmitidos(at, diaDeGracia).map(nombreDePeriodo).join(" o ")}`;
  const texto = paso === "primero"
    ? `${saludo(conversacion)} para seguir con tu solicitud nos falta ${recibo}. Podés mandar una foto o el PDF por este chat.`
    : `${saludo(conversacion)} seguimos esperando ${recibo} para avanzar con tu solicitud. Cuando puedas, mandalo por este chat y seguimos. Si tenés alguna duda, escribime.`;
  const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "recordatorio_del_recibo", paso } };
  const recordatoriosDelRecibo = { ...conversacion.recordatoriosDelRecibo, [paso]: at.toISOString() };
  return { texto, conversacion: { ...conEvento(conMensaje(conversacion, { direccion: "saliente", texto, at }), evento), recordatoriosDelRecibo } };
}
