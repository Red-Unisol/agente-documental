import { todasLasHerramientas } from "./herramientas.js";

// Si en el mensaje se coló algo que el modelo escribió para sí mismo («Falta recibo. No derivar.») o el nombre de algo interno.
// Es a propósito angosto: «te derivo con…» o «derivar tu consulta» se le puede decir a un socio.
const HERRAMIENTAS = Object.keys(todasLasHerramientas).filter((nombre) => nombre.includes("_"));
const NOTAS = [
  /\bno (?:lo |la )?derivar\b/i,
  /\bderivar (?:al vendedor|a cobranzas|a beneficios)\b/i,
  /\bescenario E?\d{1,2}\b/i,
  /DATOS PARA LA SOLICITUD|DATOS DE SU NEGOCIACIÓN|FICHA DEL SOCIO/,
  /\[Aviso del sistema/i,
  new RegExp(`\\b(?:${HERRAMIENTAS.join("|")})\\b`),
];

export function tieneNotaInterna(texto: string): boolean {
  return NOTAS.some((nota) => nota.test(texto));
}
