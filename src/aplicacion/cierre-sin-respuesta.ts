import { type Conversacion, conEvento } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";

const DIA_MS = 24 * 60 * 60 * 1000;
// Se le pidió el recibo y no volvió a escribir. Es un día más que los 7 que Nexo mantiene viva una gestión y le
// devuelve un chat reabierto a quien lo tenía (NEXO_GESTION_VIGENCIA_DIAS, NEXO_VINCULO_VENDEDOR_DIAS): si se cerrara
// antes, quien vuelve podría quedar en el chat del agente sin el bot y sin negociación abierta.
const ESPERA_MS = 8 * DIA_MS;
// Más vieja que esto no se empieza a cerrar: si no se pudo, o la tenía otra persona, no se insiste.
const HASTA_MS = 14 * DIA_MS;
const ACCION = "cerrada_sin_respuesta";
const PASE_ABANDONADO = "pase_a_vendedor_abandonado";
// Hasta cuándo se reintenta el pase a un vendedor.
const PASE_MS = DIA_MS;

// Las que hay que cerrar y las que quedaron a medio cerrar o a medio pasar a un vendedor.
export function tocaCerrarla(conversacion: Conversacion, ahora: Date): boolean {
  if (conversacion.estado !== "activa" || esDePrueba(conversacion)) return false;
  if (conversacion.cierreEnCurso || conversacion.paseEnCurso) return true;
  return callada(conversacion, ahora) >= ESPERA_MS && !yaNoSeInsiste(conversacion, ahora);
}

// Si Bitrix no la dejó cerrar en todo este tiempo, se abandona. La que ya quedó cerrada se termina siempre.
export function yaNoSeInsiste(conversacion: Conversacion, ahora: Date): boolean {
  return callada(conversacion, ahora) >= HASTA_MS;
}

// Cuánto hace que la persona no escribe. Si nunca escribió, 0: no se cierra.
function callada(conversacion: Conversacion, ahora: Date): number {
  const escribio = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1)?.at;
  return escribio ? ahora.getTime() - escribio.getTime() : 0;
}

export function sinMarcas(conversacion: Conversacion): Conversacion {
  const { cierreEnCurso: _yaNo, paseEnCurso: _tampoco, ...resto } = conversacion;
  return resto;
}

// Queda terminada: un cambio posterior en esa negociación no le devuelve el chat al agente.
export function cerradaSinRespuesta(conversacion: Conversacion, at: Date): Conversacion {
  return { ...conEvento(sinMarcas(conversacion), { at, tipo: "accion_crm", detalle: { accion: ACCION } }), estado: "derivada" };
}

export function paseVencido(conversacion: Conversacion, ahora: Date): boolean {
  return conversacion.paseEnCurso !== undefined && ahora.getTime() - new Date(conversacion.paseEnCurso.desde).getTime() >= PASE_MS;
}

export function conPaseAbandonado(conversacion: Conversacion, at: Date): Conversacion {
  return { ...conEvento(sinMarcas(conversacion), { at, tipo: "accion_crm", detalle: { accion: PASE_ABANDONADO } }), estado: "derivada" };
}

// Terminó sin que la siga nadie: si la persona vuelve a escribir, el chat va a la cola.
export function quedoSinNadie(conversacion: Conversacion): boolean {
  return conversacion.estado === "derivada" && conversacion.auditoria.some((e) => e.detalle?.accion === ACCION || e.detalle?.accion === PASE_ABANDONADO);
}
