import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DependenciasDelPedido } from "../../aplicacion/atender-pedido.js";
import type { Precalificacion } from "../../puertos/precalificador.js";
import { crearServidorDePedidos } from "./servidor-de-pedidos.js";

const TOKEN = "token-de-prueba-largo";
const uso = { modelo: "simulado", entrada: 0, salida: 0 };
let servidor: Server | undefined;
afterEach(() => void servidor?.close());

function armar(argumentos: Record<string, unknown>, precalificacion: Precalificacion) {
  const precalificar = vi.fn(async (_id: string, _datos: unknown) => precalificacion);
  let vuelta = 0;
  const modelo = {
    completar: async () =>
      vuelta++ % 2 === 0
        ? { tipo: "llamadas", llamadas: [{ id: "1", nombre: "anotar_datos", argumentos }], original: undefined, uso }
        : { tipo: "texto", texto: "¿En qué banco cobrás?", uso },
  } as unknown as DependenciasDelPedido["modelo"];
  servidor = crearServidorDePedidos(
    { modelo, precalificador: { precalificar }, crm: { transferirConversacion: async () => Promise.reject(new Error("sin pase")) }, reloj: { ahora: () => new Date() } },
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
