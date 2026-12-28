import { type Conversacion, conEvento, conMensaje } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";
import { esHorarioDeEscribir } from "./datos-de-la-solicitud.js";

// Después del alta: cuando Riesgo preaprueba, el agente le manda a la persona el enlace para elegir monto y
// cuotas y, si a las 4 horas sigue sin elegir, se lo recuerda una vez.
export const RECORDATORIO_DEL_ENLACE_MS = 4 * 60 * 60 * 1000;
// WhatsApp deja escribir dentro de las 24 horas del último mensaje de la persona; se deja un margen para el envío.
export const VENTANA_PARA_ESCRIBIR_MS = 24 * 60 * 60 * 1000 - 5 * 60 * 1000;

export type PasoDelEnlace = "enviar" | "recordar";

// Qué falta hacer, si la solicitud está preaprobada. Fuera de la ventana no se hace nada: cuando la persona
// vuelve a escribir, la revisión siguiente lo retoma. Un enlace vencido se reemplaza por uno nuevo.
export function pasoDelEnlace(conversacion: Conversacion, ahora: Date): PasoDelEnlace | undefined {
  if (conversacion.estado !== "documentacion_cargada" || !conversacion.solicitud || conversacion.cierre || esDePrueba(conversacion)) return undefined;
  if (!puedeEscribirle(conversacion, ahora)) return undefined;
  const { enlace } = conversacion;
  if (!enlace || new Date(enlace.venceEn) <= ahora) return "enviar";
  if (!enlace.recordatorio && ahora.getTime() - new Date(enlace.enviado).getTime() >= RECORDATORIO_DEL_ENLACE_MS) return "recordar";
  return undefined;
}

export function puedeEscribirle(conversacion: Conversacion, ahora: Date): boolean {
  return esHorarioDeEscribir(ahora) && ventanaAbierta(conversacion, ahora);
}

export function ventanaAbierta(conversacion: Conversacion, ahora: Date): boolean {
  const ultimo = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1);
  return ultimo !== undefined && ahora.getTime() - ultimo.at.getTime() < VENTANA_PARA_ESCRIBIR_MS;
}

// El mensaje queda en la conversación como uno del agente: si la persona pregunta, el modelo sabe qué se le mandó.
export function conEnlace(conversacion: Conversacion, enlace: { url: string; venceEn: string }, at: Date): { conversacion: Conversacion; texto: string } {
  const texto = `${saludo(conversacion)} ¡tu préstamo fue preaprobado! Entrá a este enlace para elegir el monto y las cuotas: ${enlace.url} Tenés hasta 3 días para hacerlo.`;
  const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "enlace_del_prestamo" } };
  return { texto, conversacion: { ...conEvento(conMensaje(conversacion, { direccion: "saliente", texto, at }), evento), enlace: { ...enlace, enviado: at.toISOString() } } };
}

export function conRecordatorioDelEnlace(conversacion: Conversacion, at: Date): { conversacion: Conversacion; texto: string } | undefined {
  const { enlace } = conversacion;
  if (!enlace) return undefined;
  const texto = `${saludo(conversacion)} tu préstamo sigue preaprobado. Para avanzar falta que elijas el monto y las cuotas en este enlace: ${enlace.url}`;
  const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "recordatorio_del_enlace" } };
  return { texto, conversacion: { ...conEvento(conMensaje(conversacion, { direccion: "saliente", texto, at }), evento), enlace: { ...enlace, recordatorio: at.toISOString() } } };
}

// Lo que ve el modelo si la persona escribe después de recibir el enlace.
export function textoDelEnlace(enlace: NonNullable<Conversacion["enlace"]>, ahora: Date): string {
  if (new Date(enlace.venceEn) <= ahora) return "La solicitud fue preaprobada y el enlace que se le mandó para elegir monto y cuotas ya venció. Si sigue preaprobada, el sistema le manda uno nuevo por este chat en un rato: avisale eso. No pidas más datos.";
  return "La solicitud fue preaprobada y ya se le mandó por este chat el enlace para elegir monto y cuotas; en esa misma página sigue con la firma. Si pregunta cómo sigue, que use ese enlace que está más arriba en el chat (no lo reescribas ni inventes otro). Los montos y las cuotas los ve ahí: no los calcules ni los prometas. Si dice que el enlace no le funciona, derivá. No pidas más datos.";
}

export function saludo(conversacion: Conversacion): string {
  const nombre = conversacion.ficha.nombre.split(" ")[0];
  return nombre ? `Hola ${nombre},` : "Hola,";
}
