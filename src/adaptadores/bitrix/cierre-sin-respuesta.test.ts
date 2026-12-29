import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configuracionInicial } from "../../aplicacion/configuracion-inicial.js";
import { type Conversacion, conEvento, conMensaje, nuevaConversacion } from "../../dominio/conversacion/conversacion.js";
import { ChatsTomadosEnMemoria } from "../archivos/chats-tomados.js";
import { BotDeBitrix } from "./bot.js";
import { SesionesDeBitrix } from "./sesiones-bitrix.js";

const BOT = 1, AGENTE = 9, DIA = 24 * 3_600_000;
const inicio = Date.parse("2026-12-10T13:00:00Z");
const dia = (n: number) => new Date(inicio + n * DIA);
const ficha = (negociacionId: string) => ({ negociacionId, nombre: "Ana Paz", dni: "12345678", provincia: "Catamarca", convenio: "x", sectorDeclarado: "publico" as const, empleadorDeclarado: "Ministerio" });

// Un portal con un chat (el 1), la negociación 100 a nombre del agente y la persona callada desde el día 0.
function armar() {
  const s = {
    ahora: dia(8), miembros: [BOT, AGENTE], etapa: "DOCUMENTACION", ultimoDeLaPersona: false, atada: "Y|CONTACT|5|N|N|1", pase: false, notas: [] as string[],
    falla: new Set<string>(), hechos: [] as string[], responsables: { "100": AGENTE } as Record<string, number>, alCerrar: () => {},
  };
  const fallar = (que: string) => { if (s.falla.has(que)) throw new Error(`${que} 500`); };
  const cliente = { llamar: async (metodo: string) => {
    fallar(metodo);
    switch (metodo) {
      case "im.chat.user.list": return s.miembros;
      case "imopenlines.bot.session.finish": s.miembros = [AGENTE]; s.hechos.push("termina la sesión"); return true;
      case "imopenlines.bot.session.operator": s.miembros = [AGENTE]; s.hechos.push("a la cola"); return true;
      case "imopenlines.session.history.get": return { message: { a: { id: 5, senderid: 50, date: dia(6).toISOString(), text: "hola" }, ...(!s.ultimoDeLaPersona && { b: { id: 6, senderid: BOT, date: dia(6).toISOString(), text: "Mandame el recibo" } }) }, users: { "50": { connector: true } } };
      case "imbot.message.add": s.hechos.push("le escribe"); return 1;
      default: return {};
    }
  } };
  const sesiones = new SesionesDeBitrix(cliente as never, BOT);
  sesiones.chatsDeNegociacion = async () => (s.miembros.includes(BOT) ? ["1"] : []);
  const guardadas = new Map<string, Conversacion>();
  const tomados = new ChatsTomadosEnMemoria();
  const bot = new BotDeBitrix({ botId: BOT, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: AGENTE }, {
    cliente, sesiones, chatsTomados: tomados, fichas: { deNegociacion: async (n: string) => ficha(n) },
    crm: {
      asignacion: async (n: string) => ({ responsableId: s.responsables[n] ?? 0, esDelEmbudo: true }), vincularChat: () => {}, copiarConversacion: async () => {},
      estaCerradaSinAvanzar: async (n: string) => n === "100" && s.etapa === "PERDIDA",
      cerrarSinRespuesta: async (n: string) => { fallar("cerrar"); s.etapa = "PERDIDA"; s.hechos.push(`cierra ${n}`); s.alCerrar(); },
      retomarTransferencia: () => { s.pase = true; }, descartarTransferencia: () => { s.pase = false; },
      devolverSoloANexo: async () => { fallar("Nexo"); s.hechos.push("devuelve a Nexo"); },
      completarTransferencia: async () => { if (!s.pase) return; s.pase = false; fallar("pasar el chat"); s.miembros = [AGENTE]; s.hechos.push("pasa el chat"); },
    },
    dependencias: {
      reloj: { ahora: () => s.ahora }, configuracion: { obtener: async () => configuracionInicial },
      crm: {
        estadoDeNegociacion: async () => ({ hayQuePedirElRecibo: s.etapa === "DOCUMENTACION", datos: [] }), anotar: async (_n: string, nota: string) => { s.notas.push(nota); },
        moverEtapa: async () => { s.etapa = "REVISION"; return true; }, transferirConversacion: async () => { fallar("comentar"); s.notas.push("derivado"); s.pase = true; },
      },
      conversaciones: { obtener: async (id: string) => guardadas.get(id), listar: async () => [...guardadas.values()], guardar: async (c: Conversacion) => { fallar(`guardar ${c.estado}`); guardadas.set(c.id, c); } },
      modelo: { completar: async () => ({ tipo: "texto", texto: "Mandame tu recibo", uso: {} }) },
    },
  } as never);
  const callada = conMensaje(conMensaje(nuevaConversacion("1", "1", ficha("100")), { direccion: "entrante", texto: "hola", at: dia(0) }), { direccion: "saliente", texto: "Mandame el recibo", at: dia(0) });
  guardadas.set("1", callada);
  const escribe = (texto: string) => bot.atenderEvento({ event: "ONIMBOTMESSAGEADD", data: { PARAMS: { CHAT_ID: "1", DIALOG_ID: "chat1", CHAT_ENTITY_DATA_1: s.atada, CHAT_ENTITY_ID: "", MESSAGE: texto, MESSAGE_ID: "50" }, USER: { IS_CONNECTOR: "Y" } } } as never);
  return { s, bot, escribe, tomados, callada, guardadas, estado: () => guardadas.get("1") };
}

let error: { mockRestore: () => void };
beforeEach(() => { error = vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => error.mockRestore());

describe("8 días sin mandar el recibo ni contestar", () => {
  it("cierra la negociación y termina la atención, una vez y sin escribirle", async () => {
    const t = armar();
    expect(await t.bot.cerrarSinRespuesta()).toEqual(["1"]);
    expect(t.s.hechos).toEqual(["cierra 100", "termina la sesión"]);
    expect(t.estado()).toMatchObject({ estado: "derivada" });
    expect(t.estado()?.cierreEnCurso).toBeUndefined();
    expect(await t.bot.cerrarSinRespuesta()).toEqual([]);
  });

  it("no la toca antes de los 8 días, si ya mandó el recibo, si es de prueba, si es muy vieja, si la tiene otro o si alguien la movió", async () => {
    const casos: ((t: ReturnType<typeof armar>) => void)[] = [
      (t) => { t.s.ahora = new Date(dia(8).getTime() - 60_000); },
      (t) => { t.guardadas.set("1", { ...t.callada, estado: "juntando_datos" }); },
      (t) => { t.guardadas.set("1", conEvento(t.callada, { at: dia(0), tipo: "modo_de_prueba", detalle: {} })); },
      (t) => { t.s.ahora = dia(14); },
      (t) => { t.s.responsables["100"] = 5; },
      (t) => { t.s.etapa = "OFERTA"; },
    ];
    for (const preparar of casos) {
      const t = armar();
      preparar(t);
      expect(await t.bot.cerrarSinRespuesta()).toEqual([]);
      expect(t.s.hechos).toEqual([]);
    }
  });

  it.each([
    ["Bitrix no la deja cerrar", ["cerrar"], ["cierra 100", "termina la sesión"]],
    ["no se pudo sacar al bot del chat", ["imopenlines.bot.session.finish", "imopenlines.bot.session.operator"], ["cierra 100", "termina la sesión"]],
    ["no se pudo guardar al final", ["guardar derivada"], ["cierra 100", "termina la sesión"]],
  ])("si falla en el medio (%s), la revisión siguiente termina lo que faltó", async (_caso, fallas, hechos) => {
    const t = armar();
    t.s.falla = new Set(fallas);
    expect(await t.bot.cerrarSinRespuesta()).toEqual([]);
    t.s.falla.clear();
    t.s.ahora = t.s.etapa === "PERDIDA" ? dia(20) : dia(9);
    expect(await t.bot.cerrarSinRespuesta()).toEqual(["1"]);
    expect(t.s.hechos).toEqual(hechos);
    expect(t.s.miembros).not.toContain(BOT);
  });

  it("si no se puede terminar la sesión, el chat va a la cola", async () => {
    const t = armar();
    t.s.falla.add("imopenlines.bot.session.finish");
    expect(await t.bot.cerrarSinRespuesta()).toEqual(["1"]);
    expect(t.s.hechos).toEqual(["cierra 100", "a la cola"]);
  });

  it("si lo último del chat es de la persona, no la cierra: pasa a un vendedor", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    expect(await t.bot.cerrarSinRespuesta()).toEqual([]);
    expect(t.s.hechos).toEqual(["pasa el chat"]);
    expect(t.estado()?.estado).toBe("derivada");
    expect(t.estado()?.paseEnCurso).toBeUndefined();
  });

  it.each(["comentar", "pasar el chat"])("si el pase a un vendedor falla al %s, la revisión siguiente lo completa", async (falla) => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add(falla);
    await t.bot.cerrarSinRespuesta();
    expect(t.s.etapa).toBe("REVISION");
    expect(t.s.hechos).toEqual([]);
    await t.bot.cerrarSinRespuesta();
    t.s.falla.clear();
    await t.bot.cerrarSinRespuesta();
    expect(t.s.hechos).toEqual(["pasa el chat"]);
    expect(t.s.notas).toEqual(["derivado"]);
    expect(t.estado()?.estado).toBe("derivada");
    expect(t.estado()?.paseEnCurso).toBeUndefined();
  });

  it("si el pase se hizo y falló guardarlo, no le vuelve a sacar el chat a quien lo tenga", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add("guardar derivada");
    await t.bot.cerrarSinRespuesta();
    t.s.falla.clear();
    await t.bot.cerrarSinRespuesta();
    expect(t.s.hechos).toEqual(["pasa el chat", "devuelve a Nexo"]);
    expect(t.estado()?.estado).toBe("derivada");
  });

  it("si el bot ya no estaba en el chat y el pase falló, insiste con Nexo hasta que conteste", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.miembros = [AGENTE];
    t.s.falla = new Set(["pasar el chat", "Nexo"]);
    await t.bot.cerrarSinRespuesta();
    await t.bot.cerrarSinRespuesta();
    expect(t.estado()?.paseEnCurso).toBeDefined();
    t.s.falla.clear();
    await t.bot.cerrarSinRespuesta();
    expect(t.s.hechos).toEqual(["devuelve a Nexo"]);
    expect(t.estado()?.estado).toBe("derivada");
  });

  it("si escribe con el pase ya vencido, el chat va a la cola en ese momento", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add("pasar el chat");
    await t.bot.cerrarSinRespuesta();
    t.s.ahora = dia(9);
    await t.escribe("hola?");
    expect(t.s.hechos).toEqual(["a la cola"]);
    expect(t.s.pase).toBe(false);
  });

  it("si en un día no se pudo pasar, abandona con una nota; si la persona vuelve a escribir, va a la cola", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add("pasar el chat");
    await t.bot.cerrarSinRespuesta();
    t.s.ahora = dia(9);
    await t.bot.cerrarSinRespuesta();
    await t.bot.cerrarSinRespuesta();
    expect(t.s.notas).toEqual(["derivado", expect.stringContaining("Hay que pasarlo a mano")]);
    await t.escribe("hola?");
    expect(t.s.hechos).toEqual(["a la cola"]);
  });

  it("si con el pase pendiente el agente toma el chat por otra negociación, no lo pasa", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add("pasar el chat");
    await t.bot.cerrarSinRespuesta();
    t.s.falla.clear();
    t.s.responsables["200"] = AGENTE;
    await t.tomados.guardar("1", "200");
    await t.bot.cerrarSinRespuesta();
    expect(t.s.hechos).toEqual([]);
    expect(t.s.miembros).toContain(BOT);
    expect(t.s.pase).toBe(false);
    expect(t.estado()?.estado).toBe("derivada");
    // Si Bitrix mantiene el chat atado a la vieja, no queda callado.
    t.s.atada = "Y|DEAL|100|N|N|1";
    await t.escribe("hola?");
    expect(t.s.hechos).toEqual(["a la cola"]);
  });

  it("si vuelve a escribir con el pase pendiente, se completa en ese momento", async () => {
    const t = armar();
    t.s.ultimoDeLaPersona = true;
    t.s.falla.add("comentar");
    await t.bot.cerrarSinRespuesta();
    t.s.falla.clear();
    await t.escribe("hola?");
    expect(t.s.hechos).toEqual(["pasa el chat"]);
  });

  it("si Bitrix nunca la deja cerrar, a los 14 días abandona y deja una nota", async () => {
    const t = armar();
    t.s.falla.add("cerrar");
    await t.bot.cerrarSinRespuesta();
    t.s.ahora = dia(14);
    await t.bot.cerrarSinRespuesta();
    await t.bot.cerrarSinRespuesta();
    expect(t.s.notas).toEqual([expect.stringContaining("Hay que cerrarla a mano")]);
    expect(t.estado()).toEqual(t.callada);
  });

  it("si escribe mientras se cierra, el chat va a la cola", async () => {
    const t = armar();
    t.s.alCerrar = () => { t.s.ultimoDeLaPersona = true; };
    await t.bot.cerrarSinRespuesta();
    expect(t.s.hechos).toEqual(["cierra 100", "a la cola"]);
  });

  it("si escribe con el cierre a medias, el chat va a la cola; si todavía no se había cerrado, le contesta", async () => {
    const cerrada = armar();
    cerrada.s.falla = new Set(["imopenlines.bot.session.finish", "imopenlines.bot.session.operator"]);
    await cerrada.bot.cerrarSinRespuesta();
    cerrada.s.falla.clear();
    await cerrada.escribe("acá va mi recibo");
    expect(cerrada.s.hechos).toEqual(["cierra 100", "a la cola"]);
    expect(cerrada.estado()?.estado).toBe("derivada");

    const abierta = armar();
    abierta.s.falla.add("cerrar");
    await abierta.bot.cerrarSinRespuesta();
    await abierta.escribe("acá estoy");
    expect(abierta.s.hechos).toEqual(["le escribe"]);
    expect(abierta.estado()?.cierreEnCurso).toBeUndefined();
    expect(await abierta.bot.cerrarSinRespuesta()).toEqual([]);
  });

  it("si el bot sigue en el chat después del cierre y la persona escribe, va a la cola", async () => {
    const t = armar();
    await t.bot.cerrarSinRespuesta();
    t.s.miembros = [BOT, AGENTE];
    await t.escribe("volví");
    expect(t.s.hechos.at(-1)).toBe("a la cola");
  });

  it("si el agente ya está en ese chat por otra negociación, cierra la vieja y no toca el chat", async () => {
    const t = armar();
    t.s.responsables["200"] = AGENTE;
    await t.tomados.guardar("1", "200");
    t.s.ultimoDeLaPersona = true;
    expect(await t.bot.cerrarSinRespuesta()).toEqual(["1"]);
    expect(t.s.hechos).toEqual(["cierra 100"]);
    expect(await t.tomados.obtener("1")).toBe("200");
    // Aunque el chat siga atado a la vieja, el agente contesta por la nueva, también en los mensajes siguientes.
    t.s.atada = "Y|DEAL|100|N|N|1";
    for (const texto of ["hola", "sigo acá"]) {
      await t.escribe(texto);
      expect(t.estado()?.ficha.negociacionId).toBe("200");
    }
    expect(t.s.hechos).toEqual(["cierra 100", "le escribe", "le escribe"]);
    expect(t.estado()?.mensajes.filter((m) => m.direccion === "entrante").slice(-2).map((m) => m.texto)).toEqual(["hola", "sigo acá"]);
  });

  it("el cambio de negociación que dispara el propio cierre no le devuelve el chat", async () => {
    const t = armar();
    let evento: Promise<string> | undefined;
    t.s.alCerrar = () => { evento = t.bot.atenderCambioDeNegociacion("100"); };
    await t.bot.cerrarSinRespuesta();
    expect(await evento).toContain("ya la terminó");
    expect(t.s.miembros).not.toContain(BOT);
  });
});
