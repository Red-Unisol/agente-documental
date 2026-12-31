import { describe, expect, it, vi } from "vitest";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import { usoVacio } from "../dominio/costos/uso.js";
import type { EstadoDeNegociacion, Liquidacion } from "../dominio/tipos.js";
import type { PeticionAlModelo } from "../puertos/modelo-conversacional.js";
import { atenderMensaje } from "./atender-mensaje.js";
import { configuracionInicial } from "./configuracion-inicial.js";
import type { Dependencias } from "./dependencias.js";
import { DATO_DEL_RECIBO, faltaElRecibo } from "./recibo-ya-cargado.js";

const ficha = { negociacionId: "N-1", nombre: "Mariana", dni: "12345678", provincia: "Catamarca", convenio: "Amejuca", sectorDeclarado: "publico" as const };
const liquidacion: Liquidacion = { empleador: "Ministerio", cuil: "27-12345678-0", dni: undefined, periodo: { anio: 2026, mes: 9 }, provincia: "Catamarca", sector: "publico", conHaberes: true };
const conRecibo = (id = "77"): EstadoDeNegociacion => ({ hayQuePedirElRecibo: false, reciboPorRevisar: { id, ruta: "/r" }, datos: [{ etiqueta: DATO_DEL_RECIBO, valor: "sí" }] });

async function armar(cambios: Partial<Liquidacion> = {}, estado = conRecibo()) {
  const conversaciones = new ConversacionesEnMemoria();
  await conversaciones.guardar(nuevaConversacion("c1", "chat-1", ficha));
  const crm = new CrmSimulado(estado);
  const peticiones: PeticionAlModelo[] = [];
  const leer = vi.fn(async () => ({ lectura: { legible: true, otrosDocumentos: [], liquidaciones: [{ ...liquidacion, ...cambios }] }, uso: usoVacio("guionado") }));
  const dependencias: Dependencias = {
    modelo: { completar: async (peticion) => { peticiones.push(peticion); return { tipo: "texto", texto: "Hola Mariana.", uso: usoVacio("guionado") }; } },
    lector: { leer },
    crm,
    conversaciones,
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: new RelojFijo(new Date(2026, 9, 28)),
  };
  const escribir = async (texto = "hola") => (await atenderMensaje({ conversacionId: "c1", texto }, dependencias)).conversacion;
  return { crm, leer, peticiones, estado, dependencias, escribir };
}

describe("el recibo que ya estaba cargado en la negociación", () => {
  it("si sirve, no lo pide: queda aceptado y sigue con los datos que faltan", async () => {
    const t = await armar();
    const conversacion = await t.escribir();
    expect(conversacion.estado).toBe("juntando_datos");
    expect(conversacion.solicitud?.reciboArchivoId).toBe("crm-77");
    expect(t.peticiones[0]?.sistema).toContain("Ya se revisó y sirve. No se lo pidas");
    expect(t.peticiones[0]?.sistema).toContain("DATOS PARA LA SOLICITUD (después del recibo");
    await t.escribir("dale");
    expect(t.leer).toHaveBeenCalledTimes(1);
    expect(t.peticiones[1]?.sistema).not.toContain("Ya se revisó");
  });

  it("si es viejo, dice qué falló y pide otro, y no lo vuelve a leer", async () => {
    const t = await armar({ periodo: { anio: 2026, mes: 3 } });
    const conversacion = await t.escribir();
    expect(conversacion.estado).toBe("activa");
    expect(t.crm.acciones).toEqual([]);
    const sistema = t.peticiones[0]?.sistema ?? "";
    expect(sistema).toContain("no sirve: El recibo es de marzo 2026");
    expect(sistema).toContain("Recibo que necesitamos: el de");
    expect(sistema).toContain(`${DATO_DEL_RECIBO}: hay uno, pero no sirve`);
    expect(faltaElRecibo(conversacion, t.estado)).toBe(true);
    const leidas = t.leer.mock.calls.length;
    await t.escribir("ok");
    expect(t.leer).toHaveBeenCalledTimes(leidas);
  });

  it("si cargan otro, lo mira", async () => {
    const t = await armar({ periodo: { anio: 2026, mes: 3 } });
    const conversacion = await t.escribir();
    expect(faltaElRecibo(conversacion, conRecibo("78"))).toBe(false);
    t.estado.reciboPorRevisar = { id: "78", ruta: "/r2" };
    expect((await t.escribir("ya lo cargaron")).reciboYaMirado).toBe("78");
  });

  it("si no se puede bajar, lo pide como siempre", async () => {
    const t = await armar();
    t.crm.bajarRecibo = async () => { throw new Error("HTTP 403"); };
    const conversacion = await t.escribir();
    expect(conversacion).toMatchObject({ estado: "activa", archivos: [] });
    expect(t.peticiones[0]?.sistema).toContain("Recibo que necesitamos: el de");
    expect(faltaElRecibo(conversacion, t.estado)).toBe(true);
  });

  it("si lo tiene que ver una persona, lo deriva sin pedirle nada", async () => {
    const t = await armar({ sector: "privado" });
    expect((await t.escribir()).estado).toBe("derivada");
    expect(t.crm.acciones.map((a) => a.tipo)).toContain("transferencia");
    expect(t.peticiones[0]?.sistema).toContain("No le pidas el recibo");
  });

  it("si no se puede leer, lo pide; si falla mover la etapa, igual queda aceptado o derivado", async () => {
    const t = await armar();
    t.leer.mockRejectedValueOnce(new Error("sin lector"));
    expect((await t.escribir()).estado).toBe("activa");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [liquidacion, estado] of [[{}, "juntando_datos"], [{ sector: "privado" }, "derivada"]] as const) {
      const otra = await armar(liquidacion);
      vi.spyOn(otra.crm, "moverEtapa").mockRejectedValue(new Error("503"));
      const pase = vi.spyOn(otra.crm, "transferirConversacion");
      expect((await otra.escribir()).estado).toBe(estado);
      expect(pase).toHaveBeenCalledTimes(estado === "derivada" ? 1 : 0);
    }
    error.mockRestore();
  });

  it("no vuelve a subir el que ya estaba, y toma el CBU que venga en ese mensaje", async () => {
    const t = await armar();
    const conversacion = await t.escribir("hola, mi cbu es 2850590940090418135201");
    expect(t.crm.acciones.map((a) => a.tipo)).not.toContain("recibo_cargado");
    expect(conversacion.solicitud?.cbu).toBe("2850590940090418135201");
    expect(JSON.stringify(conversacion.mensajes)).toContain("2850590940090418135201");
  });

  it("también toma el CBU de la constancia que mandó con ese mensaje", async () => {
    const t = await armar();
    t.leer.mockResolvedValueOnce({ lectura: { legible: true, otrosDocumentos: ["constancia_bancaria"], liquidaciones: [], cbu: "2850590940090418135201" } as never, uso: usoVacio("guionado") });
    const constancia = { id: "a1", nombre: "cbu.png", tipoMime: "image/png", bytes: new Uint8Array() };
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [constancia] }, t.dependencias);
    expect(conversacion.solicitud).toMatchObject({ reciboArchivoId: "crm-77", cbu: "2850590940090418135201", constanciaArchivoId: "a1" });
  });

  it("si la respuesta falla después de derivarlo, no se pierde la derivación", async () => {
    const t = await armar({ sector: "privado" });
    t.dependencias.modelo = { completar: async () => { throw new Error("sin modelo"); } };
    await t.escribir();
    expect((await t.dependencias.conversaciones.obtener("c1"))?.estado).toBe("derivada");
    expect(t.crm.acciones.filter((a) => a.tipo === "transferencia")).toHaveLength(1);
  });

  it("si la respuesta falla después de aceptarlo, no se pierde lo aceptado", async () => {
    const t = await armar();
    t.dependencias.modelo = { completar: async () => { throw new Error("sin modelo"); } };
    await t.escribir();
    // La sigue una persona, con el recibo ya aceptado.
    const guardada = await t.dependencias.conversaciones.obtener("c1");
    expect(guardada).toMatchObject({ estado: "derivada", solicitud: { reciboArchivoId: "crm-77" } });
  });
});
