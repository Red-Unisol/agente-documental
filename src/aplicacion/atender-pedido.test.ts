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
    const { modelo, dependencias } = armar([anotar({}), decir("Hola, te escribimos de Red Unisol."), anotar({}), decir("¿De qué trabajás?")]);
    const primero = await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    await atenderPedido(primero.pedido, { texto: "quiero un crédito" }, dependencias);
    expect(modelo.peticiones[0]?.sistema).toContain("ES TU PRIMER MENSAJE");
    expect(modelo.peticiones[0]?.sistema).not.toMatch(/sos el asistente/i);
    expect(modelo.peticiones[2]?.sistema).not.toContain("ES TU PRIMER MENSAJE");
  });

  it("un valor que no está en la lista no se anota", async () => {
    const { modelo, dependencias } = armar([anotar({ provincia: "Uruguay" }), decir("¿De qué provincia sos?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "de Uruguay" }, dependencias);
    expect(final.datos).toEqual({});
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { error: expect.any(String) } });
  });

  it("acepta los valores de la lista aunque el modelo les ponga tildes", async () => {
    const { dependencias } = armar([anotar({ situacionLaboral: "Policía", provincia: "Córdoba", banco: "Banco de la Nación Argentina" }), decir("¿Tu CUIL?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "policía de Córdoba, cobro en el Nación" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Policia", provincia: "Cordoba", banco: "Banco de la Nacion Argentina" });
  });

  it("no le pide provincia ni banco a un jubilado de ANSES", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "anses" }), decir("¿Tu CUIL?")]);
    await atenderPedido(pedido(), { texto: "jubilado de anses" }, dependencias);
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("CUIL") } });
  });

  it("a quien dice sólo que es jubilado le pregunta quién le paga, sin suponerlo", async () => {
    const precalificador = new PrecalificadorSimulado();
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", provincia: "Santa Fe" }), decir("¿Cobrás por ANSES o por una caja provincial?"), anotar({ organismo: "caja_provincial" }), decir("¿Banco?")], precalificador);
    const primero = await atenderPedido(pedido(), { texto: "soy jubilada de Santa Fe" }, dependencias);
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { resultado: "falta", pedir: expect.stringContaining("Quién le paga") } });
    expect(precalificador.consultas).toHaveLength(0);

    const segundo = await atenderPedido(primero.pedido, { texto: "la caja de la provincia" }, dependencias);
    expect(segundo.pedido.datos.situacionLaboral).toBe("Jubilado Provincial");
  });

  it("descarta el organismo que el modelo dedujo sin que se hablara de quién le paga", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "caja_provincial" }), decir("¿Quién te paga?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "soy jubilada de santa fe, era maestra" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Jubilado" });
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("Quién le paga") } });
  });

  it("al que le paga el IAF lo anota como retirado de fuerzas federales, sin provincia ni banco", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "fuerzas_federales" }), decir("¿Tu CUIL?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "jubilado, me paga iaf" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Retirado de fuerzas federales", organismo: "fuerzas_federales" });
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("CUIL") } });
  });

  it.each([{ organismo: "fuerzas_federales" }, { situacionLaboral: "Retirado de fuerzas federales" }])("corrige la caja mal anotada: %o", async (anotado) => {
    const { dependencias } = armar([anotar(anotado), decir("¿Tu CUIL?")]);
    const previo = pedido({ situacionLaboral: "Jubilado Provincial", organismo: "caja_cordoba", provincia: "Cordoba" });
    const { pedido: final } = await atenderPedido(previo, { texto: "no, es retiro militar" }, dependencias);
    expect(final.datos.situacionLaboral).toBe("Retirado de fuerzas federales");
    expect(final.datos.organismo).not.toBe("caja_cordoba");
  });

  it("un retirado que quedó guardado con una caja sigue siendo retirado", async () => {
    const { dependencias } = armar([anotar({}), decir("¿Tu CUIL?")]);
    const { pedido: final } = await atenderPedido(pedido({ situacionLaboral: "Retirado de fuerzas federales", organismo: "caja_provincial" }), { texto: "hola" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Retirado de fuerzas federales" });
  });

  it("si aclara que no es retirado de una fuerza, vuelve a preguntar quién le paga", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Retirado de fuerzas federales" }), decir("¿Tu CUIL?"), anotar({ situacionLaboral: "Jubilado" }), decir("¿Quién te paga?")]);
    const primero = await atenderPedido(pedido(), { texto: "retirado" }, dependencias);
    const { pedido: final } = await atenderPedido(primero.pedido, { texto: "no soy militar, soy jubilado común" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Jubilado" });
    expect(modelo.peticiones[3]?.mensajes.at(-1)).toMatchObject({ resultado: { pedir: expect.stringContaining("Quién le paga") } });
  });

  it.each([
    ["me paga la municipalidad", "caja_municipal", true],
    ["cobro por la municipalidad de Rosario", "caja_municipal", true],
    ["soy retirado de las fuerzas armadas", "fuerzas_federales", true],
    ["de la policía federal", "fuerzas_federales", true],
    ["soy jubilado de Capital Federal", "anses", false],
    ["soy jubilado municipal", "caja_municipal", false],
    ["trabajé en la municipalidad", "caja_municipal", false],
    ["me pagan de la municipalidad", "caja_municipal", true],
    ["cobro la jubilación municipal", "caja_municipal", false],
    ["cobro como jubilado municipal", "caja_municipal", false],
    ["cobro poco, trabajé en la municipalidad", "caja_municipal", false],
  ] as const)("«%s»: ¿dijo quién le paga? %s, %s", async (texto, organismo, loDijo) => {
    const { dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo }), decir("Sigamos.")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto }, dependencias);
    expect(final.datos.organismo).toBe(loDijo ? organismo : undefined);
  });

  it.each(["¿Quién te paga la jubilación?", "¿Quién paga tu jubilación?", "¿De qué organismo cobrás?", "¿Es provincial, municipal o de una fuerza?"])("si ya le preguntó «%s», alcanza con que conteste «municipal»", async (pregunta) => {
    const { dependencias } = armar([anotar({ situacionLaboral: "Jubilado" }), decir(pregunta), anotar({ organismo: "caja_municipal" }), decir("¿Provincia?")]);
    const primero = await atenderPedido(pedido(), { texto: "jubilado" }, dependencias);
    const { pedido: final } = await atenderPedido(primero.pedido, { texto: "municipal" }, dependencias);
    expect(final.datos.situacionLaboral).toBe("Jubilado Municipal");
  });

  it("«jubilado municipal provincial» no dice quién le paga: lo pregunta", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "caja_provincial" }), decir("¿Quién te paga?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "Soy jubilado municipal provincial" }, dependencias);
    expect(final.datos).toEqual({ situacionLaboral: "Jubilado" });
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("Quién le paga") } });
  });

  it.each([["caja_provincial", "Jubilado Provincial"], ["caja_municipal", "Jubilado Municipal"]])("al jubilado de una municipalidad lo define quién le paga: %s", async (organismo, situacionLaboral) => {
    const { dependencias } = armar([anotar({ organismo }), decir("¿Banco?")]);
    const { pedido: final } = await atenderPedido(pedido({ situacionLaboral: "Jubilado", provincia: "Santa Fe" }), { texto: "me paga la caja" }, dependencias);
    expect(final.datos.situacionLaboral).toBe(situacionLaboral);
  });

  it.each(["caja_municipal", "fuerzas_federales"])("una pensión de %s la ve una persona, sin consultar a Nexo", async (organismo) => {
    const precalificador = new PrecalificadorSimulado();
    const { crm, dependencias } = armar([anotar({ situacionLaboral: "Pensionado", organismo }), decir("Te contacta una persona.")], precalificador);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "soy pensionada, me paga la caja" }, dependencias);
    expect(final.estado).toBe("derivado");
    expect(final.datos.situacionLaboral).toBe("Pensionado");
    expect(precalificador.consultas).toHaveLength(0);
    expect(crm.acciones).toHaveLength(1);
  });

  it("el modelo no puede anotar por su cuenta de qué caja es jubilado", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado Provincial" }), decir("¿Quién te paga?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "soy jubilada" }, dependencias);
    expect(final.datos).toEqual({});
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { error: expect.any(String) } });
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

  it("quien consulta por el crédito que ya tiene pasa a cobros sin precalificar, aunque dé el último dato", async () => {
    const pases: unknown[] = [];
    const precalificar = async () => Promise.reject(new Error("no se consulta"));
    const { dependencias } = armar([anotar({ consultaPorSuCredito: true, banco: "Banco de la Nacion Argentina" }), decir("Te paso con el equipo.")], { precalificar, pasarAPersona: async (...datos) => (pases.push(datos), "persona" as const) });
    const { pedido: final, respuesta } = await atenderPedido(pedido({ situacionLaboral: "Docente" }), { texto: "ustedes me descuentan, pasame el saldo. Nación" }, dependencias);
    expect(pases).toEqual([["c1", { situacionLaboral: "Docente", banco: "Banco de la Nacion Argentina" }, "cobros"]]);
    expect(final.estado).toBe("derivado");
    expect(respuesta).toBe("Te paso con el equipo.");
  });

  it("si confirma lo leído y consulta por su crédito, a cobros van también esos datos; sin confirmar, no", async () => {
    const leido = { datos: { banco: "Banco de la Nacion Argentina" as const }, preguntadoEn: 1, veces: 1 };
    const mensajes = [{ direccion: "entrante" as const, texto: "[Mandó una imagen]", at: new Date(2026, 11, 11) }, { direccion: "saliente" as const, texto: "¿Está bien?", at: new Date(2026, 11, 11) }];
    for (const [confirma, datos] of [[{ confirmaLoLeido: true }, { situacionLaboral: "Docente", banco: "Banco de la Nacion Argentina" }], [{}, { situacionLaboral: "Docente" }]] as const) {
      const pases: unknown[] = [];
      const { dependencias } = armar([anotar({ consultaPorSuCredito: true, ...confirma }), decir("Te paso.")], { precalificar: async () => Promise.reject(new Error("no se consulta")), pasarAPersona: async (...pase) => (pases.push(pase), "persona" as const) });
      await atenderPedido({ ...pedido({ situacionLaboral: "Docente" }), mensajes, leido }, { texto: "sí, pero quiero mi saldo" }, dependencias);
      expect(pases).toEqual([["c1", datos, "cobros"]]);
    }
  });

  it("si mandó un CUIL con un número mal, no le indica otra forma de preguntarlo", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "anses" }), decir("¿Tu CUIL?"), anotar({}), decir("Hay un número equivocado.")]);
    const primero = await atenderPedido(pedido(), { texto: "jubilado de anses" }, dependencias);
    await atenderPedido(primero.pedido, { texto: "20-12345678-9" }, dependencias);
    expect(modelo.peticiones[3]?.mensajes.at(-1)).toMatchObject({ resultado: { pedir: expect.stringContaining("CUIL") } });
    expect(modelo.peticiones[3]?.mensajes.at(-1)).not.toHaveProperty("resultado.otraForma");
  });

  it("si no contestó el dato, le indica al modelo cuántas veces lo pidió y otra forma de preguntarlo", async () => {
    // En el segundo mensaje anota dos veces: cuenta como un solo pedido.
    const { modelo, dependencias } = armar([anotar({}), decir("¿De qué trabajás?"), anotar({}), anotar({}), decir("¿Tenés recibo o trabajás por tu cuenta?"), anotar({}), decir("Cuando puedas, decime.")]);
    const primero = await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    const segundo = await atenderPedido(primero.pedido, { texto: "tengo sí o no" }, dependencias);
    await atenderPedido(segundo.pedido, { texto: "gracias" }, dependencias);
    const resultados = [1, 3, 4, 6].map((i) => modelo.peticiones[i]?.mensajes.at(-1));
    expect(resultados[0]).not.toHaveProperty("resultado.yaSeLoPediste");
    for (const [i, veces] of [[1, 1], [2, 1], [3, 2]] as const) expect(resultados[i]).toMatchObject({ resultado: { yaSeLoPediste: veces, otraForma: expect.stringContaining("por su cuenta") } });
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

  it("con todos los datos se despide sin decir si califica y no escribe más", async () => {
    const { modelo, crm, dependencias } = armar([anotar({})], { precalificar: async () => ({ tipo: "recibida" }) });
    const { pedido: final, respuesta, conversacion } = await atenderPedido(pedido(completo), { texto: CUIL }, dependencias);
    expect(final.estado).toBe("recibido");
    expect(respuesta).toBe("Hola, te escribimos de Red Unisol. Gracias, ya tengo todo. Vamos a revisar tus datos y te respondemos por este chat.");
    expect(conversacion).toBeUndefined();
    expect(crm.acciones).toEqual([]);
    expect((await atenderPedido(final, { texto: "ok" }, dependencias)).respuesta).toBeUndefined();
    expect(modelo.peticiones).toHaveLength(1);
  });

  it("si el chat ya siguió por otro lado, no escribe", async () => {
    const { crm, dependencias } = armar([anotar({})], { precalificar: async () => ({ tipo: "ajeno" }) });
    expect((await atenderPedido(pedido(), { texto: "hola" }, dependencias)).respuesta).toBeUndefined();
    expect(crm.acciones).toEqual([]);
  });

  it("el pase lo hace Nexo, con los datos juntados; si falla, el CRM", async () => {
    const pases: unknown[] = [];
    const precalificar = async () => ({ tipo: "faltan" as const, campos: ["provincia"] as ["provincia"] });
    const conNexo = armar([anotar({ situacionLaboral: "Docente" }), derivar, decir("Te paso.")], { precalificar, pasarAPersona: async (...datos) => (pases.push(datos), "persona" as const) });
    await atenderPedido(pedido(), { texto: "docente, pero quiero mi estado de cuenta" }, conNexo.dependencias);
    expect(pases).toEqual([["c1", { situacionLaboral: "Docente" }, "otra_consulta"]]);
    expect(conNexo.crm.acciones).toEqual([]);

    const caido = armar([anotar({}), derivar, decir("Te paso.")], { precalificar, pasarAPersona: async () => Promise.reject(new Error("caído")) });
    await atenderPedido(pedido(), { texto: "quiero mi estado de cuenta" }, caido.dependencias);
    expect(caido.crm.acciones).toHaveLength(1);
  });

  it("si al pasarlo Nexo ya sabe que no califica, no le promete que lo contacta una persona", async () => {
    const precalificar = async () => ({ tipo: "faltan" as const, campos: ["cuil"] as ["cuil"] });
    const { crm, dependencias } = armar([anotar({ situacionLaboral: "Monotributista" }), derivar, decir("Te contacta una persona.")], { precalificar, pasarAPersona: async () => "nexo" });
    const resultado = await atenderPedido(pedido(), { texto: "no tengo el cuil" }, dependencias);
    expect(resultado.pedido.estado).toBe("recibido");
    expect(resultado.respuesta).toContain("te respondemos por este chat");
    expect(resultado.respuesta).not.toContain("persona");
    expect(crm.acciones).toEqual([]);
  });

  it("a quien cobra por la Caja de Córdoba no le pregunta la provincia", async () => {
    const { modelo, dependencias } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "caja_cordoba" }), decir("¿Tu CUIL?")]);
    const { pedido: final } = await atenderPedido(pedido(), { texto: "jubilado, cobro por la caja de cordoba" }, dependencias);
    expect(final.datos).toMatchObject({ situacionLaboral: "Jubilado Provincial", provincia: "Cordoba" });
    expect(resultadoDeLaHerramienta(modelo)).toMatchObject({ resultado: { pedir: expect.stringContaining("CUIL") } });
  });

  it("si dijo otra provincia, la Caja de Córdoba no la pisa", async () => {
    const { dependencias } = armar([anotar({ organismo: "caja_cordoba" }), decir("¿Banco?")]);
    const { pedido: final } = await atenderPedido(pedido({ situacionLaboral: "Pensionado", provincia: "Santa Fe" }), { texto: "la caja de cordoba" }, dependencias);
    expect(final.datos.provincia).toBe("Santa Fe");
  });

  it("si no tiene un dato, el cierre no lo redacta el modelo y no suena a rechazo", async () => {
    const pasa: EleccionDelModelo = { tipo: "llamadas", llamadas: [{ id: "2", nombre: "pasar_a_persona", argumentos: { motivo: "sin ingresos", causa: "no_puede_dar_un_dato" } }] };
    const { modelo, dependencias } = armar([anotar({}), pasa, decir("No podemos seguir con la solicitud.")]);
    const resultado = await atenderPedido(pedido(), { texto: "no cobro nada" }, dependencias);
    expect(resultado.pedido.estado).toBe("derivado");
    expect(resultado.respuesta).toBe("Hola, te escribimos de Red Unisol. Gracias por contarme. Una persona del equipo de Red Unisol va a revisar tu consulta y te escribe por este chat.");
    expect(modelo.peticiones).toHaveLength(2);
  });

  it("si no tiene recibo y Nexo lo rechaza, se despide sin adelantar el resultado", async () => {
    const pasa: EleccionDelModelo = { tipo: "llamadas", llamadas: [{ id: "2", nombre: "pasar_a_persona", argumentos: { motivo: "cobra en negro", causa: "sin_recibo" } }] };
    const { dependencias } = armar([anotar({}), pasa]);
    const pases: unknown[] = [];
    const precalificador = Object.assign(new PrecalificadorSimulado(), { pasarAPersona: async (_id: string, _datos: unknown, causa: string) => (pases.push(causa), "nexo" as const) });
    const resultado = await atenderPedido(pedido(), { texto: "trabajo en negro" }, { ...dependencias, precalificador });
    expect(pases).toEqual(["sin_recibo"]);
    expect(resultado.pedido.estado).toBe("recibido");
    expect(resultado.respuesta).toBe("Hola, te escribimos de Red Unisol. Gracias. Vamos a revisar tu consulta y te respondemos por este chat.");
  });

  const pasar = (causa: string, id = "2"): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id, nombre: "pasar_a_persona", argumentos: { motivo: "prueba", causa } }] });
  const conNexo = (respuesta: "nexo" | "persona") => {
    const pases: string[] = [];
    return { pases, precalificador: Object.assign(new PrecalificadorSimulado(), { pasarAPersona: async (_id: string, _datos: unknown, causa: string) => (pases.push(causa), respuesta) }) };
  };

  it.each(["Jubilado Nacional", "Docente", "Pensionado"] as const)("a quien ya dijo que es %s no se lo rechaza por no tener recibo: lo ve una persona", async (situacionLaboral) => {
    for (const causa of ["sin_recibo", "solo_asignaciones"]) {
      const { pases, precalificador } = conNexo("persona");
      const { dependencias } = armar([anotar({}), pasar(causa)], precalificador);
      const { pedido: final } = await atenderPedido(pedido({ situacionLaboral }), { texto: "no tengo recibo" }, dependencias);
      expect(pases).toEqual(["no_puede_dar_un_dato"]);
      expect(final.estado).toBe("derivado");
    }
  });

  it("al que sólo cobra asignaciones lo sigue Nexo; cobros y beneficios van a su equipo", async () => {
    for (const [causa, responde, estado] of [["solo_asignaciones", "nexo", "recibido"], ["cobros", "persona", "derivado"], ["beneficios", "persona", "derivado"]] as const) {
      const { pases, precalificador } = conNexo(responde);
      const { dependencias } = armar([anotar({}), pasar(causa), decir("Ya le paso tu consulta al equipo.")], precalificador);
      expect((await atenderPedido(pedido(), { texto: "hola" }, dependencias)).pedido.estado).toBe(estado);
      expect(pases).toEqual([causa]);
    }
  });

  it("dos pases en la misma respuesta cuentan una sola vez", async () => {
    const { pases, precalificador } = conNexo("nexo");
    const doble: EleccionDelModelo = { tipo: "llamadas", llamadas: ["2", "3"].map((id) => ({ id, nombre: "pasar_a_persona", argumentos: { motivo: "prueba", causa: "sin_recibo" } })) };
    const { dependencias } = armar([anotar({}), doble], precalificador);
    expect((await atenderPedido(pedido(), { texto: "en negro" }, dependencias)).pedido.estado).toBe("recibido");
    expect(pases).toHaveLength(1);
  });

  it("no muestra las marcas internas", async () => {
    const { dependencias } = armar([anotar({}), decir("Acá aparece como [CUIL recibido]. ¿Me lo pasás de nuevo?")]);
    expect((await atenderPedido(pedido(), { texto: "25111222" }, dependencias)).respuesta).toBe("¿Me lo pasás de nuevo?");
  });

  it("no puede usar las herramientas del recibo", async () => {
    const { crm, dependencias } = armar([{ tipo: "llamadas", llamadas: [{ id: "1", nombre: "revisar_recibo", argumentos: {} }] }, decir("¿En qué trabajás?")]);
    await atenderPedido(pedido(), { texto: "hola" }, dependencias);
    expect(crm.acciones).toEqual([]);
  });
});
