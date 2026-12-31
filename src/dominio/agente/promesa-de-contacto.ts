// Si el mensaje dice que alguien lo va a contactar o que ya se pasó el caso. Se usa para que no quede como promesa vacía:
// decirlo exige haber derivado. Que «el equipo te va a avisar por este chat» no cuenta: de eso se ocupa el agente.
const PERSONA = "(?:una persona|alguien|un companero|una companera|un asesor|una asesora|un vendedor|una vendedora|un representante)";
const EQUIPO = `(?:${PERSONA}|la persona|el equipo|cobranzas|beneficios)`;
const TE = "(?:te|lo|la|los|las|le|les)";
const CASO = "(?:la|tu|su|el|este|esta)\\s+(?:consulta|respuesta|caso|solicitud|pedido|reclamo|mensaje|cbu)";
const PROMESAS = [
  `\\b${TE}\\s+van?\\s+a\\s+(?:contactar|llamar|contestar|responder|escribir)\\b`,
  `\\b${TE}\\s+(?:contactaran?|llamaran?|contestaran?|responderan?|escribiran?|contactan?)\\b`,
  "\\bse\\s+van?\\s+a\\s+(?:contactar|comunicar|poner en contacto)\\b",
  "\\bse\\s+(?:contactaran?|comunicaran?|pondran?\\s+en\\s+contacto)\\b",
  `\\b${PERSONA}\\b.{0,60}\\bvan?\\s+a\\s+\\w+`,
  `\\b${PERSONA}\\s+(?:del equipo\\s+|de red unisol\\s+)?${TE}\\s+\\w+`,
  `\\bvan?\\s+a\\s+(?:escribir|atender)\\s+${PERSONA}\\b`,
  `\\b(?:te|lo|la)\\s+(?:paso|derivo|transfiero)\\s+(?:con\\b|al equipo\\b|a\\s+${EQUIPO}\\b)`,
  `\\bles?\\s+(?:pase|paso|pasamos|derive|derivo)\\s+${CASO}\\b`,
  `\\b(?:pase|paso|pasamos|derive|derivo)\\s+${CASO}\\b.{0,120}\\b(?:al equipo|(?:a|con)\\s+${EQUIPO})\\b`,
].map((patron) => new RegExp(patron));
const NEGADA = new RegExp(`\\b(?:no|nadie|nunca)\\s+(?:${TE}|se)\\s+van?\\s+a\\s+\\w+`, "g");
// Un ofrecimiento no es una promesa: «¿querés que te contacte una persona?», «si después lo necesitás, me escribís y le paso tu consulta».
const OFRECIMIENTO = /\b(?:queres|preferis|necesitas|te parece|te sirve)\s+(?:que|si)\b|\b(?:me escribis|escribime|avisame|me avisas)\s+y\b/;

// El análisis lo sigue el agente: «el equipo de análisis te va a contestar por este chat» no es un pase.
const DE_ANALISIS = /\bel equipo(?: de analisis)? (?:te|le|lo|la) va a (?:contestar|responder|escribir)\b|\bpas(?:o|e|amos) (?:la|tu|su) solicitud al equipo de analisis\b/g;

export function prometeContacto(texto: string): boolean {
  const frases = texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/(?<=[.!?\n])\s*/);
  return frases.some((frase) => {
    if (OFRECIMIENTO.test(frase)) return false;
    const limpia = frase.replace(NEGADA, "").replace(DE_ANALISIS, "").replace(/\bsi alguien\b/g, "");
    return PROMESAS.some((promesa) => promesa.test(limpia));
  });
}
