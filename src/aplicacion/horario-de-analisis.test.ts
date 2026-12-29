import { expect, it } from "vitest";
import { atiendenPersonas, siNoEstanAnalizando, siNoEstanAtendiendo } from "./horario-de-analisis.js";

// Hora de Argentina; el 29/12/2026 es martes y el 2/1/2027, sábado.
it.each([
  ["2026-12-29T09:00", true], ["2026-12-29T16:29", true], ["2026-12-29T08:59", false], ["2026-12-29T16:30", false],
  ["2026-12-29T23:00", false], ["2027-01-02T11:00", false],
])("%s: atienden personas %s", (hora, atienden) => {
  const at = new Date(`${hora}:00-03:00`);
  expect(atiendenPersonas(at)).toBe(atienden);
  expect(siNoEstanAnalizando(at).includes("de lunes a viernes de 9 a 16:30")).toBe(!atienden);
  expect(siNoEstanAtendiendo(at) === "").toBe(atienden);
});
