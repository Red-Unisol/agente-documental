import { type Conversacion, conEvento, conMensaje } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";
import { esHorarioDeEscribir } from "./datos-de-la-solicitud.js";

// Después del alta: cuando Riesgo preaprueba, el agente le manda a la persona el enlace para elegir monto y
// cuotas y, si a las 4 horas sigue sin elegir, se lo recuerda una vez.
export const RECORDATORIO_DEL_ENLACE_MS = 4 * 60 * 60 * 1000;
// WhatsApp deja escribir dentro de las 24 horas del último mensaje de la persona; se deja un margen para el envío.
export const VENTANA_PARA_ESCRIBIR_MS = 24 * 60 * 60 * 1000 - 5 * 60 * 1000;

// Pasadas las 24 horas, Nexo le manda una plantilla para que conteste. Si no contesta, va otra a los 3 días y a los 8 de
// la primera se cierra; Nexo mantiene viva la gestión hasta ahí. Sin la segunda no se cierra.
export const SEGUNDA_PLANTILLA_MS = 3 * 24 * 60 * 60 * 1000;
export const CIERRE_SIN_CONTESTAR_MS = 8 * 24 * 60 * 60 * 1000;
// Si en este tiempo Nexo no confirma que la plantilla salió, no se da por mandada.
const CONFIRMACION_MS = 24 * 60 * 60 * 1000;
// Después de esto ya no se pregunta por la decisión de Riesgo.
export const SEGUIMIENTO_MS = 15 * 24 * 60 * 60 * 1000;
// Lo que dice la plantilla de retorno de Nexo (Edna 58749; apps/nexo/integraciones/envios.py), para que el modelo sepa
// qué se le mandó.
const TEXTO_DE_LA_PLANTILLA = "¡Hola! Vimos que tu consulta quedó pendiente. ¿Continuamos por este medio?";

export type PasoDelEnlace = "enviar" | "recordar" | "pedir_plantilla" | "sin_confirmar" | "esperar" | "cerrar";

// Qué falta hacer, si la solicitud está preaprobada. Un enlace vencido se reemplaza por uno nuevo.
export function pasoDelEnlace(conversacion: Conversacion, ahora: Date): PasoDelEnlace | undefined {
  if (conversacion.estado !== "documentacion_cargada" || !conversacion.solicitud || conversacion.cierre || esDePrueba(conversacion)) return undefined;
  if (conversacion.cierreEnCurso && !ventanaAbierta(conversacion, ahora)) return "cerrar"; // Quedó a medias.
  if (!esHorarioDeEscribir(ahora)) return undefined;
  if (!ventanaAbierta(conversacion, ahora)) return pasoConLaVentanaCerrada(conversacion, conversacion.solicitud.desde, ahora);
  const { enlace } = conversacion;
  if (!enlace || new Date(enlace.venceEn) <= ahora) return "enviar";
  if (!enlace.recordatorio && ahora.getTime() - new Date(enlace.enviado).getTime() >= RECORDATORIO_DEL_ENLACE_MS) return "recordar";
  return undefined;
}

// Si el enlace ya se le mandó, sabe que está preaprobada: no se le insiste con la plantilla.
function pasoConLaVentanaCerrada({ enlace, plantilla }: Conversacion, creada: string, ahora: Date): PasoDelEnlace | undefined {
  if (enlace) return undefined;
  if (plantilla) {
    const espera = ahora.getTime() - new Date(plantilla.pedida).getTime();
    if (plantilla.sinConfirmar) {
      const ultima = ahora.getTime() - new Date(plantilla.segunda ?? plantilla.pedida).getTime();
      return ultima >= CONFIRMACION_MS ? "sin_confirmar" : "pedir_plantilla";
    }
    if (espera >= SEGUIMIENTO_MS) return undefined;
    if (!plantilla.segunda) return espera >= SEGUNDA_PLANTILLA_MS ? "pedir_plantilla" : "esperar";
    // Si la segunda se atrasó, tiene igual sus días para contestar.
    const desdeLaSegunda = ahora.getTime() - new Date(plantilla.segunda).getTime();
    return desdeLaSegunda >= CIERRE_SIN_CONTESTAR_MS - SEGUNDA_PLANTILLA_MS ? "cerrar" : "esperar";
  }
  return ahora.getTime() - new Date(creada).getTime() < SEGUIMIENTO_MS ? "pedir_plantilla" : undefined;
}

export function conPlantilla(conversacion: Conversacion, at: Date, enviada: boolean): Conversacion {
  const previa = conversacion.plantilla;
  if (previa?.sinConfirmar) {
    // Ya estaba pedida: sólo cambia que ahora se sabe si salió.
    const { sinConfirmar: _salio, ...confirmada } = previa;
    return enviada ? { ...conversacion, plantilla: confirmada } : conversacion;
  }
  const plantilla = previa ? { pedida: previa.pedida, segunda: at.toISOString() } : { pedida: at.toISOString() };
  const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "plantilla_de_retorno" } };
  return { ...conEvento(conMensaje(conversacion, { direccion: "saliente", texto: TEXTO_DE_LA_PLANTILLA, at }), evento), plantilla: { ...plantilla, ...(!enviada && { sinConfirmar: true }) } };
}

export function sinPlantilla(conversacion: Conversacion): Conversacion {
  const { plantilla: _yaNo, ...resto } = conversacion;
  return resto;
}

// Si ya se habló de otra cosa después de la plantilla, un sí o un no puede ser por eso.
export function loUltimoFueLaPlantilla(conversacion: Conversacion): boolean {
  const ultimo = conversacion.mensajes.at(-1);
  return conversacion.plantilla !== undefined && ultimo?.direccion === "saliente" && ultimo.texto === TEXTO_DE_LA_PLANTILLA;
}

// Sólo los botones de la plantilla o un sí o un no a secas: cualquier otra cosa la contesta el modelo. El canal puede
// anteponer el mensaje citado.
export function respuestaALaPlantilla(texto: string): "si" | "no" | undefined {
  const renglon = texto.replace(TEXTO_DE_LA_PLANTILLA, "").trim().toLowerCase().replace(/[.!¡]/g, "").trim();
  if (/^(sí|si)(,? (quiero asesoramiento|gracias))?$/.test(renglon)) return "si";
  return /^no(,? gracias)?$/.test(renglon) ? "no" : undefined;
}

// Lo que ve el modelo si contestó la plantilla con otra cosa y todavía no se le mandó el enlace.
export const TEXTO_CON_LA_PLANTILLA = "La solicitud fue preaprobada. El sistema le manda en un rato, por este chat, el enlace para elegir monto y cuotas: avisale eso y contestá lo que pregunte, sin prometer montos ni cuotas. No pidas más datos. El mensaje que contestó no decía que estaba preaprobada: si dijo que no sin saberlo, primero contáselo. Si ya lo sabe y dice con claridad que no quiere el crédito, seguí E18.";

export function puedeEscribirle(conversacion: Conversacion, ahora: Date): boolean {
  return esHorarioDeEscribir(ahora) && ventanaAbierta(conversacion, ahora);
}

export function ventanaAbierta(conversacion: Conversacion, ahora: Date): boolean {
  const ultimo = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1);
  return ultimo !== undefined && ahora.getTime() - ultimo.at.getTime() < VENTANA_PARA_ESCRIBIR_MS;
}

// El mensaje queda en la conversación como uno del agente: si la persona pregunta, el modelo sabe qué se le mandó.
// dijoQueNo: contestó «No, gracias» a la plantilla, que no dice que está preaprobada.
export function conEnlace(conversacion: Conversacion, enlace: { url: string; venceEn: string }, at: Date, dijoQueNo = false): { conversacion: Conversacion; texto: string } {
  const texto = dijoQueNo
    ? `${saludo(conversacion)} gracias por contestar. Te escribíamos porque tu préstamo ya está preaprobado. Si querés verlo, en este enlace elegís el monto y las cuotas, sin compromiso: ${enlace.url} Vale por 3 días. Si preferís no seguir, avisame por acá y cierro la solicitud.`
    : `${saludo(conversacion)} ¡tu préstamo fue preaprobado! Entrá a este enlace para elegir el monto y las cuotas: ${enlace.url} Tenés hasta 3 días para hacerlo.`;
  const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "enlace_del_prestamo" } };
  return { texto, conversacion: { ...conEvento(conMensaje(sinPlantilla(conversacion), { direccion: "saliente", texto, at }), evento), enlace: { ...enlace, enviado: at.toISOString() } } };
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
  return "La solicitud fue preaprobada y ya se le mandó por este chat el enlace para elegir monto y cuotas; en esa misma página sigue con la firma. Si pregunta cómo sigue, que use ese enlace que está más arriba en el chat (no lo reescribas ni inventes otro). Los montos y las cuotas los ve ahí: no los calcules ni los prometas. Si acepta, está conforme o quiere un monto menor u otras cuotas, invitalo a entrar al enlace; si el máximo no le alcanza, es E20. Si dice que ya firmó o que terminó, agradecele y decile que el equipo lo revisa y le avisa por este chat. Si el enlace no abre o ya reintentó y sigue fallando, derivá; si es la primera vez que se traba, que pruebe de nuevo (E20). No pidas más datos.";
}

export function saludo(conversacion: Conversacion): string {
  const nombre = conversacion.ficha.nombre.split(" ")[0];
  return nombre ? `Hola ${nombre},` : "Hola,";
}
