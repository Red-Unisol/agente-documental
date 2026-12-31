// El agente contesta a cualquier hora; las personas de Red Unisol, no. Es el horario que también comunica Nexo
// (NEXO_TEXTO_HORARIO): si cambia ahí, hay que cambiarlo acá. No contempla feriados: ese día no se menciona el horario.
const ABRE = 9 * 60;
const CIERRA = 16 * 60 + 30;
export const HORARIO = "de lunes a viernes de 9 a 16:30";

export function atiendenPersonas(at: Date): boolean {
  const enArgentina = new Date(at.getTime() - 3 * 60 * 60 * 1000);
  const minutos = enArgentina.getUTCHours() * 60 + enArgentina.getUTCMinutes();
  const dia = enArgentina.getUTCDay();
  return dia >= 1 && dia <= 5 && minutos >= ABRE && minutos < CIERRA;
}

// Se agrega a lo que se le indica al modelo; en horario no agrega nada.
export function siNoEstanAnalizando(at: Date): string {
  return atiendenPersonas(at) ? "" : ` En este momento el equipo de análisis no está trabajando: decíselo, y que la van a revisar cuando retomen la atención, ${HORARIO}. Si ya se lo dijiste, no lo repitas.`;
}

export function siNoEstanAtendiendo(at: Date): string {
  return atiendenPersonas(at) ? "" : ` En este momento no hay nadie atendiendo: decile que lo van a contactar cuando retomen la atención, ${HORARIO}.`;
}
