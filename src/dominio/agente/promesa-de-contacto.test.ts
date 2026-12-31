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
    "Le pasé la consulta a Cobranzas y Administración y te van a contestar por este mismo chat.",
    "Recibí el CBU: una persona lo cambia en tu solicitud.",
    "Trabaja con una mutual asociada; una persona te va a pasar el contacto.",
    "No figura en curso: una persona te va a dar el detalle.",
    "Le paso tu caso a un compañero.",
    "El equipo de análisis te va a llamar mañana.",
    "Te paso con el equipo de análisis.",
    "Una persona te va a llamar, ¿dale?",
  ])("sí: %s", (texto) => expect(prometeContacto(texto)).toBe(true));

  it.each([
    "¡Recibido! ¿Me pasás la constancia de CBU?",
    "El equipo de análisis te va a avisar por este chat cómo sigue.",
    "Cuando esté la respuesta te llega un enlace por acá.",
    "¿Querés que te contacte una persona?",
    "¿Preferís que un asesor te llame?",
    "Si querés que una persona del equipo revise tu caso, avisame y se lo paso.",
    "Te paso a detallar los requisitos.",
    "Ya tengo todo: paso tu solicitud al equipo de análisis.",
    "El equipo de análisis te va a contestar por este chat.",
    "El equipo te va a responder por acá cuando la revise.",
    "Si alguien te puede ayudar a entrar a CiDi, mejor.",
    "Si alguien te pide claves, no se las des.",
    "Con eso la paso a análisis.",
    "Nadie te va a llamar para pedirte claves.",
    "No te van a llamar: seguimos por acá.",
    "Tu solicitud se pondrá en revisión.",
    "Después, si lo seguís necesitando, me escribís y se lo paso.",
    "Si después todavía necesitás ayuda, escribime y le paso tu consulta.",
    "Podés escribir vos al banco o llamar al 0800.",
  ])("no: %s", (texto) => expect(prometeContacto(texto)).toBe(false));
});
