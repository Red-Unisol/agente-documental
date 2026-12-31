import { describe, expect, it } from "vitest";
import { tieneNotaInterna } from "./nota-interna.js";

describe("tieneNotaInterna", () => {
  it.each(["Solicitud en curso (falta recibo). No derivar.\n\nHola, Mariana.", "Escenario E26.\nHola", "Solicitud en curso, falta recibo. Personal activo.\n\nHola, Mariana, te escribo de Red Unisol.", "Llamo a revisar_recibo. Hola", "Cargo E26. Hola", "Tu CBU es 2850590940090418135201 [CBU guardado]."])("sí: %s", (texto) => expect(tieneNotaInterna(texto)).toBe(true));
  it.each(["Te derivo con Beneficios.", "¡Buen día!\nHola, Mariana.", "Entrá a CiDi → Mis recibos → Descargar PDF.", "Ya cargué 2 archivos tuyos.", "¡Recibido!\n\nHola Mariana, gracias.", "¡Hola, Mariana!\n\nTe escribo de Red Unisol.", "Voy a derivar tu consulta a una persona.", "Puedo derivar a beneficios tu consulta.", "Tu solicitud está en curso, falta el recibo.", "Me quedó tu CBU 2850590940090418135201."])("no: %s", (texto) => expect(tieneNotaInterna(texto)).toBe(false));
});
