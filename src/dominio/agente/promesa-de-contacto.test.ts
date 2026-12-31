import { describe, expect, it } from "vitest";
import { prometeContacto } from "./promesa-de-contacto.js";

describe("prometeContacto", () => {
  it.each([
    "Una persona de Red Unisol te va a contactar para seguir.",
    "Listo. Te van a llamar mañana.",
    "Un asesor se comunicará con vos.",
    "En breve te va a escribir un vendedor.",
    "Le pasé tu consulta al equipo de Cobranzas.",
    "Te derivo con un compañero.",
  ])("sí: %s", (texto) => expect(prometeContacto(texto)).toBe(true));

  it.each([
    "¡Recibido! ¿Me pasás la constancia de CBU?",
    "El equipo de análisis te va a avisar por este chat cómo sigue.",
    "Cuando esté la respuesta te llega un enlace por acá.",
    "¿Querés que te contacte una persona?",
    "¿Preferís que un asesor te llame?",
    "Podés escribir vos al banco o llamar al 0800.",
  ])("no: %s", (texto) => expect(prometeContacto(texto)).toBe(false));
});
