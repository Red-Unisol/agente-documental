import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DependenciasDelPedido } from "../../aplicacion/atender-pedido.js";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import { usoVacio } from "../../dominio/costos/uso.js";
import type { Precalificacion } from "../../puertos/precalificador.js";
import { crearServidorDePedidos } from "./servidor-de-pedidos.js";

const TOKEN = "token-de-prueba-largo";
const uso = { modelo: "simulado", entrada: 0, salida: 0 };
let servidor: Server | undefined;
afterEach(() => void servidor?.close());

function armar(argumentos: Record<string, unknown>, precalificacion: Precalificacion, lectorDeDatos?: DependenciasDelPedido["lectorDeDatos"]) {
  const precalificar = vi.fn(async (_id: string, _datos: unknown) => precalificacion);
  let vuelta = 0;
  const modelo = {
    completar: async () =>
      vuelta++ % 2 === 0
        ? { tipo: "llamadas", llamadas: [{ id: "1", nombre: "anotar_datos", argumentos }], original: undefined, uso }
        : { tipo: "texto", texto: "¿En qué banco cobrás?", uso },
  } as unknown as DependenciasDelPedido["modelo"];
  servidor = crearServidorDePedidos(
    { modelo, ...(lectorDeDatos && { lectorDeDatos }), precalificador: { precalificar }, crm: { transferirConversacion: async () => Promise.reject(new Error("sin pase")) }, reloj: { ahora: () => new Date() } },
    { token: TOKEN, registrar: () => undefined },
  ).listen(0);
  const { port } = servidor.address() as AddressInfo;
  const llamar = (cuerpo: unknown, token = TOKEN) =>
    fetch(`http://127.0.0.1:${port}/pedidos/responder`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(cuerpo) });
  return { llamar, precalificar };
}

describe("servidor del pedido de datos", () => {
  it("contesta con lo del formulario ya cargado y retoma desde el pedido que devolvió", async () => {
    const { llamar, precalificar } = armar({}, { tipo: "faltan", campos: ["banco"] });
    const primero = await (await llamar({ gestion: 7, pedido: null, mensajes: ["hola", "quiero un préstamo"], datos: { provincia: "Catamarca", situacion_laboral: "Docente" } })).json();
    expect(primero).toMatchObject({ estado: "pidiendo", respuesta: "¿En qué banco cobrás?", datos: { provincia: "Catamarca", situacion_laboral: "Docente" } });
    expect(precalificar.mock.calls[0]).toEqual(["7", { provincia: "Catamarca", situacionLaboral: "Docente" }]);
    const segundo = await (await llamar({ gestion: 7, pedido: primero.pedido, mensajes: ["en el nación"] })).json();
    expect(segundo.pedido.mensajes.map((m: { texto: string }) => m.texto)).toEqual(["hola\nquiero un préstamo", "¿En qué banco cobrás?", "en el nación", "¿En qué banco cobrás?"]);
    expect(segundo.datos.provincia).toBe("Catamarca");
  });

  it("no le devuelve a Nexo un organismo que no conoce", async () => {
    const { llamar } = armar({ situacionLaboral: "Jubilado", organismo: "fuerzas_federales" }, { tipo: "faltan", campos: ["cuil"] });
    const contestado = await (await llamar({ gestion: 7, pedido: null, mensajes: ["jubilado, me paga el iaf"] })).json();
    expect(contestado.datos).toEqual({ situacion_laboral: "Retirado de fuerzas federales" });
  });

  it("lee la foto, reconoce el tipo por el contenido y no devuelve el archivo", async () => {
    const leer = vi.fn(async (_archivo: Archivo) => ({ datos: {}, uso: usoVacio("simulado") }));
    const { llamar } = armar({}, { tipo: "faltan", campos: ["banco"] }, { leer });
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
    const pdf = Buffer.from("%PDF-1.7 contenido").toString("base64");
    const audio = Buffer.from("OggS contenido").toString("base64");
    const contestado = await (await llamar({ gestion: 7, pedido: null, mensajes: ["[Mandó una imagen]"], archivos: [{ id: "a", contenidoBase64: jpg }, { id: "b", contenidoBase64: pdf }, { id: "c", contenidoBase64: audio }] })).json();
    expect(leer.mock.calls.map(([archivo]) => archivo.tipoMime)).toEqual(["image/jpeg", "application/pdf"]);
    expect(contestado.pedido.archivos).toEqual([]);
    expect(JSON.stringify(contestado)).not.toContain(jpg);
  });

  it("acepta una foto de 5 MB", async () => {
    const { llamar } = armar({}, { tipo: "faltan", campos: ["banco"] });
    const foto = Buffer.alloc(5 * 1024 * 1024).toString("base64");
    expect((await llamar({ gestion: 7, pedido: null, mensajes: ["foto"], archivos: [{ id: "a", contenidoBase64: foto }] })).status).toBe(200);
  });

  it("con todo, se despide y avisa que ya se recibió", async () => {
    const { llamar } = armar({ banco: "Otros" }, { tipo: "recibida" });
    expect(await (await llamar({ gestion: 7, pedido: null, mensajes: ["hola"] })).json()).toMatchObject({ estado: "recibido", respuesta: expect.stringContaining("ya tengo todo") });
  });

  it("si Nexo falla y tampoco recibe el pase, contesta error para que Nexo se ocupe", async () => {
    const { llamar } = armar({}, { tipo: "derivar", motivo: "x" });
    expect((await llamar({ gestion: 7, pedido: null, mensajes: ["hola"] })).status).toBe(500);
  });

  it("rechaza sin token, un cuerpo inválido o el pedido de otra gestión", async () => {
    const { llamar } = armar({}, { tipo: "recibida" });
    expect((await llamar({}, "otro")).status).toBe(401);
    expect((await llamar({ gestion: "7" })).status).toBe(400);
    expect((await llamar({ gestion: 7, pedido: { id: "8", mensajes: [], auditoria: [] }, mensajes: ["hola"] })).status).toBe(400);
  });
});
