import { describe, expect, it } from "vitest";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { PrecalificadorSimulado } from "../adaptadores/memoria/precalificador-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { usoVacio } from "../dominio/costos/uso.js";
import { nuevoPedido, type PedidoDeDatos } from "../dominio/pedido/pedido-de-datos.js";
import type { EleccionDelModelo, ModeloConversacional, PeticionAlModelo, RespuestaDelModelo } from "../puertos/modelo-conversacional.js";
import type { Precalificador } from "../puertos/precalificador.js";
import { atenderMensaje } from "./atender-mensaje.js";
import { atenderPedido } from "./atender-pedido.js";
import { configuracionInicial } from "./configuracion-inicial.js";

const CUIL = "20-12345678-6";
const archivo = { id: "a1", nombre: "recibo.png", tipoMime: "image/png", bytes: new Uint8Array() };

class ModeloGuionado implements ModeloConversacional {
  readonly peticiones: PeticionAlModelo[] = [];
  constructor(private readonly respuestas: EleccionDelModelo[]) {}

  async completar(peticion: PeticionAlModelo): Promise<RespuestaDelModelo> {
    this.peticiones.push({ ...peticion, mensajes: [...peticion.mensajes] });
    const siguiente = this.respuestas.shift();
    if (!siguiente) throw new Error("El modelo guionado se quedó sin respuestas");
    return { ...siguiente, uso: usoVacio("guionado") };
  }
}

const anotar = (argumentos: object): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "1", nombre: "anotar_datos", argumentos }] });
const derivar: EleccionDelModelo = { tipo: "llamadas", llamadas: [{ id: "2", nombre: "pasar_a_persona", argumentos: { motivo: "estado de cuenta" } }] };
const decir = (texto: string): EleccionDelModelo => ({ tipo: "texto", texto });

function armar(respuestas: EleccionDelModelo[], precalificador: Precalificador = new PrecalificadorSimulado()) {
  const modelo = new ModeloGuionado(respuestas);
  const crm = new CrmSimulado();
  return { modelo, crm, dependencias: { modelo, crm, precalificador, reloj: new RelojFijo(new Date(2026, 11, 11)) } };
}

const pedido = (datos: PedidoDeDatos["datos"] = {}) => ({ ...nuevoPedido("c1", "chat-1", "Mariana"), datos });
const completo = { situacionLaboral: "Docente", provincia: "Catamarca", banco: "Banco de la Nacion Argentina" } as const;
const resultadoDeLaHerramienta = (modelo: ModeloGuionado) => modelo.peticiones[1]?.mensajes.at(-1);

describe("pedido de datos", () => {
  it("anota lo que dijo y le indica al modelo un solo dato para pedir", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Docente" }), decir("¿En qué provincia?")]);
    const { pedido: final, respuesta } = await atenderPedido(pedido(), { texto: "hola, soy docente" }, dependencias);

    expect(modelo.peticiones[0]?.herramientaObligatoria).toBe("anotar_datos");
    expect(modelo.peticiones[1]?.herramientaObligatoria).toBeUndefined();
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { resultado: "falta", pedir: expect.stringContaining("provincia") } });
    expect(final.datos.situacionLaboral).toBe("Docente");
    expect(respuesta).toBe("¿En qué provincia?");
  });

  it("se presenta sólo en el primer mensaje", async () => {
    const { modelo, dependencias } = armar([anotar({}), decir("Hola, soy el asistente."), anotar({}), decir("¿De qué trabajás?")]);
    const primero = await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    await atenderPedido(primero.pedido, { texto: "quiero un crédito" }, dependencias);
    expect(modelo.peticiones[0]?.sistema).toContain("ES TU PRIMER MENSAJE");
    expect(modelo.peticiones[2]?.sistema).not.toContain("ES TU PRIMER MENSAJE");
  });

  it("un valor que no está en la lista no se anota", async () => {
    const { modelo, dependencias } = armar([anotar({ provincia: "Uruguay" }), decir("¿De qué provincia sos?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "de Uruguay" }, dependencias);
    expect(final.datos).toEqual({});
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { error: expect.any(String) } });
  });

  it("no le pide provincia ni banco a un jubilado de ANSES", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado Nacional" }), decir("¿Tu CUIL?")]);
    await atenderPedido(pedido(), { texto: "jubilado de anses" }, dependencias);
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("CUIL") } });
  });

  it("el CUIL llega a Nexo pero no al modelo ni al historial", async () => {
    const precalificador = new PrecalificadorSimulado();
    const { modelo, dependencias } = armar([anotar({}), decir("¡Listo! Mandame el recibo.")], precalificador);
    const { pedido: final } = await atenderPedido(pedido(completo), { texto: `es ${CUIL}` }, dependencias);

    expect(precalificador.consultas.at(-1)?.cuil).toBe("20123456786");
    expect(JSON.stringify(modelo.peticiones)).not.toContain("12345678");
    expect(JSON.stringify([final.mensajes, final.auditoria])).not.toContain("12345678");
  });

  it("al calificar sigue con el pedido del recibo y conserva lo que ya mandó", async () => {
    const { dependencias } = armar([anotar({}), decir("Ya recibí tu archivo.")]);
    const { conversacion } = await atenderPedido(pedido(completo), { texto: CUIL, archivos: [archivo] }, dependencias);
    expect(conversacion).toMatchObject({ id: "c1", estado: "activa", ficha: { negociacionId: "SIM-PEDIDO" }, archivos: [{ id: "a1" }] });
    expect(conversacion?.mensajes).toHaveLength(2);

    const conversaciones = new ConversacionesEnMemoria();
    if (conversacion) await conversaciones.guardar(conversacion);
    const modelo = new ModeloGuionado([{ tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] }, decir("Sigo con tu recibo.")]);
    const lector = { leer: async () => Promise.reject(new Error("no se usa")) };
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "¿llegó?" }, { ...dependencias, crm: new CrmSimulado(), modelo, lector, conversaciones, configuracion: new ConfiguracionEnMemoria(configuracionInicial) });
    expect(resultado).toMatchObject({ tipo: "respondio", texto: "Sigo con tu recibo." });
  });

  it("si no califica le pasa el texto de Nexo, no deriva y no vuelve a evaluar", async () => {
    const precalificador = new PrecalificadorSimulado();
    const { modelo, crm, dependencias } = armar([anotar({}), decir("Por el momento no."), anotar({ situacionLaboral: "Docente" }), decir("Ya lo evaluamos.")], precalificador);
    const primero = await atenderPedido(pedido({ ...completo, situacionLaboral: "Monotributista" }), { texto: CUIL }, dependencias);
    expect(primero.pedido.estado).toBe("no_califica");
    expect(primero.conversacion).toBeUndefined();
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { mensaje: expect.stringContaining("no estamos otorgando") } });

    const segundo = await atenderPedido(primero.pedido, { texto: "bueno, en realidad soy docente" }, dependencias);
    expect(segundo.pedido.estado).toBe("no_califica");
    expect(precalificador.consultas).toHaveLength(1);
    expect(crm.acciones).toEqual([]);
  });

  it("otro tema pasa a una persona y después el agente no escribe más", async () => {
    const { modelo, crm, dependencias } = armar([anotar({}), derivar, decir("Te paso con alguien.")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "quiero mi estado de cuenta" }, dependencias);
    expect(final.estado).toBe("derivado");
    expect(crm.acciones).toEqual([{ tipo: "transferencia", chatId: "chat-1", destino: "vendedor", motivo: "estado de cuenta" }]);

    expect((await atenderPedido(final, { texto: "hola?" }, dependencias)).respuesta).toBeUndefined();
    expect(modelo.peticiones).toHaveLength(3);
  });

  it("si Nexo no responde, lo sigue una persona", async () => {
    const { crm, dependencias } = armar([anotar({}), decir("")], { precalificar: async () => Promise.reject(new Error("caído")) });
    const resultado = await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    expect(resultado).toMatchObject({ pedido: { estado: "derivado" }, respuesta: expect.stringContaining("Una persona") });
    expect(crm.acciones).toHaveLength(1);
  });

  it("si el modelo no termina de responder, lo sigue una persona", async () => {
    const { crm, dependencias } = armar([anotar({}), anotar({}), anotar({}), anotar({})]);
    const resultado = await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    expect(resultado).toMatchObject({ pedido: { estado: "derivado" }, respuesta: expect.stringContaining("Una persona") });
    expect(crm.acciones).toHaveLength(1);
  });

  it("no puede usar las herramientas del recibo", async () => {
    const { crm, dependencias } = armar([{ tipo: "llamadas", llamadas: [{ id: "1", nombre: "revisar_recibo", argumentos: {} }] }, decir("¿En qué trabajás?")]);
    await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    expect(crm.acciones).toEqual([]);
  });
});
