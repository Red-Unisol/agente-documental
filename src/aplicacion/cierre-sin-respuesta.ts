import { type Conversacion, conEvento } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";

const DIA_MS = 24 * 60 * 60 * 1000;
// Se le pidió el recibo y no volvió a escribir. Son los mismos 7 días que Nexo mantiene viva una gestión
// (NEXO_GESTION_VIGENCIA_DIAS): si vuelve antes, sigue con esta negociación; si vuelve después, Nexo abre otra.
// Cerrarla antes dejaría a quien vuelve sin ninguna negociación abierta.
const ESPERA_MS = 7 * DIA_MS;
// Más vieja que esto no se toca: si en una semana no se pudo cerrar, o la tenía otra persona, no se insiste.
const HASTA_MS = 14 * DIA_MS;

export function sinRespuesta(conversacion: Conversacion, ahora: Date): boolean {
  if (conversacion.estado !== "activa" || esDePrueba(conversacion)) return false;
  const escribio = conversacion.mensajes.filter((m) => m.direccion === "entrante").at(-1)?.at;
  if (!escribio) return false;
  const paso = ahora.getTime() - escribio.getTime();
  return paso >= ESPERA_MS && paso < HASTA_MS;
}

// Queda terminada: un cambio posterior en esa negociación no le devuelve el chat al agente.
export function cerradaSinRespuesta(conversacion: Conversacion, at: Date): Conversacion {
  return { ...conEvento(conversacion, { at, tipo: "accion_crm", detalle: { accion: "cerrada_sin_respuesta" } }), estado: "derivada" };
}
