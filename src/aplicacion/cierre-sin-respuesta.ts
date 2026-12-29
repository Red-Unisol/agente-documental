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

// Las que hay que cerrar y las que quedaron a medio cerrar, que se terminan siempre.
export function tocaCerrarla(conversacion: Conversacion, ahora: Date): boolean {
  if (conversacion.estado !== "activa" || esDePrueba(conversacion)) return false;
  if (conversacion.cierreEnCurso) return true;
  const escribio = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1)?.at;
  if (!escribio) return false;
  const paso = ahora.getTime() - escribio.getTime();
  return paso >= ESPERA_MS && paso < HASTA_MS;
}

export function sinCierreEnCurso(conversacion: Conversacion): Conversacion {
  const { cierreEnCurso: _yaNo, ...resto } = conversacion;
  return resto;
}

// Queda terminada: un cambio posterior en esa negociación no le devuelve el chat al agente.
export function cerradaSinRespuesta(conversacion: Conversacion, at: Date): Conversacion {
  return { ...conEvento(sinCierreEnCurso(conversacion), { at, tipo: "accion_crm", detalle: { accion: ACCION } }), estado: "derivada" };
}

export function seCerroSinRespuesta(conversacion: Conversacion): boolean {
  return conversacion.estado === "derivada" && conversacion.auditoria.some((e) => e.detalle?.accion === ACCION);
}
