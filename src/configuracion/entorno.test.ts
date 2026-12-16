import { describe, expect, it } from "vitest";
import { leerEntornoBitrix } from "./entorno.js";

const minimo = { BITRIX24_TOKENS_ARCHIVO: "tokens.json", BITRIX24_URL_PUBLICA: "https://agente.ejemplo.com", BITRIX24_USUARIO_PRUEBA: "7" };

describe("entorno del bot", () => {
  it("con lo mínimo, el resto toma sus valores por defecto y el modo de prueba queda apagado", () => {
    const entorno = leerEntornoBitrix(minimo);
    expect(entorno).toMatchObject({ BITRIX24_PUERTO_EVENTOS: 3000, AGENTE_MODO: "canal", AGENTE_DATOS_CARPETA: "datos/conversaciones" });
    expect(entorno.AGENTE_CLAVE_DE_PRUEBAS).toBeUndefined();
  });

  it("una variable opcional vacía (como queda en un .env sin completar) vale lo mismo que no ponerla", () => {
    const entorno = leerEntornoBitrix({ ...minimo, AGENTE_CLAVE_DE_PRUEBAS: "", BITRIX24_USUARIO_AGENTE: "", AGENTE_LISTA_BLANCA: "", BITRIX24_NEGOCIACION_PRUEBA: "" });
    expect(entorno.AGENTE_CLAVE_DE_PRUEBAS).toBeUndefined();
    expect(entorno.BITRIX24_USUARIO_AGENTE).toBeUndefined();
    expect(entorno.AGENTE_LISTA_BLANCA).toBeUndefined();
    expect(entorno.BITRIX24_NEGOCIACION_PRUEBA).toBeUndefined();
  });

  it("la clave de pruebas no puede ser corta", () => {
    expect(() => leerEntornoBitrix({ ...minimo, AGENTE_CLAVE_DE_PRUEBAS: "1234" })).toThrow(/AGENTE_CLAVE_DE_PRUEBAS/);
  });

  it("en VENTAS pide la devolución a Nexo, el modo asignación y el usuario del agente", () => {
    const ventas = { ...minimo, AGENTE_EMBUDO: "ventas", AGENTE_MODO: "asignacion", BITRIX24_USUARIO_AGENTE: "127363", NEXO_URL_DEVOLUCIONES: "http://redunisol-nexo-web:8000/api/agente-vendedor/devoluciones", NEXO_AGENTE_VENDEDOR_TOKEN: "x".repeat(32) };
    expect(leerEntornoBitrix(ventas).AGENTE_EMBUDO).toBe("ventas");
    expect(() => leerEntornoBitrix({ ...ventas, NEXO_URL_DEVOLUCIONES: "", NEXO_AGENTE_VENDEDOR_TOKEN: "" })).toThrow(/NEXO_URL_DEVOLUCIONES/);
    expect(() => leerEntornoBitrix({ ...ventas, AGENTE_MODO: "canal" })).toThrow(/AGENTE_MODO/);
    expect(() => leerEntornoBitrix({ ...ventas, BITRIX24_USUARIO_AGENTE: "" })).toThrow(/BITRIX24_USUARIO_AGENTE/);
    expect(() => leerEntornoBitrix({ ...ventas, AGENTE_CLAVE_DE_PRUEBAS: "clave-larga-de-prueba" })).toThrow(/AGENTE_CLAVE_DE_PRUEBAS/);
  });

  it("la URL y el token de la devolución van juntos", () => {
    expect(() => leerEntornoBitrix({ ...minimo, NEXO_URL_DEVOLUCIONES: "http://nexo/api/agente-vendedor/devoluciones" })).toThrow(/NEXO_AGENTE_VENDEDOR_TOKEN/);
    const conNexo = { ...minimo, NEXO_URL_DEVOLUCIONES: "http://nexo/api/agente-vendedor/devoluciones", NEXO_AGENTE_VENDEDOR_TOKEN: "x".repeat(32) };
    expect(() => leerEntornoBitrix(conNexo)).toThrow(/NEXO_URL_DEVOLUCIONES/); // En el embudo de prueba, no.
    expect(leerEntornoBitrix(minimo).AGENTE_EMBUDO).toBe("prueba");
  });

  it("dice qué variable falta", () => {
    expect(() => leerEntornoBitrix({ BITRIX24_TOKENS_ARCHIVO: "tokens.json" })).toThrow(/BITRIX24_URL_PUBLICA/);
  });
});
