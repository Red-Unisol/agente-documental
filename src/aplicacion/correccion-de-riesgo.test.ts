import { afterEach, describe, expect, it, vi } from "vitest";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria } from "../adaptadores/memoria/repositorios.js";
import { BotDeBitrix } from "../adaptadores/bitrix/bot.js";
import { type Conversacion, nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import { usoVacio } from "../dominio/costos/uso.js";
import { celularValido } from "../dominio/solicitud/correccion.js";
import type { LecturaDeDocumento } from "../dominio/tipos.js";
import type { EleccionDelModelo } from "../puertos/modelo-conversacional.js";
import type { CorreccionDeSolicitud, EstadoDeSolicitud, ResultadoDeCorreccion, ResultadoDeDesestimar } from "../puertos/solicitudes.js";
import { atenderMensaje } from "./atender-mensaje.js";
import { configuracionInicial } from "./configuracion-inicial.js";
import type { Dependencias } from "./dependencias.js";

const TARDE = new Date("2026-10-28T18:00:00Z"); // 15:00 en Argentina
const hace = (horas: number) => new Date(TARDE.getTime() - horas * 3_600_000);
const AGENTE = 127363;
const CBU = "2850590940090418135201";
const ficha = { negociacionId: "903", nombre: "Mariana Prueba", dni: "12345678", provincia: "Catamarca", convenio: "EMPLEADOS_PUBLICOS_CATAMARCA", sectorDeclarado: "publico" as const, empleadorDeclarado: "Ministerio de Educación de Catamarca" };
const recibo = (mes = 9): LecturaDeDocumento => ({ legible: true, otrosDocumentos: [], liquidaciones: [{ empleador: "Ministerio de Educación de Catamarca", cuil: "27-12345678-0", dni: undefined, periodo: { anio: 2026, mes }, provincia: "Catamarca", sector: "publico", conHaberes: true, bruto: 900_000 }] });
const papel: LecturaDeDocumento = { legible: true, otrosDocumentos: ["otro"], liquidaciones: [] };

const clasifica = (pedidos: string[], resoluble = true, mes: string | null = null): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "c", nombre: "clasificar_devolucion", argumentos: { resoluble, pedidos, mes } }] });
const usa = (nombre: string, argumentos: unknown = {}): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "h", nombre, argumentos }] });
const dice: EleccionDelModelo = { tipo: "texto", texto: "Listo." };
const devuelta = (cambios: Partial<NonNullable<EstadoDeSolicitud["revision"]>> = {}): EstadoDeSolicitud => ({ estado: "Revisar", revision: { id: "r1", comentario: "Interno: adjuntar recibo", desde: "RevisionRiesgo", vez: 1, ...cambios } });

async function armar({ modelo = [] as EleccionDelModelo[], lecturas = [] as LecturaDeDocumento[], estado = devuelta() as EstadoDeSolicitud | undefined, escribioHace = 1, responsable = AGENTE, conversacion = {} as Partial<Conversacion>, corregir = ["reenviada"] as (ResultadoDeCorreccion["resultado"] | Error)[], desestimar = { resultado: "desestimada" } as ResultadoDeDesestimar } = {}) {
  const conversaciones = new ConversacionesEnMemoria();
  await conversaciones.guardar({ ...nuevaConversacion("7", "7", ficha), estado: "documentacion_cargada", solicitud: { reciboArchivoId: "a0", recibo: {}, desde: hace(3).toISOString() }, archivos: [{ id: "a0", nombre: "viejo.png", tipoMime: "image/png", bytes: new Uint8Array() }], mensajes: [{ direccion: "entrante", texto: "listo", at: hace(escribioHace) }], ...conversacion });
  const mundo = { ahora: TARDE, estado, enviados: [] as string[], correcciones: [] as CorreccionDeSolicitud[], transferidos: 0, desestimadas: 0, peticiones: 0, fallaElEnvio: false };
  const crm = new CrmSimulado({ hayQuePedirElRecibo: false, datos: [] });
  const dependencias: Dependencias = {
    modelo: { completar: async () => { mundo.peticiones++; const r = modelo.shift(); if (!r) throw new Error("sin guion"); return { ...r, uso: usoVacio("guionado") }; } },
    lector: { leer: async () => ({ lectura: lecturas.shift()!, uso: usoVacio("guionado") }) },
    crm, conversaciones, configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: { ahora: () => mundo.ahora },
    solicitudes: {
      estado: async () => mundo.estado,
      corregir: async (_id, c) => { mundo.correcciones.push(c); const r = corregir.shift()!; if (r instanceof Error) throw r; return r === "no_se_pudo" ? { resultado: r, motivo: "X" } : { resultado: r }; },
      desestimar: async () => { mundo.desestimadas++; return desestimar; },
      buscarLocalidad: async (texto) => (texto === "Andagala" ? { resultado: "parecidas", opciones: ["ANDALGALA"] } : texto === "Andalgalá" ? { resultado: "encontrada", localidad: { id: "77", nombre: "ANDALGALA" } } : { resultado: "ninguna" }),
    },
  };
  const bitrix = Object.assign(crm, { asignacion: async () => ({ responsableId: responsable, esDelEmbudo: true }), vincularChat: () => undefined, completarTransferencia: async () => { mundo.transferidos++; } });
  const cliente = { llamar: async (_m: string, p: { MESSAGE: string }) => { if (mundo.fallaElEnvio) throw new Error("Bitrix 503"); mundo.enviados.push(p.MESSAGE); } };
  const bot = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: AGENTE }, { cliente, crm: bitrix, dependencias } as never);
  const actual = async () => (await conversaciones.obtener("7"))!;
  const escribe = (texto: string, archivoId?: string) => atenderMensaje({ conversacionId: "7", texto, ...(archivoId && { archivos: [{ id: archivoId, nombre: `${archivoId}.png`, tipoMime: "image/png", bytes: new Uint8Array([1]) }] }) }, dependencias);
  const motivo = () => crm.acciones.find((a) => a.tipo === "transferencia")?.motivo;
  return { bot, mundo, actual, escribe, motivo, crm };
}
const NADA = { pedidas: [], rechazadas: [], aVendedor: [], recordadas: [] };

afterEach(() => vi.restoreAllMocks());

describe("Riesgo pide el domicilio", () => {
  it("con una localidad que no figura, pregunta por la parecida y manda la confirmada con su ID", async () => {
    const domicilio = (localidad: string) => usa("anotar_domicilio", { calle: "Mitre", numero: "1", localidad });
    const t = await armar({ modelo: [clasifica(["domicilio"]), domicilio("Andagala"), dice, domicilio("Andalgalá"), dice] });
    await t.bot.seguirDevoluciones();
    await t.escribe("Mitre 1, Andagala");
    expect(t.mundo.correcciones).toEqual([]);
    expect((await t.actual()).correccion?.domicilioAConfirmar?.localidad).toBe("Andagala");
    await t.escribe("sí");
    expect(t.mundo.correcciones[0]?.domicilio).toEqual({ calle: "Mitre", numero: "1", localidad: "ANDALGALA", localidadId: "77", provincia: "Catamarca" });
  });
});

describe("aviso de Solicitudes Web", () => {
  it("sigue en el momento sólo la negociación avisada", async () => {
    const t = await armar({ modelo: [clasifica(["cbu"])] });
    expect(await t.bot.atenderDecision("otra")).toBe("nada para mandar ahora");
    expect(t.mundo.enviados).toEqual([]);
    expect(await t.bot.atenderDecision(ficha.negociacionId)).toBe("pedido de Riesgo enviado al socio");
    expect(await t.bot.atenderDecision(ficha.negociacionId)).toBe("nada para mandar ahora");
    expect(t.mundo.enviados).toHaveLength(1);
  });
});

describe("Riesgo devuelve la solicitud", () => {
  it("después de corregir el CBU, el que vale es el nuevo", async () => {
    const t = await armar({ modelo: [clasifica(["cbu"]), dice, dice] });
    await t.bot.seguirDevoluciones();
    await t.escribe(`es ${CBU}`);
    expect((await t.actual()).solicitud?.cbu).toBe(CBU);
    await t.escribe("al final no, dejá el 0110599520000001235579");
    expect(JSON.stringify((await t.actual()).mensajes)).toContain("0110599520000001235579 [CBU sin guardar]");
  });

  it("le pide a la persona lo que falta, sin copiar el comentario, y con todo la devuelve a Riesgo", async () => {
    const t = await armar({ modelo: [clasifica(["recibo", "cbu"], true, "septiembre"), usa("revisar_recibo"), dice, dice], lecturas: [recibo()] });
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, pedidas: ["7"] });
    expect(t.mundo.enviados[0]).toContain("recibo de haberes de septiembre");
    expect(t.mundo.enviados[0]).not.toContain("Interno");
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    await t.escribe("va", "a1");
    expect(t.mundo.correcciones).toEqual([]);
    await t.escribe(`mi cbu ${CBU}`);
    expect(t.mundo.correcciones).toEqual([{ revisionId: "r1", documentos: [{ tipo: "recibo", archivo: expect.objectContaining({ id: "a1" }) }], montoRecibo: 900_000, cbu: CBU }]);
    expect(await t.actual()).toMatchObject({ estado: "documentacion_cargada" });
    expect((await t.actual()).correccion).toBeUndefined();
    expect(JSON.stringify((await t.actual()).mensajes)).toContain(CBU);
  });

  it.each([
    ["la segunda vez", devuelta({ vez: 2 }), 1, []],
    ["desde Confirmada", devuelta({ desde: "Confirmada" }), 1, []],
    ["fuera de las 24 horas de WhatsApp", devuelta(), 25, []],
    ["algo que la persona no puede resolver", devuelta(), 1, [clasifica([], false)]],
    ["una clasificación que no se entiende", devuelta(), 1, [usa("clasificar_devolucion", { pedidos: ["plata"] })]],
    ["sin comentario", devuelta({ comentario: " " }), 1, []],
  ])("pasa a un vendedor con el comentario: %s", async (_caso, estado, escribioHace, modelo) => {
    const t = await armar({ estado, escribioHace, modelo });
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, aVendedor: ["7"] });
    expect(t.motivo()).toContain(estado.revision!.comentario);
    expect(t.mundo).toMatchObject({ enviados: [], transferidos: 1 });
    expect((await t.actual()).estado).toBe("derivada");
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
  });

  it("no toca la que tiene un vendedor, y de noche espera", async () => {
    const ajena = await armar({ responsable: 5 });
    expect(await ajena.bot.seguirDevoluciones()).toEqual(NADA);
    const noche = await armar({ escribioHace: 0 });
    noche.mundo.ahora = new Date("2026-10-29T02:00:00Z");
    expect(await noche.bot.seguirDevoluciones()).toEqual(NADA);
    expect(noche.mundo.peticiones).toBe(0);
  });

  it("si falla el envío, lo repite en la revisión siguiente", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = await armar({ modelo: [clasifica(["dni"]), clasifica(["dni"])] });
    t.mundo.fallaElEnvio = true;
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    t.mundo.fallaElEnvio = false;
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, pedidas: ["7"] });
  });

  it("recuerda una vez a las 4 horas y a las 24 pasa a un vendedor", async () => {
    const t = await armar({ modelo: [clasifica(["domicilio"])] });
    await t.bot.seguirDevoluciones();
    t.mundo.ahora = new Date(TARDE.getTime() + 4 * 3_600_000);
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, recordadas: ["7"] });
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    t.mundo.ahora = new Date(TARDE.getTime() + 24 * 3_600_000);
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, aVendedor: ["7"] });
  });

  it("si una persona la movió en Solicitudes Web, deja de pedir", async () => {
    const t = await armar({ modelo: [clasifica(["dni"])] });
    await t.bot.seguirDevoluciones();
    t.mundo.estado = { estado: "RevisionRiesgo" };
    t.mundo.ahora = new Date(TARDE.getTime() + 5 * 3_600_000);
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    expect((await t.actual()).estado).toBe("documentacion_cargada");
  });

  it("un archivo que no es, o un recibo de otro mes, se pide de nuevo", async () => {
    const t = await armar({ modelo: [clasifica(["recibo"], true, "septiembre"), usa("revisar_recibo"), dice, usa("revisar_recibo"), dice], lecturas: [papel, recibo(10)] });
    await t.bot.seguirDevoluciones();
    await t.escribe("va", "a1");
    await t.escribe("va", "a2");
    expect(t.mundo.correcciones).toEqual([]);
    expect((await t.actual()).estado).toBe("corrigiendo");
  });

  it("si Solicitudes Web falla, lo guarda y lo reintenta solo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = await armar({ modelo: [clasifica(["movimientos"]), usa("revisar_recibo"), dice], lecturas: [papel], corregir: [new Error("503"), "reenviada"] });
    await t.bot.seguirDevoluciones();
    await t.escribe("va", "a1");
    expect((await t.actual()).estado).toBe("corrigiendo");
    await t.bot.seguirDevoluciones();
    expect(t.mundo.correcciones).toHaveLength(2);
    expect((await t.actual()).estado).toBe("documentacion_cargada");
  });

  it("si no encuentra la localidad, la vuelve a pedir; si no se puede cargar, pasa a un vendedor", async () => {
    const domicilio = usa("anotar_domicilio", { calle: "Mitre", numero: "1", localidad: "Valle" });
    const t = await armar({ modelo: [clasifica(["domicilio"]), domicilio, dice, domicilio, dice], corregir: ["localidad_no_encontrada", "no_se_pudo"] });
    await t.bot.seguirDevoluciones();
    await t.escribe("Mitre 1, Valle");
    expect(await t.actual()).toMatchObject({ estado: "corrigiendo" });
    expect((await t.actual()).correccion?.domicilio).toBeUndefined();
    await t.escribe("Mitre 1, Valle Viejo");
    expect((await t.actual()).estado).toBe("derivada");
    expect(t.motivo()).toContain("cargalo a mano");
  });
});

describe("Riesgo rechaza la solicitud", () => {
  it("le avisa una vez, sin motivo", async () => {
    const t = await armar({ estado: { estado: "Rechazada" } });
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, rechazadas: ["7"] });
    expect(t.mundo.enviados[0]).toContain("no la pudimos aprobar");
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    expect(t.mundo.enviados).toHaveLength(1);
  });

  it("pasadas las 24 horas deja una nota, una vez, y le avisa si vuelve a escribir", async () => {
    const t = await armar({ estado: { estado: "Rechazada" }, escribioHace: 30 });
    const anotar = vi.spyOn(t.crm, "anotar");
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
    expect(anotar).toHaveBeenCalledTimes(1);
    expect(anotar.mock.calls[0]![1]).toContain("no se le avisó");
    expect([t.mundo.enviados.length, t.mundo.transferidos]).toEqual([0, 0]);
    const actual = await t.actual();
    await t.bot["colaboradores"].dependencias.conversaciones.guardar({ ...actual, mensajes: [...actual.mensajes, { direccion: "entrante", texto: "¿novedades?", at: TARDE }] });
    expect(await t.bot.seguirDevoluciones()).toEqual({ ...NADA, rechazadas: ["7"] });
  });
});

describe("la persona no quiere seguir", () => {
  const noQuiere = usa("desestimar_solicitud", { motivo: "ya lo resolvió" });
  it("la desestima", async () => {
    const t = await armar({ modelo: [noQuiere, dice] });
    await t.escribe("ya no lo quiero");
    expect(await t.actual()).toMatchObject({ estado: "documentacion_cargada", cierre: { motivo: "no_quiere_seguir" } });
    expect(await t.bot.seguirDevoluciones()).toEqual(NADA);
  });

  it("si Solicitudes Web no la deja, la cierra un vendedor", async () => {
    const t = await armar({ modelo: [noQuiere, dice], desestimar: { resultado: "no_se_pudo", motivo: "está en RevisionRiesgo" } });
    await t.escribe("ya no lo quiero");
    expect((await t.actual()).estado).toBe("derivada");
    expect(t.motivo()).toContain("RevisionRiesgo");
  });

  it("sin solicitud creada, no la desestima", async () => {
    const t = await armar({ modelo: [noQuiere, dice], conversacion: { estado: "juntando_datos" } });
    await t.escribe("ya no lo quiero");
    expect(t.mundo.desestimadas).toBe(0);
    expect((await t.actual()).cierre).toBeUndefined();
  });
});

it.each([["383 412-3456", "+543834123456"], ["0383 15 4123456", "+543834123456"], ["+54 9 11 2345 6789", "+541123456789"], ["011 15-2345-6789", "+541123456789"], ["4123456", undefined]])("celular %s", (texto, esperado) => {
  expect(celularValido(texto)).toBe(esperado);
});
