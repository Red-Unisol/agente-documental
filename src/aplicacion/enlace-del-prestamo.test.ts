import { describe, expect, it } from "vitest";
import { respuestaALaPlantilla } from "./enlace-del-prestamo.js";

describe("respuesta a la plantilla", () => {
  it("reconoce los botones y un sí o un no a secas, también con el mensaje citado arriba", () => {
    for (const texto of ["Sí, quiero asesoramiento", "si", "Sí!", "¡Hola! Vimos que tu consulta quedó pendiente. ¿Continuamos por este medio?\nSí, quiero asesoramiento"]) expect(respuestaALaPlantilla(texto)).toBe("si");
    for (const texto of ["No, gracias", "no", "No gracias."]) expect(respuestaALaPlantilla(texto)).toBe("no");
  });

  it("lo demás lo contesta el modelo", () => {
    for (const texto of ["", "no entiendo", "sí pero cuánto me dan", "¿Cuánto me dan?\nSí", "ya no lo quiero", "hola"]) expect(respuestaALaPlantilla(texto)).toBeUndefined();
  });
});
