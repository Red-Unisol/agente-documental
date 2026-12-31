// Si el mensaje dice que alguien lo va a contactar o que ya se pasó el caso. Se usa para que no quede como promesa vacía:
// decirlo exige haber derivado. Que «el equipo te va a avisar por este chat» no cuenta: de eso se ocupa el agente.
const PERSONA = "(?:una persona|alguien|un companero|una companera|un asesor|una asesora|un vendedor|una vendedora|un representante)";
const PROMESAS = [
  /\b(?:te|lo|la|los|las|le)\s+(?:va|van)\s+a\s+(?:contactar|llamar)\b/,
  /\b(?:te|lo|la|le)\s+(?:contactaran?|llamaran?|contacta|contactan)\b/,
  /\bse\s+(?:va|van)\s+a\s+(?:contactar|comunicar|poner en contacto)\b/,
  /\bse\s+(?:contactara|comunicara|pondra)n?\b/,
  new RegExp(`\\b${PERSONA}\\b.{0,60}\\b(?:va|van)\\s+a\\s+(?:escribir|contactar|llamar|atender)`),
  new RegExp(`\\b(?:va|van)\\s+a\\s+(?:escribir|atender)\\s+${PERSONA}\\b`),
  /\b(?:te|lo|la)\s+(?:paso|derivo|transfiero)\s+(?:con|a)\b/,
  /\b(?:pase|derive)\s+tu\s+(?:consulta|respuesta|caso|solicitud|pedido|reclamo)\b/,
];

export function prometeContacto(texto: string): boolean {
  const frases = texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/(?<=[.!?\n])\s*/);
  // Una pregunta es un ofrecimiento («¿querés que te contacte una persona?»), no una promesa.
  return frases.some((frase) => !frase.trimEnd().endsWith("?") && PROMESAS.some((promesa) => promesa.test(frase)));
}
