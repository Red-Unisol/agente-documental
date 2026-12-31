import type { CorreccionEnCurso } from "../solicitud/correccion.js";
import type { DatosParaLaSolicitud } from "../solicitud/datos.js";
import type { Ficha } from "../tipos.js";
import type { Verificacion } from "../verificacion/verificar.js";

export type Etapa = "DOCUMENTACION" | "REVISION_DOCUMENTAL" | "DOCU_RECIBIDA" | "FALTA_DOCUMENTACION";

// juntando_datos: el recibo ya se aceptó y el agente pide el CBU y el domicilio para la solicitud.
// corrigiendo: Riesgo devolvió la solicitud y el agente le pide a la persona lo que falta.
export const ESTADOS_DE_CONVERSACION = ["activa", "derivada", "juntando_datos", "documentacion_cargada", "corrigiendo"] as const;
export type EstadoDeConversacion = (typeof ESTADOS_DE_CONVERSACION)[number];

export interface Archivo {
  id: string;
  nombre: string;
  tipoMime: string;
  bytes: Uint8Array;
}

export interface Mensaje {
  direccion: "entrante" | "saliente";
  // En un saliente, quién lo escribió si no fue el agente: una persona de Red Unisol, antes de que él entrara al chat.
  autor?: "equipo";
  texto: string;
  archivoId?: string;
  at: Date;
}

export interface EventoDeAuditoria {
  at: Date;
  tipo:
    | "escenario_cargado"
    | "lectura_de_recibo"
    // Un archivo que mandó después del recibo, leído para sacar el CBU de la constancia.
    | "lectura_de_constancia"
    // Un archivo que mandó para contestar una devolución de Riesgo.
    | "lectura_de_correccion"
    | "verificacion"
    | "accion_crm"
    | "derivacion"
    | "herramienta_rechazada"
    | "dato_sensible_omitido"
    | "uso_de_modelo"
    | "precalificacion"
    // Qué dato se le pidió en el pedido de datos y en qué mensaje.
    | "dato_pedido"
    // La conversación arrancó en modo de prueba, sobre la copia de una negociación.
    | "modo_de_prueba";
  detalle: Record<string, unknown>;
}

// Resumen de los primeros `mensajesCubiertos` mensajes, para conversaciones que se hicieron muy largas.
export interface ResumenDelHistorial {
  mensajesCubiertos: number;
  texto: string;
}

// Cuándo se le recordó que falta el recibo (ISO), una vez cada uno.
export interface RecordatoriosDelRecibo {
  primero?: string;
  ultimo?: string;
}

// El enlace para elegir monto y cuotas que se le mandó cuando Riesgo preaprobó. Fechas en ISO.
export interface EnlaceDelPrestamo {
  url: string;
  venceEn: string;
  enviado: string;
  // Se recuerda una sola vez.
  recordatorio?: string;
}

export interface Conversacion {
  id: string;
  chatId: string;
  ficha: Ficha;
  estado: EstadoDeConversacion;
  mensajes: Mensaje[];
  archivos: Archivo[];
  ultimaVerificacion?: Verificacion;
  recordatoriosDelRecibo?: RecordatoriosDelRecibo;
  // El recibo que ya estaba cargado en la negociación y que el agente ya miró (id del archivo en Bitrix).
  reciboYaMirado?: string;
  solicitud?: DatosParaLaSolicitud;
  enlace?: EnlaceDelPrestamo;
  // Riesgo preaprobó con WhatsApp ya cerrado: cuándo se le pidió a Nexo la plantilla y cuándo la segunda (ISO). Se borra
  // al mandar el enlace. sinConfirmar: Nexo la aceptó pero todavía no dijo que salió.
  plantilla?: { pedida: string; segunda?: string; sinConfirmar?: true };
  // Riesgo la rechazó con WhatsApp ya cerrado: cuándo quedó anotado en la negociación que no se le avisó (ISO).
  rechazoAnotado?: string;
  correccion?: CorreccionEnCurso;
  // La solicitud terminó y ya se le avisó: Riesgo la rechazó o la persona no quiso seguir. Fecha en ISO.
  cierre?: { motivo: "rechazada" | "no_quiere_seguir"; at: string };
  // Desde cuándo se la está cerrando por falta de respuesta (ISO). Se borra cuando el bot ya salió del chat.
  cierreEnCurso?: string;
  // Se la está pasando a un vendedor porque escribió y no se le contestó: desde cuándo (ISO) y si ya se movió la etapa y
  // se anotó el motivo. Se borra al completar el pase.
  paseEnCurso?: { desde: string; anotado?: boolean; porque?: string; destino?: string };
  resumen?: ResumenDelHistorial;
  auditoria: EventoDeAuditoria[];
}

export function nuevaConversacion(id: string, chatId: string, ficha: Ficha): Conversacion {
  return { id, chatId, ficha, estado: "activa", mensajes: [], archivos: [], auditoria: [] };
}

export function conMensaje(conversacion: Conversacion, mensaje: Mensaje): Conversacion {
  return { ...conversacion, mensajes: [...conversacion.mensajes, mensaje] };
}

export function conArchivo(conversacion: Conversacion, archivo: Archivo): Conversacion {
  return { ...conversacion, archivos: [...conversacion.archivos, archivo] };
}

export function conEvento(conversacion: Conversacion, evento: EventoDeAuditoria): Conversacion {
  return { ...conversacion, auditoria: [...conversacion.auditoria, evento] };
}

export function conResumen(conversacion: Conversacion, resumen: ResumenDelHistorial): Conversacion {
  return { ...conversacion, resumen };
}
