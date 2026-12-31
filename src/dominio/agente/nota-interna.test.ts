import { describe, expect, it } from "vitest";
import { tieneNotaInterna } from "./nota-interna.js";

describe("tieneNotaInterna", () => {
  it.each(["Solicitud en curso (falta recibo). No derivar.\n\nHola, Mariana.", "Escenario E26.\nHola", "Llamo a revisar_recibo. Hola"])("sí: %s", (texto) => expect(tieneNotaInterna(texto)).toBe(true));
  it.each(["Te derivo con Beneficios.", "Voy a derivar tu consulta a una persona.", "Tu solicitud está en curso, falta el recibo.", "Me quedó tu CBU 2850590940090418135201."])("no: %s", (texto) => expect(tieneNotaInterna(texto)).toBe(false));
});
