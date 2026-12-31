import { describe, expect, it, vi } from "vitest";
import { ChatsTomadosEnMemoria } from "../archivos/chats-tomados.js";
import { atenderMensaje } from "../../aplicacion/atender-mensaje.js";
import type { ListaBlanca } from "./politica-de-atencion.js";
import { BotDeBitrix, sigueVigente } from "./bot.js";
import { SesionesDeBitrix } from "./sesiones-bitrix.js";

// El agente (modelo y reglas) no es parte de estas pruebas: sólo cómo el bot entra y sale de Bitrix.
vi.mock("../../aplicacion/atender-mensaje.js", () => ({ atenderMensaje: vi.fn() }));

// Cambios de negociación en modo asignación: en VENTAS cambian muchas, así que las ajenas se descartan sin
// consultar sus chats.
function bot(responsable: number, guardadas: Record<string, { estado: string; ficha: { negociacionId: string }; auditoria?: unknown[] }> = {}) {
  const consultas: string[] = [];
  const colaboradores = {
    // Sin mensajes de la persona: al tomar el chat, el agente espera.
    cliente: { llamar: async () => ({ message: {}, users: {} }) },
    dependencias: { conversaciones: { obtener: async (chatId: string) => guardadas[chatId] }, reloj: { ahora: () => new Date() } },
    crm: { asignacion: async () => ({ responsableId: responsable, esDelEmbudo: true }) },
    sesiones: {
      chatsDeNegociacion: async (id: string) => { consultas.push(`chats ${id}`); return ["55"]; },
      tomarChat: async (chatId: string) => { consultas.push(`tomar ${chatId}`); return "tomado" as const; },
      soltarChat: async (chatId: string) => { consultas.push(`soltar ${chatId}`); },
    },
  };
  const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradores as never);
  return { instancia, consultas, asignarA: (usuario: number) => { responsable = usuario; } };
}

describe("cambio de negociación", () => {
  it("una negociación que nunca fue del agente se descarta sin consultar sus chats", async () => {
    const { instancia, consultas } = bot(10);
    expect(await instancia.atenderCambioDeNegociacion("903")).toBe("");
    expect(consultas).toEqual([]);
  });

  it("la que el agente tomó, la suelta cuando pasa a otro responsable", async () => {
    const { instancia, consultas, asignarA } = bot(127363);
    await instancia.atenderCambioDeNegociacion("903");
    asignarA(20);
    await instancia.atenderCambioDeNegociacion("903");
    expect(consultas).toEqual(["chats 903", "tomar 55", "chats 903", "soltar 55"]);
    await instancia.atenderCambioDeNegociacion("903"); // Ya la soltó: el siguiente cambio no consulta nada.
    expect(consultas).toHaveLength(4);
  });

  it("no retoma un chat que ya terminó con esa negociación (quedó en la cola tras fallar Nexo)", async () => {
    for (const estado of ["derivada", "documentacion_cargada"]) {
      const { instancia, consultas } = bot(127363, { "55": { estado, ficha: { negociacionId: "903" } } });
      expect(await instancia.atenderCambioDeNegociacion("903")).toContain("no retoma");
      expect(consultas).toEqual(["chats 903"]);
    }
  });

  it("sí toma el chat si lo que terminó fue otra negociación del mismo socio", async () => {
    const { instancia, consultas } = bot(127363, { "55": { estado: "derivada", ficha: { negociacionId: "800" }, auditoria: [] } });
    await instancia.atenderCambioDeNegociacion("903");
    expect(consultas).toEqual(["chats 903", "tomar 55"]);
  });
});

// Nexo reparte con el chat ya abierto: la persona pudo escribir (o tocar el botón del recordatorio) antes de que el
// chat pasara al agente. Ese mensaje no le llega al bot como evento: lo busca en el historial al tomar el chat.
describe("al tomar el chat", () => {
  const AHORA = new Date("2026-12-22T12:40:00Z");
  type Mensaje = { id: number; senderid: number; date: string; text?: string; params?: Record<string, unknown> };
  const persona = (id: number, minutosAntes: number, text = "Sí, quiero asesoramiento"): Mensaje =>
    ({ id, senderid: 123391, date: new Date(AHORA.getTime() - minutosAntes * 60_000).toISOString(), text });
  const sistema = (id: number): Mensaje => ({ id, senderid: 0, date: AHORA.toISOString(), text: "La conversación fue transferida" });

  function alTomar({ mensajes = [persona(10, 9), sistema(11)], guardada, hecho = "tomado", fallaElHistorial = false }:
    { mensajes?: Mensaje[]; guardada?: { estado: string; ficha: { negociacionId: string }; auditoria: unknown[] }; hecho?: "tomado" | "ya estaba"; fallaElHistorial?: boolean } = {}) {
    const colaboradores = {
      cliente: {
        llamar: async (metodo: string) => {
          if (metodo === "imopenlines.session.history.get") {
            if (fallaElHistorial) throw new Error("Bitrix respondió 503");
            return {
              message: Object.fromEntries(mensajes.map((m) => [String(m.id), m])),
              users: { "123391": { connector: true, bot: false }, "1": { connector: false, bot: true }, "57": { connector: false, bot: false } },
            };
          }
          if (metodo === "imopenlines.dialog.get") return { dialog_id: "chat55", entity_id: "whatsappbyedna|1|5493510000009@2423|123391", entity_data_1: "Y|DEAL|903|N|N|7001" };
          throw new Error(`no esperado: ${metodo}`);
        },
      },
      dependencias: { conversaciones: { obtener: async () => guardada, guardar: async () => undefined }, reloj: { ahora: () => AHORA } },
      crm: { asignacion: async () => ({ responsableId: 127363, esDelEmbudo: true }), vincularChat: () => undefined },
      fichas: { deNegociacion: async (negociacionId: string) => ({ negociacionId }) },
      sesiones: { chatsDeNegociacion: async () => ["55"], tomarChat: async () => hecho, soltarChat: async () => undefined },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradores as never);
    const atender = vi.spyOn(instancia as never as { atenderMensajeDelChat: (...a: unknown[]) => Promise<string> }, "atenderMensajeDelChat").mockResolvedValue("respondió (40 caracteres)");
    return { instancia, atender };
  }

  it("si la persona ya escribió y nadie le contestó, le contesta como si acabara de escribir", async () => {
    const { instancia, atender } = alTomar();
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("contesta lo que escribió antes");
    expect(atender).toHaveBeenCalledWith(
      { CHAT_ID: "55", DIALOG_ID: "chat55", CHAT_ENTITY_ID: "whatsappbyedna|1|5493510000009@2423|123391", CHAT_ENTITY_DATA_1: "Y|DEAL|903|N|N|7001", MESSAGE: "Sí, quiero asesoramiento", MESSAGE_ID: "10", ENVIADO: "2026-12-22T12:31:00.000Z" },
      { IS_CONNECTOR: "Y" },
    );
  });

  it("si mandó sólo un archivo, contesta igual y le puede pedir que lo mande de nuevo", async () => {
    const { instancia, atender } = alTomar({ mensajes: [{ ...persona(10, 5, ""), params: { FILE_ID: [77] } }] });
    await instancia.atenderCambioDeNegociacion("903");
    expect(atender.mock.calls[0]![0]).toMatchObject({ MESSAGE: expect.stringContaining("mandó un archivo") });
  });

  it("no contesta si la persona no escribió, si lo último es del bot o de alguien de Red Unisol", async () => {
    for (const mensajes of [[sistema(11)], [persona(10, 9), { id: 12, senderid: 1, date: AHORA.toISOString(), text: "Hola" }], [persona(10, 9), { id: 12, senderid: 57, date: AHORA.toISOString(), text: "Te escribo yo" }]]) {
      const { instancia, atender } = alTomar({ mensajes });
      expect(await instancia.atenderCambioDeNegociacion("903")).toContain("espera que la persona escriba");
      expect(atender).not.toHaveBeenCalled();
    }
  });

  it("no contesta fuera de la ventana de 24 horas de WhatsApp ni con una fecha que no entiende", async () => {
    for (const mensaje of [persona(10, 25 * 60), { ...persona(10, 5), date: "ayer" }]) {
      const { instancia, atender } = alTomar({ mensajes: [mensaje] });
      await instancia.atenderCambioDeNegociacion("903");
      expect(atender).not.toHaveBeenCalled();
    }
  });

  it("no contesta si ya conversaba con esa negociación, recién tomado o si el bot ya estaba en el chat", async () => {
    for (const hecho of ["tomado", "ya estaba"] as const) {
      const { instancia, atender } = alTomar({ hecho, guardada: { estado: "activa", ficha: { negociacionId: "903" }, auditoria: [] } });
      expect(await instancia.atenderCambioDeNegociacion("903")).toBe(`negociación 903 asignada al agente: 55 ${hecho}, ya tenía conversación`);
      expect(atender).not.toHaveBeenCalled();
    }
  });

  it("si el bot ya estaba y lo pendiente es un archivo, espera su evento en vez de pedirlo de nuevo", async () => {
    const { instancia, atender } = alTomar({ hecho: "ya estaba", mensajes: [{ ...persona(10, 1, ""), params: { FILE_ID: [77] } }] });
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("espera el evento del archivo");
    expect(atender).not.toHaveBeenCalled();
  });

  it("si el bot ya estaba pero nunca llegó a contestar, contesta", async () => {
    const { instancia, atender } = alTomar({ hecho: "ya estaba" });
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("55 ya estaba, contesta lo que escribió antes");
    expect(atender).toHaveBeenCalledTimes(1);
  });

  it("si no puede leer el historial, el chat queda tomado y lo anota", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { instancia, atender } = alTomar({ fallaElHistorial: true });
    expect(await instancia.atenderCambioDeNegociacion("903")).toBe("negociación 903 asignada al agente: 55 tomado, no se pudo contestar al tomarlo");
    expect(error).toHaveBeenCalledWith("No se pudo contestar al tomar el chat 55: Bitrix respondió 503");
    expect(atender).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// De punta a punta por el bot (sin el modelo): lo que arma al tomar el chat sirve para atender, y si la persona escribió
// justo mientras el bot entraba, el evento de ese mismo mensaje no se contesta dos veces.
describe("al tomar el chat, con la persona escribiendo en ese momento", () => {
  function entrando({ alLeerElHistorial, delVendedor }: { alLeerElHistorial?: () => void; delVendedor?: string } = {}) {
    const guardadas = new Map<string, unknown>();
    const enviados: string[] = [];
    const historiales: unknown[] = [];
    const atendidos: string[] = [];
    vi.mocked(atenderMensaje).mockReset().mockImplementation(async (entrante) => {
      atendidos.push(entrante.texto);
      return { tipo: "respondio", texto: `Hola, respuesta a ${entrante.texto}`, conversacion: guardadas.get(entrante.conversacionId) } as never;
    });
    const mensajes = {
      "10": { id: "10", senderid: "123391", date: "2026-12-22T12:31:00Z", text: "Sí, quiero asesoramiento" },
      "11": { id: "11", senderid: "0", date: "2026-12-22T12:32:00Z", text: "La conversación fue transferida" },
      ...(delVendedor && { "9": { id: "9", senderid: "57", date: "2026-12-22T12:30:00Z", text: delVendedor }, "8": { id: "8", senderid: "57", date: "2026-12-22T12:29:00Z", text: "ojo con este", params: { componentId: "HiddenMessage" } }, "7": { id: "7", senderid: "123391", date: "2026-12-22T12:28:00Z", text: "te lo mando", params: { fileId: [1] } } }),
      "12": { id: "12", senderid: "123391", date: "2026-12-22T12:32:30Z", text: "hola?" },
    };
    const colaboradores = {
      cliente: {
        llamar: async (metodo: string, parametros: { MESSAGE?: string }) => {
          if (metodo === "imopenlines.session.history.get") {
            alLeerElHistorial?.();
            return { message: mensajes, users: { "123391": { connector: true }, "57": { connector: false } } };
          }
          if (metodo === "imopenlines.dialog.get") return { dialog_id: "chat55", entity_id: "whatsappbyedna|1|5493510000009@2423|123391", entity_data_1: "Y|DEAL|903|N|N|7001" };
          if (metodo === "imbot.message.add") { enviados.push(parametros.MESSAGE ?? ""); return 1; }
          throw new Error(`no esperado: ${metodo}`);
        },
      },
      dependencias: {
        reloj: { ahora: () => new Date("2026-12-22T12:33:00Z") },
        conversaciones: {
          obtener: async (chatId: string) => guardadas.get(chatId),
          guardar: async (conversacion: { chatId: string; mensajes: unknown[] }) => { guardadas.set(conversacion.chatId, conversacion); historiales.push(conversacion.mensajes); },
        },
      },
      crm: {
        asignacion: async () => ({ responsableId: 127363, esDelEmbudo: true }),
        vincularChat: () => undefined,
        completarTransferencia: async () => undefined,
        descartarTransferencia: () => undefined,
      },
      fichas: { deNegociacion: async (negociacionId: string) => ({ negociacionId }) },
      sesiones: { chatsDeNegociacion: async () => ["55"], tomarChat: async () => "tomado" as const, soltarChat: async () => undefined },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradores as never);
    const escribe = (id: string, texto: string, archivos?: Record<string, { id: string; name: string }>) => instancia.atenderEvento({
      event: "ONIMBOTMESSAGEADD",
      data: {
        PARAMS: { CHAT_ID: "55", DIALOG_ID: "chat55", MESSAGE_ID: id, MESSAGE: texto, ...(archivos && { FILES: archivos }), CHAT_ENTITY_ID: "whatsappbyedna|1|5493510000009@2423|123391", CHAT_ENTITY_DATA_1: "Y|DEAL|903|N|N|7001" },
        USER: { IS_CONNECTOR: "Y", IS_BOT: "N" },
      },
    });
    return { instancia, escribe, enviados, historiales, atendidos };
  }

  it("si el evento llega mientras lee el historial, contesta una sola vez, con lo anterior como historial", async () => {
    let evento: Promise<string> | undefined;
    const prueba = entrando({ alLeerElHistorial: () => { evento ??= prueba.escribe("12", "hola?"); } });
    const { instancia, enviados, historiales, atendidos } = prueba;
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("contesta lo que escribió antes: respondió");
    expect(await evento).toBe("mensaje ya contestado al tomar el chat");
    expect(atendidos).toEqual(["hola?"]);
    expect(enviados).toEqual(["Hola, respuesta a hola?"]);
    // El historial reconstruido trae lo anterior al mensaje contestado, sin los avisos de Bitrix ni el propio mensaje.
    expect(historiales[0]).toEqual([expect.objectContaining({ direccion: "entrante", texto: "Sí, quiero asesoramiento" })]);
  });

  it("lo que escribió un vendedor antes de que entre el agente queda como de Red Unisol, no como de la persona", async () => {
    const { instancia, historiales } = entrando({ delVendedor: "Por ahora no tenés cupo disponible" });
    await instancia.atenderCambioDeNegociacion("903");
    // La nota interna del vendedor no entra; el archivo con texto queda marcado.
    expect(historiales[0]).toEqual([
      expect.objectContaining({ direccion: "entrante", texto: expect.stringMatching(/^te lo mando \(archivo mandado/) }),
      expect.objectContaining({ direccion: "saliente", autor: "equipo", texto: "Por ahora no tenés cupo disponible" }),
      expect.objectContaining({ direccion: "entrante", texto: "Sí, quiero asesoramiento" }),
    ]);
  });

  it("si el evento llega antes de que termine de entrar, lo atiende el evento y al tomar no lo repite", async () => {
    const { instancia, escribe, enviados } = entrando();
    const tomar = instancia.atenderCambioDeNegociacion("903");
    const evento = escribe("12", "hola?");
    expect(await evento).toContain("respondió");
    expect(await tomar).toContain("ya tenía conversación");
    expect(enviados).toEqual(["Hola, respuesta a hola?"]);
  });

  it("un mensaje con archivo no se descarta aunque se haya contestado el siguiente al entrar", async () => {
    const { instancia, escribe, enviados } = entrando();
    await instancia.atenderCambioDeNegociacion("903");
    expect(await escribe("11", "el recibo", { "77": { id: "77", name: "recibo.pdf" } })).toContain("respondió");
    expect(await escribe("12", "hola?")).toBe("mensaje ya contestado al tomar el chat");
    expect(enviados).toEqual(["Hola, respuesta a hola?", "Hola, respuesta a el recibo"]);
  });

  it("un mensaje posterior se atiende como siempre", async () => {
    const { instancia, escribe, enviados } = entrando();
    await instancia.atenderCambioDeNegociacion("903");
    expect(await escribe("13", "te mando el recibo")).toContain("respondió");
    expect(enviados).toEqual(["Hola, respuesta a hola?", "Hola, respuesta a te mando el recibo"]);
  });
});

// Quien ya era contacto y vuelve: Bitrix deja el chat atado al contacto aunque la negociación nueva sea del agente.
describe("chat atado al contacto y no a la negociación", () => {
  const CONTACTO = "Y|CONTACT|193441|N|N|7001";
  function conContacto({ guardada, responsable = 127363, sinMensajes = false, responsables = {}, hecho = "tomado", alTomarlo, fallaAlOlvidar = false }: { guardada?: { estado: string; ficha: { negociacionId: string }; auditoria: unknown[]; mensajes: unknown[] }; responsable?: number; sinMensajes?: boolean; responsables?: Record<string, number>; hecho?: "tomado" | "ya estaba"; alTomarlo?: () => void; fallaAlOlvidar?: boolean } = {}) {
    const tomados: string[] = [];
    const pases: string[] = [];
    const llamadas: string[] = [];
    const guardadas = new Map<string, unknown>(guardada ? [["55", guardada]] : []);
    vi.mocked(atenderMensaje).mockReset().mockImplementation(async (entrante) =>
      ({ tipo: "respondio", texto: `respuesta a ${entrante.texto}`, conversacion: guardadas.get(entrante.conversacionId) }) as never);
    const colaboradores = {
      cliente: {
        llamar: async (metodo: string, parametros: { MESSAGE?: string; USER_ID?: number }) => {
          if (metodo === "imopenlines.session.history.get") {
            const delBot = llamadas.some((l) => l.startsWith("imbot.message.add")) && { "11": { id: "11", senderid: "1", date: "2026-12-28T14:27:00Z", text: "respuesta" } };
            return { message: sinMensajes ? {} : { "10": { id: "10", senderid: "9", date: "2026-12-28T14:25:00Z", text: "Hola" }, ...delBot }, users: { "9": { connector: true } } };
          }
          if (metodo === "imopenlines.dialog.get") return { dialog_id: "chat55", entity_id: "whatsappbyedna|1|5493510000009@2423|9", entity_data_1: CONTACTO };
          llamadas.push(`${metodo} ${parametros.MESSAGE ?? parametros.USER_ID ?? ""}`.trim());
          return 1;
        },
      },
      dependencias: {
        reloj: { ahora: () => new Date("2026-12-28T14:27:00Z") },
        conversaciones: { obtener: async (id: string) => guardadas.get(id), guardar: async (c: { chatId: string }) => { guardadas.set(c.chatId, c); } },
      },
      crm: {
        asignacion: async (id: string) => ({ responsableId: responsables[id] ?? responsable, esDelEmbudo: true }),
        vincularChat: () => undefined, completarTransferencia: async () => { pases.push("55"); }, descartarTransferencia: () => undefined,
        copiarConversacion: async () => { llamadas.push("copiar"); },
        pasarNegociacion: async (id: string, usuario: number) => { llamadas.push(`pasar ${id} ${usuario}`); responsable = usuario; },
        avisarQueLaTomoUnaPersona: async (chat: string, id: string) => { llamadas.push(`nexo ${chat} ${id}`); },
      },
      fichas: { deNegociacion: async (negociacionId: string) => ({ negociacionId }) },
      sesiones: { chatsDeNegociacion: async () => ["55"], tomarChat: async (id: string) => { tomados.push(id); alTomarlo?.(); return hecho; }, soltarChat: async (id: string) => { llamadas.push(`soltar ${id}`); } },
    };
    const chatsTomados = new ChatsTomadosEnMemoria();
    if (fallaAlOlvidar) chatsTomados.borrar = async () => { throw new Error("disco lleno"); };
    const colaboradoresConDisco = { ...colaboradores, chatsTomados };
    const nueva = () => new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradoresConDisco as never);
    let instancia = nueva();
    const escribe = (texto: string, persona?: number) => instancia.atenderEvento({
      event: "ONIMBOTMESSAGEADD",
      data: {
        PARAMS: { CHAT_ID: "55", DIALOG_ID: "chat55", MESSAGE_ID: "20", MESSAGE: texto, FROM_USER_ID: String(persona ?? 9), CHAT_ENTITY_ID: "whatsappbyedna|1|5493510000009@2423|9", CHAT_ENTITY_DATA_1: CONTACTO },
        USER: { IS_CONNECTOR: persona ? "N" : "Y", IS_BOT: "N" },
      },
    });
    return { instancia, escribe, llamadas, tomados, pases, guardadas, responsables, reiniciar: () => { instancia = nueva(); } };
  }
  const deLa = (negociacionId: string, estado = "activa") => ({ estado, ficha: { negociacionId }, auditoria: [], mensajes: [] });

  it("al tomarlo contesta, y los mensajes siguientes también, sin ceder el chat", async () => {
    const { instancia, escribe, llamadas } = conContacto();
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("contesta lo que escribió antes: respondió");
    expect(await escribe("va el recibo")).toContain("respondió");
    expect(llamadas).toEqual(["imbot.message.add respuesta a Hola", "imbot.message.add respuesta a va el recibo"]);
  });

  it("si la conversación guardada era de otra negociación, arranca una nueva con la que tomó", async () => {
    const { instancia, guardadas } = conContacto({ guardada: deLa("800", "derivada") });
    await instancia.atenderCambioDeNegociacion("903");
    expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "903" } });
  });

  it("si falla la respuesta, una derivación pendiente se completa igual", async () => {
    const { escribe, pases } = conContacto({ guardada: deLa("903") });
    vi.mocked(atenderMensaje).mockRejectedValueOnce(new Error("sin modelo"));
    await expect(escribe("hola")).rejects.toThrow("sin modelo");
    expect(pases).toEqual(["55"]);
  });

  it("tras un reinicio sigue con la negociación de la conversación guardada", async () => {
    const { escribe, llamadas } = conContacto({ guardada: deLa("903") });
    expect(await escribe("va el recibo")).toContain("respondió");
    expect(llamadas).toEqual(["imbot.message.add respuesta a va el recibo"]);
  });

  it("sin ninguna negociación conocida cede a la cola; si la guardada ya no es del agente, a quien la tiene", async () => {
    const sinNada = conContacto();
    expect(await sinNada.escribe("hola")).toContain("el chat no tiene negociación");
    expect(sinNada.llamadas).toEqual(["imopenlines.bot.session.operator"]);
    const deOtro = conContacto({ guardada: deLa("903"), responsable: 20 });
    expect(await deOtro.escribe("hola")).toContain("asignada a otro responsable");
    expect(deOtro.llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
  });

  it("si se reinicia antes de que la persona escriba, igual sabe de qué negociación es, y no de una anterior", async () => {
    for (const guardada of [undefined, deLa("800")]) {
      const { instancia, escribe, reiniciar, llamadas, guardadas } = conContacto({ sinMensajes: true, ...(guardada && { guardada }) });
      expect(await instancia.atenderCambioDeNegociacion("903")).toContain("espera que la persona escriba");
      reiniciar();
      expect(await escribe("hola")).toContain("respondió");
      expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "903" } });
      expect(llamadas).toEqual(["imbot.message.add respuesta a hola"]);
    }
  });

  it("un cambio en una negociación anterior de la persona no le cambia ni le saca el chat a la actual", async () => {
    const { instancia, escribe, llamadas, guardadas, responsables } = conContacto();
    await instancia.atenderCambioDeNegociacion("903");
    expect(await instancia.atenderCambioDeNegociacion("800")).toContain("55 sigue con la negociación 903");
    responsables["800"] = 20;
    await instancia.atenderCambioDeNegociacion("800");
    expect(await escribe("va el recibo")).toContain("respondió");
    expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "903" } });
    expect(llamadas).toEqual(["imbot.message.add respuesta a Hola", "imbot.message.add respuesta a va el recibo"]);
  });

  it("con las dos cambiando a la vez, contesta una sola vez y sigue con la más nueva", async () => {
    for (const orden of [["800", "903"], ["903", "800"]]) {
      const { instancia, escribe, llamadas, guardadas } = conContacto();
      await Promise.all(orden.map((id) => instancia.atenderCambioDeNegociacion(id)));
      expect(llamadas).toEqual(["imbot.message.add respuesta a Hola"]);
      expect(await escribe("va el recibo")).toContain("respondió");
      expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "903" } });
    }
  });

  it("una más nueva que ya derivó no bloquea a la que le asignan", async () => {
    const { instancia, guardadas } = conContacto({ guardada: deLa("903", "derivada") });
    expect(await instancia.atenderCambioDeNegociacion("800")).toContain("respondió");
    expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "800" } });
  });

  it("tomar el chat no pisa lo que estaba en curso con otra hasta que la persona escriba", async () => {
    const { instancia, guardadas } = conContacto({ guardada: deLa("800", "juntando_datos"), sinMensajes: true });
    await instancia.atenderCambioDeNegociacion("903");
    expect(guardadas.get("55")).toMatchObject({ estado: "juntando_datos", ficha: { negociacionId: "800" } });
  });

  it("si alguien del equipo escribe durante un turno del agente, un cambio de la negociación no le saca el chat", async () => {
    const { instancia, escribe, llamadas, tomados } = conContacto({ guardada: deLa("903") });
    const turno = escribe("va el recibo");
    const dePersona = escribe("Te escribo yo", 20);
    const cambio = instancia.atenderCambioDeNegociacion("903");
    await Promise.all([turno, dePersona]);
    expect(await cambio).toMatch(/55 ya no es del agente|suelta/);
    expect(tomados).toEqual([]);
    expect(llamadas.filter((l) => l.startsWith("imopenlines"))).toEqual(["imopenlines.bot.session.transfer 20"]);
  });

  it("si alguien del equipo escribe mientras el agente entra, el chat queda con esa persona y no va a la cola", async () => {
    for (const hecho of ["tomado", "ya estaba"] as const) {
      let mensaje: Promise<string> | undefined;
      const prueba = conContacto({ hecho, alTomarlo: () => { mensaje = prueba.escribe("Te escribo yo", 20); } });
      await prueba.instancia.atenderCambioDeNegociacion("903");
      expect(await mensaje).toContain("el agente se retira");
      expect(prueba.llamadas).toEqual(["imbot.message.add respuesta a Hola", "imopenlines.bot.session.transfer 20", "pasar 903 20", "nexo 55 903"]);
    }
  });

  it("al reasignarla suelta el chat aunque falle el disco", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { instancia, llamadas, responsables } = conContacto({ sinMensajes: true, fallaAlOlvidar: true });
    await instancia.atenderCambioDeNegociacion("903");
    responsables["903"] = 20;
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("suelta 1 chat(s)");
    expect(llamadas).toEqual(["soltar 55"]);
    expect(error).toHaveBeenCalledWith("No se pudo olvidar el chat 55: disco lleno");
    error.mockRestore();
  });

  it("si la actual ya no es del agente, la otra sí toma el chat", async () => {
    const { instancia, guardadas } = conContacto({ guardada: deLa("903"), responsables: { "903": 20 } });
    await instancia.atenderCambioDeNegociacion("800");
    expect(guardadas.get("55")).toMatchObject({ ficha: { negociacionId: "800" } });
  });

  it("si escribe una persona de Red Unisol, se queda con el chat y con la negociación", async () => {
    const { instancia, escribe, llamadas } = conContacto();
    await instancia.atenderCambioDeNegociacion("903");
    llamadas.length = 0;
    expect(await escribe("Te escribo yo", 20)).toContain("el agente se retira");
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "pasar 903 20", "nexo 55 903"]);
  });
});

describe("conversación guardada de un chat", () => {
  const guardada = (negociacionId: string, auditoria: { tipo: string }[] = []) => ({ ficha: { negociacionId }, auditoria }) as never;

  it("un socio que vuelve por el mismo chat con otra negociación arranca de nuevo", () => {
    expect(sigueVigente(guardada("800"), "903")).toBe(false);
  });

  it("con la misma negociación, o sin negociación atada al chat, sigue la guardada", () => {
    expect(sigueVigente(guardada("903"), "903")).toBe(true);
    expect(sigueVigente(guardada("903"), undefined)).toBe(true);
  });

  it("la de prueba apunta a una copia: sigue aunque el chat esté atado a la original", () => {
    expect(sigueVigente(guardada("9001", [{ tipo: "modo_de_prueba" }]), "903")).toBe(true);
  });
});

// Una persona de Red Unisol escribe en un chat que atiende el bot: el chat pasa a ella y, en modo asignación,
// también el caso: la negociación pasa a su nombre y Nexo se entera. El bot no lo retoma.
describe("una persona escribe en el chat del bot", () => {
  type Guardada = { estado: string; ficha: { negociacionId: string }; auditoria: unknown[] };
  function conPersona({ modo = "asignacion", guardada, responsable = 127363, esDelEmbudo = true, receptores, listaBlanca, fallaLaAsignacion = false, fallaElDisco = false }:
    { modo?: "asignacion" | "canal"; guardada?: Guardada; responsable?: number; esDelEmbudo?: boolean; receptores?: number[]; listaBlanca?: ListaBlanca; fallaLaAsignacion?: boolean; fallaElDisco?: boolean } = {}) {
    const llamadas: string[] = [];
    const guardadas: Guardada[] = [];
    const estadoAlCeder: (string | undefined)[] = [];
    const colaboradores = {
      cliente: {
        llamar: async (metodo: string, parametros: { USER_ID?: number }) => {
          if (metodo === "imopenlines.bot.session.transfer") estadoAlCeder.push(guardada?.estado);
          llamadas.push(`${metodo} ${parametros.USER_ID ?? ""}`.trim());
        },
      },
      dependencias: {
        reloj: { ahora: () => new Date("2026-12-18T12:00:00Z") },
        conversaciones: {
          obtener: async () => { if (fallaElDisco) throw new Error("JSON corrupto"); return guardada; },
          guardar: async (conversacion: Guardada) => { guardadas.push(conversacion); if (guardada) Object.assign(guardada, conversacion); },
        },
        crm: {
          crearSolicitud: async (negociacionId: string) => { llamadas.push(`crear ${negociacionId}`); },
          pasarParaLaOferta: async (chatId: string) => { llamadas.push(`oferta ${chatId}`); },
        },
      },
      crm: {
        asignacion: async () => {
          // Falla una sola vez: el cambio posterior de la negociación ya la lee bien.
          if (fallaLaAsignacion) { fallaLaAsignacion = false; throw new Error("Bitrix respondió 503"); }
          return { responsableId: responsable, esDelEmbudo };
        },
        // Como el real: si Bitrix falla, comenta y no lanza (ver crm-bitrix.test.ts).
        pasarNegociacion: async (negociacionId: string, usuario: number) => { llamadas.push(`pasar ${negociacionId} ${usuario}`); responsable = usuario; },
        anotarQueNoSePudoRevisar: async (negociacionId: string) => { llamadas.push(`anotar ${negociacionId}`); },
        avisarQueLaTomoUnaPersona: async (chatId: string, negociacionId: string) => { llamadas.push(`nexo ${chatId} ${negociacionId}`); },
      },
      sesiones: {
        chatsDeNegociacion: async () => ["55"],
        tomarChat: async (chatId: string) => { llamadas.push(`tomar ${chatId}`); return "tomado" as const; },
        soltarChat: async () => undefined,
      },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo, usuarioAgente: 127363, receptoresDeNexo: receptores, listaBlanca }, colaboradores as never);
    const escribe = (usuario: number) => instancia.atenderEvento({
      event: "ONIMBOTMESSAGEADD",
      data: {
        PARAMS: { CHAT_ID: "55", DIALOG_ID: "chat55", FROM_USER_ID: String(usuario), CHAT_ENTITY_ID: "wz_whatsapp|7|5493510000000|55", CHAT_ENTITY_DATA_1: "Y|DEAL|903|N|N|7001", MESSAGE: "hola" },
        USER: { IS_CONNECTOR: "N", IS_BOT: "N" },
      },
    });
    return { instancia, llamadas, guardadas, escribe, estadoAlCeder };
  }
  const activa = (negociacionId = "903"): Guardada => ({ estado: "activa", ficha: { negociacionId }, auditoria: [] });

  it("le cede el chat, le pasa la negociación, termina la conversación y avisa a Nexo", async () => {
    const { llamadas, guardadas, escribe } = conPersona({ guardada: activa() });
    expect(await escribe(20)).toContain("el agente se retira");
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "pasar 903 20", "nexo 55 903"]);
    expect(guardadas).toHaveLength(1);
    expect(guardadas[0]!.estado).toBe("derivada");
    expect(guardadas[0]!.auditoria).toEqual([expect.objectContaining({ tipo: "derivacion", detalle: expect.objectContaining({ destino: "persona", usuario: 20 }) })]);
  });

  it("si esperaba el CBU o el domicilio, la solicitud se crea igual con lo que haya, sin pasar el chat a nadie más", async () => {
    const guardada = {
      ...activa(), estado: "juntando_datos", chatId: "55", archivos: [{ id: "a1", nombre: "recibo.png", tipoMime: "image/png", bytes: new Uint8Array() }],
      ficha: { negociacionId: "903", provincia: "Catamarca" }, solicitud: { reciboArchivoId: "a1", recibo: {}, desde: "2026-12-18T11:00:00Z" },
    };
    const { llamadas, guardadas, escribe } = conPersona({ guardada });
    await escribe(20);
    expect(llamadas).toContain("crear 903");
    expect(llamadas).not.toContain("oferta 55");
    expect(guardadas.at(-1)!.estado).toBe("derivada");
  });

  it("sin conversación guardada, un cambio posterior de la negociación no le saca el chat", async () => {
    const { instancia, llamadas, escribe } = conPersona();
    await escribe(20);
    expect(await instancia.atenderCambioDeNegociacion("903")).toBe("");
    expect(llamadas).not.toContain("tomar 55");
  });

  it("a un receptor de la cola le pasa la negociación pero no avisa a Nexo, que le repartiría el chat", async () => {
    const { llamadas, escribe } = conPersona({ receptores: [57, 132191] });
    await escribe(57);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 57", "pasar 903 57"]);
  });

  it("si la negociación no es del agente o es de otro embudo, no la toca, pero la conversación queda terminada", async () => {
    for (const opciones of [{ responsable: 20 }, { esDelEmbudo: false }]) {
      const guardada = activa();
      const { llamadas, escribe } = conPersona({ ...opciones, guardada });
      await escribe(20);
      expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
      expect(guardada.estado).toBe("derivada");
    }
  });

  it("si no se puede leer la negociación, la conversación ya quedó terminada y el bot no retoma el chat", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const guardada = activa();
    const { instancia, llamadas, escribe } = conPersona({ guardada, fallaLaAsignacion: true });
    await expect(escribe(20)).resolves.toContain("el agente se retira");
    expect(guardada.estado).toBe("derivada");
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "anotar 903"]);
    // Que el cambio pase por yaTerminado y no por "ya no es del agente": el responsable sigue siendo el agente.
    await instancia.atenderCambioDeNegociacion("903");
    expect(llamadas).not.toContain("tomar 55");
  });

  it("sin conversación guardada, si no se puede leer la negociación, queda anotado para pasarla a mano", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { llamadas, escribe } = conPersona({ fallaLaAsignacion: true });
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "anotar 903"]);
  });

  it("si falla el disco, igual cede el chat y no toca la negociación", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { llamadas, escribe } = conPersona({ fallaElDisco: true });
    await expect(escribe(20)).resolves.toContain("el agente se retira");
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
  });

  it("la conversación queda terminada antes de ceder el chat", async () => {
    const { escribe, estadoAlCeder } = conPersona({ guardada: activa() });
    await escribe(20);
    expect(estadoAlCeder).toEqual(["derivada"]);
  });

  it("en un número de la lista blanca con negociación propia, la negociación real no se toca", async () => {
    const { llamadas, escribe } = conPersona({ listaBlanca: { telefonos: new Map([["3510000000", "9001"]]), lineas: new Set() } });
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
  });

  it("en una conversación de prueba (sobre una copia), la negociación real no se toca", async () => {
    const dePrueba = { ...activa("9001"), auditoria: [{ tipo: "modo_de_prueba" }] };
    const { llamadas, guardadas, escribe } = conPersona({ guardada: dePrueba });
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
    expect(guardadas).toEqual([]);
  });

  it("no toca una conversación guardada de otra negociación", async () => {
    const { guardadas, escribe } = conPersona({ guardada: activa("800") });
    await escribe(20);
    expect(guardadas).toEqual([]);
  });

  it("un mensaje del propio usuario del agente sólo cede el chat", async () => {
    const { llamadas, escribe } = conPersona();
    await escribe(127363);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 127363"]);
  });

  it("en modo canal (embudo de prueba) sólo cede el chat, como antes", async () => {
    const { llamadas, guardadas, escribe } = conPersona({ modo: "canal", guardada: activa() });
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
    expect(guardadas).toEqual([]);
  });
});

// Datos pendientes: a las 4 horas (en horario) se le recuerda lo que falta, una vez; a las 24 se crea la solicitud
// con lo que haya. El agente es el vendedor: el chat no pasa a nadie.
describe("datos pendientes", () => {
  const esperando = (id: string, desde: string, cambios: Record<string, unknown> = {}) => ({
    id, chatId: id, estado: "juntando_datos", mensajes: [], archivos: [{ id: "a1", nombre: "recibo.png", tipoMime: "image/png", bytes: new Uint8Array() }],
    ficha: { negociacionId: `N${id}`, nombre: "Mariana Pérez", provincia: "Catamarca" }, solicitud: { reciboArchivoId: "a1", recibo: {}, desde, ...cambios },
    auditoria: [] as unknown[],
  });
  function conGuardadas(ahora: Date, guardadas: ReturnType<typeof esperando>[], fallaEn?: string) {
    const llamadas: string[] = [];
    const porId = new Map(guardadas.map((g) => [g.id, g as Record<string, unknown>]));
    const colaboradores = {
      cliente: { llamar: async (metodo: string, p: { DIALOG_ID?: string; MESSAGE?: string }) => { llamadas.push(`${metodo} ${p.DIALOG_ID} ${p.MESSAGE}`); } },
      dependencias: {
        reloj: { ahora: () => ahora },
        conversaciones: {
          listar: async () => [...porId.values()],
          obtener: async (id: string) => porId.get(id),
          guardar: async (c: { id: string; estado: string }) => { llamadas.push(`guardar ${c.id} ${c.estado}`); porId.set(c.id, c); },
        },
        crm: {
          crearSolicitud: async (negociacionId: string) => { if (negociacionId === fallaEn) throw new Error("Bitrix 503"); llamadas.push(`crear ${negociacionId}`); },
          pasarParaLaOferta: async (chatId: string) => { llamadas.push(`oferta ${chatId}`); },
        },
      },
      crm: {
        vincularChat: (chatId: string, negociacionId: string) => { llamadas.push(`vincular ${chatId} ${negociacionId}`); },
        completarTransferencia: async (chatId: string) => { llamadas.push(`pasar ${chatId}`); },
      },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradores as never);
    return { instancia, llamadas, porId };
  }
  const tarde = new Date("2026-12-22T18:00:00Z"); // 15:00 en Argentina

  it("a las 24 horas crea la solicitud con lo que haya y no pasa el chat", async () => {
    const { instancia, llamadas } = conGuardadas(tarde, [esperando("1", "2026-12-21T17:59:00Z"), esperando("2", "2026-12-22T17:00:00Z")]);
    expect(await instancia.seguirDatosPendientes()).toEqual({ recordados: [], vencidos: ["1"] });
    expect(llamadas).toEqual(["vincular 1 N1", "crear N1", "guardar 1 documentacion_cargada"]);
  });

  it("a las 4 horas le recuerda lo que falta, una sola vez", async () => {
    const { instancia, llamadas, porId } = conGuardadas(tarde, [esperando("1", "2026-12-22T13:59:00Z", { cbu: "2850590940090418135201" })]);
    expect(await instancia.seguirDatosPendientes()).toEqual({ recordados: ["1"], vencidos: [] });
    expect(llamadas[0]).toBe("guardar 1 juntando_datos");
    expect(llamadas[1]).toBe("imbot.message.add chat1 Hola Mariana, tenés una solicitud en curso con Red Unisol. Para poder avanzar necesitamos tu domicilio: calle, número y localidad y tu email. Podés mandarlo por este chat.");
    expect((porId.get("1") as { solicitud: { recordatorio?: string } }).solicitud.recordatorio).toBe(tarde.toISOString());
    expect(await instancia.seguirDatosPendientes()).toEqual({ recordados: [], vencidos: [] });
  });

  it("de noche no escribe: espera al horario", async () => {
    const noche = new Date("2026-12-23T02:00:00Z"); // 23:00 en Argentina
    const { instancia, llamadas } = conGuardadas(noche, [esperando("1", "2026-12-22T20:00:00Z")]);
    expect(await instancia.seguirDatosPendientes()).toEqual({ recordados: [], vencidos: [] });
    expect(llamadas).toEqual([]);
  });

  it("un chat que falla no frena a los demás", async () => {
    const { instancia, llamadas } = conGuardadas(tarde, [esperando("1", "2026-12-20T15:00:00Z"), esperando("2", "2026-12-20T15:00:00Z")], "N1");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await instancia.seguirDatosPendientes()).vencidos).toEqual(["2"]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Seguimiento de datos del chat 1"));
    error.mockRestore();
    expect(llamadas).toContain("crear N2");
  });
});

describe("recibo pendiente", () => {
  const escribio = new Date("2026-12-22T13:00:00Z"); // 10:00 en Argentina
  const a = (iso: string) => new Date(iso);
  function armar(cambios: Record<string, unknown> = {}, { responsable = 127363, hayQuePedirElRecibo = true } = {}) {
    const mensajes: string[] = [];
    const estado = { ahora: escribio, guardada: { id: "1", chatId: "1", estado: "activa", archivos: [], auditoria: [], ficha: { negociacionId: "N1", nombre: "Mariana Pérez", provincia: "Catamarca" }, mensajes: [{ direccion: "entrante", texto: "hola", at: escribio }], ...cambios } as Record<string, unknown> };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, {
      cliente: { llamar: async (_m: string, p: { MESSAGE: string }) => { mensajes.push(p.MESSAGE); } },
      crm: { asignacion: async () => ({ responsableId: responsable, esDelEmbudo: true }) },
      dependencias: {
        reloj: { ahora: () => estado.ahora }, crm: { estadoDeNegociacion: async () => ({ hayQuePedirElRecibo, datos: [] }) }, configuracion: { obtener: async () => ({ reglas: { diaDeGracia: 10, exclusiones: [] } }) },
        conversaciones: { listar: async () => [estado.guardada], obtener: async () => estado.guardada, guardar: async (c: Record<string, unknown>) => { estado.guardada = c; } },
      },
    } as never);
    return { mensajes, estado, a: async (iso: string) => { estado.ahora = a(iso); return instancia.seguirRecibos(); } };
  }

  it("lo recuerda a las 4 horas y antes de que cierren las 24, una vez cada uno", async () => {
    const t = armar();
    expect(await t.a("2026-12-22T16:59:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T17:00:00Z")).toEqual(["1"]);
    expect(t.mensajes[0]).toBe("Hola Mariana, para seguir con tu solicitud nos falta tu recibo de sueldo de noviembre 2026. Podés mandar una foto o el PDF por este chat.");
    expect(await t.a("2026-12-22T17:10:00Z")).toEqual([]);
    // El cierre es a las 9:55 del otro día; una hora antes no es horario: sale la noche anterior.
    expect(await t.a("2026-12-22T23:20:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T23:30:00Z")).toEqual(["1"]);
    expect(await t.a("2026-12-22T23:40:00Z")).toEqual([]);
    expect(await t.a("2026-12-23T12:30:00Z")).toEqual([]);
    expect(t.mensajes).toHaveLength(2);
  });

  it("si escribió a la noche, el primero sale a las 9 y el último una hora antes del cierre", async () => {
    const t = armar({ mensajes: [{ direccion: "entrante", texto: "hola", at: a("2026-12-22T22:00:00Z") }] }); // 19:00
    expect(await t.a("2026-12-23T03:00:00Z")).toEqual([]);
    expect(await t.a("2026-12-23T12:00:00Z")).toEqual(["1"]);
    expect(await t.a("2026-12-23T20:50:00Z")).toEqual([]);
    expect(await t.a("2026-12-23T20:55:00Z")).toEqual(["1"]);
  });

  it("si el agente entró tarde al chat, las 4 horas corren desde lo que dijo él", async () => {
    const t = armar({ mensajes: [{ direccion: "entrante", texto: "hola", at: a("2026-12-22T13:00:00Z") }, { direccion: "saliente", texto: "Mandame el recibo", at: a("2026-12-22T17:30:00Z") }] });
    expect(await t.a("2026-12-22T17:40:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T21:20:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T21:30:00Z")).toEqual(["1"]);
  });

  it("si el último está cerca, el primero no sale", async () => {
    const t = armar({ mensajes: [{ direccion: "entrante", texto: "hola", at: escribio }, { direccion: "saliente", texto: "Mandame el recibo", at: a("2026-12-22T19:10:00Z") }] });
    expect(await t.a("2026-12-22T23:10:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T23:30:00Z")).toEqual(["1"]);
    expect(t.mensajes).toEqual([expect.stringContaining("seguimos esperando")]);
  });

  it("el último no sale pegado a otro mensaje del agente", async () => {
    const t = armar({ recordatoriosDelRecibo: { primero: "2026-12-22T17:00:00Z" }, mensajes: [{ direccion: "entrante", texto: "hola", at: escribio }, { direccion: "saliente", texto: "Mandame el recibo", at: a("2026-12-22T23:25:00Z") }] });
    expect(await t.a("2026-12-22T23:30:00Z")).toEqual([]);
    expect(await t.a("2026-12-22T23:55:00Z")).toEqual(["1"]);
  });

  it("no escribe si ya mandó el recibo, la tiene un vendedor, es de prueba o pasaron las 24 horas", async () => {
    for (const t of [armar({ estado: "juntando_datos" }), armar({ estado: "derivada" }), armar({ auditoria: [{ tipo: "modo_de_prueba" }] }), armar({}, { responsable: 5 }), armar({}, { hayQuePedirElRecibo: false })]) {
      expect(await t.a("2026-12-22T18:00:00Z")).toEqual([]);
      expect(t.mensajes).toEqual([]);
    }
    expect(await armar().a("2026-12-23T13:00:00Z")).toEqual([]);
  });

  it("a quien es jubilado le habla de recibo de haberes", async () => {
    const t = armar({ ficha: { negociacionId: "N1", nombre: "Mariana", provincia: "Catamarca", situacionDeclarada: "Jubilado Provincial" } });
    await t.a("2026-12-22T17:00:00Z");
    expect(t.mensajes[0]).toContain("recibo de haberes");
  });
});

describe("terminar la atención de un chat", () => {
  function sesiones(miembros: number[], falla = false) {
    const metodos: string[] = [];
    const cliente = { llamar: async (metodo: string) => { metodos.push(metodo); if (metodo === "im.chat.user.list") return miembros; if (falla && metodo.endsWith("finish")) throw new Error("Bitrix 400"); return true; } };
    return { metodos, instancia: new SesionesDeBitrix(cliente as never, 1) };
  }

  it("la termina; si no puede, el chat va a la cola; si el bot no está, no hace nada", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bien = sesiones([1, 9]), mal = sesiones([1, 9], true), afuera = sesiones([9]);
    for (const s of [bien, mal, afuera]) await s.instancia.terminarSesion("55");
    expect(bien.metodos).toEqual(["im.chat.user.list", "imopenlines.bot.session.finish"]);
    expect(mal.metodos.at(-1)).toBe("imopenlines.bot.session.operator");
    expect(afuera.metodos).toEqual(["im.chat.user.list"]);
    error.mockRestore();
  });
});

describe("préstamo preaprobado", () => {
  const tarde = new Date("2026-12-22T18:00:00Z"); // 15:00 en Argentina
  const hace = (horas: number) => new Date(tarde.getTime() - horas * 3_600_000);
  const URL_NUEVA = "https://solicitudes.test/prestamo/nuevo";
  const enlace = (horas: number, cambios = {}) => ({ url: "https://solicitudes.test/prestamo/abc", enviado: hace(horas).toISOString(), venceEn: hace(horas - 72).toISOString(), ...cambios });
  const cargada = (cambios: Record<string, unknown> = {}, escribioHace = 2) => ({
    id: "1", chatId: "1", estado: "documentacion_cargada", archivos: [], auditoria: [] as unknown[],
    mensajes: [{ direccion: "entrante", texto: "listo", at: hace(escribioHace) }, { direccion: "saliente", texto: "Gracias", at: hace(escribioHace) }],
    ficha: { negociacionId: "N1", nombre: "Mariana Pérez", provincia: "Catamarca" }, solicitud: { reciboArchivoId: "a1", recibo: {}, desde: hace(30).toISOString() }, ...cambios,
  });
  function armar(guardada: Record<string, unknown>, { ahora = tarde, preaprobada = true, responsable = 127363, fallaElEnvio = false, retorno = "enviada" as string | Error } = {}) {
    const mensajes: string[] = [];
    const pases: string[] = [];
    const estado = { guardada, ahora, etapa: "propia", ultimoEsDeLaPersona: false, escribio: "hola", botAdentro: true, dueno: 127363, fallaLaEtapa: false, fallaElCierre: false, fallaElPase: false, fallaElFin: false, alCerrar: () => undefined as void, retorno, consultas: 0, enlaces: 0, retornos: 0, fallaElEnvio };
    const colaboradores = {
      sesiones: { chatsDeNegociacion: async () => [], elBotEsta: async () => estado.botAdentro, tomarChat: async (chatId: string) => { estado.botAdentro = true; pases.push(`entra ${chatId}`); return "tomado"; }, soltarChat: async (chatId: string) => { pases.push(`cola ${chatId}`); }, terminarSesion: async (chatId: string) => { if (estado.fallaElFin) throw new Error("Bitrix 503"); pases.push(`fin ${chatId}`); } },
      cliente: { llamar: async (metodo: string, p: { MESSAGE: string }) => {
        if (metodo === "imopenlines.session.history.get") return estado.ultimoEsDeLaPersona ? { message: { 9: { id: "9", senderid: "5", date: estado.ahora.toISOString(), text: estado.escribio } }, users: { 5: { id: "5", connector: true } } } : { message: {}, users: {} };
        if (metodo === "imopenlines.dialog.get") return { dialog_id: "chat1", entity_data_1: "Y|DEAL|N1|N|N|7", owner: estado.dueno };
        if (metodo !== "imbot.message.add") return {};
        if (estado.fallaElEnvio) throw new Error("Bitrix 503"); mensajes.push(p.MESSAGE); return undefined; } },
      crm: { estaEnSusEtapas: async () => estado.etapa === "propia", estaCerradaSinAvanzar: async () => estado.etapa === "cerrada", cerrarSinRespuesta: async (_id: string, porque: string) => { if (estado.fallaElCierre) throw new Error("Bitrix 503"); estado.etapa = "cerrada"; pases.push(porque); estado.alCerrar(); }, asignacion: async () => ({ responsableId: responsable, esDelEmbudo: true }), vincularChat: () => undefined, retomarTransferencia: () => undefined, completarTransferencia: async (chatId: string) => { if (estado.fallaElPase) throw new Error("Bitrix 503"); pases.push(`pase ${chatId}`); } },
      nexo: { pedirRetorno: async () => { estado.retornos++; if (estado.retorno instanceof Error) throw estado.retorno; return estado.retorno; } },
      prestamos: {
        estaPreaprobada: async () => { estado.consultas++; return preaprobada; },
        pedirEnlace: async () => { estado.enlaces++; return { url: URL_NUEVA, venceEn: new Date(ahora.getTime() + 72 * 3_600_000).toISOString() }; },
      },
      dependencias: {
        reloj: { ahora: () => estado.ahora },
        crm: { moverEtapa: async (_id: string, etapa: string) => { if (estado.fallaLaEtapa) throw new Error("Bitrix 503"); pases.push(etapa); return true; }, transferirConversacion: async (_c: string, _d: string, motivo: string) => { pases.push(motivo); }, anotar: async (_id: string, nota: string) => { pases.push(nota); } },
        conversaciones: {
          listar: async () => [estado.guardada], obtener: async () => estado.guardada, guardar: async (c: Record<string, unknown>) => { estado.guardada = c; },
        },
      },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo: "asignacion", usuarioAgente: 127363 }, colaboradores as never);
    const escribe = (texto: string, archivos = {}, mensajeId = "50") => instancia.atenderEvento({ event: "ONIMBOTMESSAGEADD", data: { PARAMS: { CHAT_ID: "1", DIALOG_ID: "chat1", MESSAGE_ID: mensajeId, MESSAGE: texto, CHAT_ENTITY_DATA_1: "Y|DEAL|N1|N|N|7", FILES: archivos }, USER: { IS_CONNECTOR: "Y" } } } as never);
    return { instancia, mensajes, pases, estado, escribe };
  }
  const NADA = { enviados: [], recordados: [], plantillas: [], cerradas: [], aVendedor: [] };

  it("manda el enlace una sola vez", async () => {
    const { instancia, mensajes } = armar(cargada());
    expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, enviados: ["1"] });
    expect(mensajes[0]).toContain("Hola Mariana");
    expect(mensajes[0]).toContain(URL_NUEVA);
    expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
    expect(mensajes).toHaveLength(1);
  });

  it("a las 4 horas recuerda el mismo enlace, una vez; si ya eligió, no", async () => {
    const { instancia, mensajes, estado } = armar(cargada({ enlace: enlace(5) }));
    expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, recordados: ["1"] });
    expect(mensajes[0]).toContain("https://solicitudes.test/prestamo/abc");
    expect(estado.enlaces).toBe(0);
    expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
    const yaEligio = armar(cargada({ enlace: enlace(5) }), { preaprobada: false });
    expect(await yaEligio.instancia.seguirPreaprobadas()).toEqual(NADA);
  });

  it("si el enlace venció y sigue preaprobada, manda uno nuevo", async () => {
    const { instancia, mensajes } = armar(cargada({ enlace: enlace(73, { recordatorio: hace(69).toISOString() }) }));
    expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, enviados: ["1"] });
    expect(mensajes[0]).toContain(URL_NUEVA);
  });

  it("de noche no escribe, no pide la plantilla ni consulta", async () => {
    const noche = new Date("2026-12-23T00:30:00Z");
    for (const { instancia, estado } of [armar(cargada(), { ahora: noche }), armar(cargada({}, 30), { ahora: noche })]) {
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(estado.consultas + estado.retornos).toBe(0);
    }
  });

  describe("pasadas las 24 horas de WhatsApp", () => {
    const TEXTO = "¡Hola! Vimos que tu consulta quedó pendiente. ¿Continuamos por este medio?";
    const conPlantilla = (horas: number, cambios = {}) => {
      const base = cargada({ plantilla: { pedida: hace(horas).toISOString(), ...cambios } }, horas + 26);
      return { ...base, mensajes: [...base.mensajes, { direccion: "saliente", texto: TEXTO, at: hace(horas) }] };
    };

    const conLasDos = (cambios = {}) => conPlantilla(8 * 24, { segunda: hace(5 * 24).toISOString(), ...cambios });

    it("le pide la plantilla a Nexo una sola vez, sin escribir por Bitrix", async () => {
      const { instancia, mensajes, estado } = armar(cargada({}, 24));
      expect(await instancia.atenderDecision("N1")).toContain("plantilla pedida");
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect([estado.retornos, estado.enlaces, mensajes.length]).toEqual([1, 0, 0]);
      expect((estado.guardada.mensajes as { texto: string }[]).at(-1)!.texto).toContain("¿Continuamos por este medio?");
    });

    it("no la pide si no está preaprobada, la tiene un vendedor, ya se le mandó el enlace o la solicitud es vieja", async () => {
      const casos = [
        armar(cargada({}, 30), { preaprobada: false }), armar(cargada({}, 30), { responsable: 68579 }), armar(cargada({ enlace: enlace(26) }, 30)),
        armar(cargada({ solicitud: { desde: hace(16 * 24).toISOString() } }, 30)),
      ];
      for (const { instancia, estado } of casos) {
        expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
        expect(estado.retornos).toBe(0);
      }
    });

    it("si Nexo falla o la persona acaba de escribir, lo vuelve a intentar", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const retorno of [new Error("Nexo respondió 502"), "ventana_abierta"]) {
        const { instancia, estado, pases } = armar(cargada({}, 30), { retorno });
        expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
        expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
        expect([estado.retornos, pases.length]).toEqual([2, 0]);
      }
      error.mockRestore();
    });

    it("si Nexo no la puede mandar, o escribió y no se vio, pasa a un vendedor", async () => {
      const imposible = armar(cargada({}, 30), { retorno: "no_corresponde" });
      const perdido = armar(conLasDos());
      perdido.estado.ultimoEsDeLaPersona = true;
      for (const { instancia, pases, estado } of [imposible, perdido]) {
        expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, aVendedor: ["1"] });
        expect(pases).toEqual(["REVISION_DOCUMENTAL", expect.stringContaining("PREAPROBÓ"), "pase 1"]);
        expect(estado.guardada.estado).toBe("derivada");
        expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      }
    });

    it("si el bot no vio lo que escribió, lo contesta como cualquier mensaje, una sola vez", async () => {
      for (const t of [armar(cargada({}, 30), { retorno: "ventana_abierta" }), armar(conPlantilla(5))]) {
        t.estado.ultimoEsDeLaPersona = true;
        t.estado.escribio = "¿Cuánto me dan?";
        vi.mocked(atenderMensaje).mockReset().mockResolvedValue({ tipo: "respondio", texto: "Hola", conversacion: t.estado.guardada } as never);
        await t.instancia.seguirPreaprobadas();
        expect(atenderMensaje).toHaveBeenCalledWith(expect.objectContaining({ texto: "¿Cuánto me dan?", enviado: tarde }), expect.anything());
        expect([t.mensajes, t.estado.enlaces]).toEqual([["Hola"], 0]);
        // El evento de ese mismo mensaje llega después (id 9).
        await t.escribe("¿Cuánto me dan?", {}, "9");
        expect(atenderMensaje).toHaveBeenCalledTimes(1);
      }
    });

    it("si Bitrix cerró el chat y Nexo se lo devuelve, el bot entra y manda el enlace; si lo tiene otro, no lo toca", async () => {
      const devuelto = armar(conPlantilla(5));
      const deOtro = armar(conPlantilla(5));
      const enLaCola = armar(conPlantilla(5));
      deOtro.estado.dueno = 68579;
      enLaCola.estado.dueno = 0;
      for (const { estado, instancia } of [devuelto, deOtro, enLaCola]) {
        Object.assign(estado, { botAdentro: false, ultimoEsDeLaPersona: true, escribio: "Sí, quiero asesoramiento" });
        await instancia.seguirPreaprobadas();
      }
      expect(devuelto.pases).toEqual(["entra 1"]);
      expect(devuelto.mensajes).toEqual([expect.stringContaining(URL_NUEVA)]);
      expect(devuelto.estado.guardada.plantilla).toBeUndefined();
      for (const { pases, mensajes } of [deOtro, enLaCola]) expect([...pases, ...mensajes]).toEqual([]);
    });

    it("si contesta con el cierre marcado y la negociación todavía abierta, recibe el enlace y no se la cierra", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { instancia, estado, escribe, pases, mensajes } = armar(conLasDos());
      estado.fallaElCierre = true;
      await instancia.seguirPreaprobadas();
      error.mockRestore();
      expect(estado.guardada.cierreEnCurso).toBeDefined();
      estado.fallaElCierre = false;
      expect(await escribe("Sí, quiero asesoramiento")).toContain("enlace");
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect([pases, mensajes.length, estado.guardada.cierreEnCurso]).toEqual([[], 1, undefined]);
    });

    it("si en un día Bitrix no la deja cerrar, lo abandona con una nota", async () => {
      const { instancia, estado, pases } = armar({ ...conLasDos(), cierreEnCurso: hace(24).toISOString() });
      estado.fallaElCierre = true;
      await instancia.seguirPreaprobadas();
      expect(pases).toEqual([expect.stringContaining("cerrarla a mano"), "fin 1"]);
      expect(estado.guardada.estado).toBe("derivada");
    });

    it("sin la segunda plantilla no la cierra; si salió tarde, espera sus días", async () => {
      const sinSegunda = armar(conPlantilla(9 * 24), { retorno: new Error("Nexo respondió 502") });
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(await sinSegunda.instancia.seguirPreaprobadas()).toEqual(NADA);
      error.mockRestore();
      sinSegunda.estado.retorno = "enviada";
      expect(await sinSegunda.instancia.seguirPreaprobadas()).toEqual({ ...NADA, plantillas: ["1"] });
      expect(await sinSegunda.instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(sinSegunda.pases).toEqual([]);
    });

    it("si falla el cambio de etapa, retoma el pase con el mismo motivo y no pide otra plantilla", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { instancia, estado, pases } = armar(cargada({}, 30), { retorno: "no_corresponde" });
      estado.fallaLaEtapa = true;
      await instancia.seguirPreaprobadas();
      error.mockRestore();
      estado.fallaLaEtapa = false;
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      await instancia.cerrarSinRespuesta();
      expect(pases).toEqual(["REVISION_DOCUMENTAL", expect.stringContaining("PREAPROBÓ"), "pase 1"]);
      expect([estado.retornos, estado.guardada.estado]).toEqual([1, "derivada"]);
    });

    it("hasta que Nexo confirma que salió vuelve a preguntar; si no salió, pasa a un vendedor", async () => {
      const confirma = armar(cargada({}, 30), { retorno: "pedida" });
      expect(await confirma.instancia.seguirPreaprobadas()).toEqual({ ...NADA, plantillas: ["1"] });
      expect(confirma.estado.guardada.plantilla).toMatchObject({ sinConfirmar: true });
      confirma.estado.retorno = "enviada";
      expect(await confirma.instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(confirma.estado.guardada.plantilla).toEqual({ pedida: tarde.toISOString() });
      expect(await confirma.instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(confirma.estado.retornos).toBe(2);

      const rechazada = armar(conPlantilla(1, { sinConfirmar: true }), { retorno: "no_se_pudo" });
      const nuncaSeSupo = armar(conPlantilla(24, { sinConfirmar: true }), { retorno: "pedida" });
      for (const { instancia, pases } of [rechazada, nuncaSeSupo]) {
        expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, aVendedor: ["1"] });
        expect(pases[1]).toContain("no le pudo mandar la plantilla");
      }
    });

    it("no le escribe a la que alguien ya cerró en Bitrix", async () => {
      const { instancia, estado } = armar(cargada({}, 30));
      estado.etapa = "cerrada";
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(estado.retornos).toBe(0);
    });

    it("si el agente no pudo responder y tampoco se pudo pasar el chat, queda pendiente y se retoma", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { estado, pases, escribe, instancia } = armar(cargada({ estado: "activa", solicitud: undefined }));
      estado.fallaElPase = true;
      vi.mocked(atenderMensaje).mockImplementationOnce(async () => {
        estado.guardada = { ...estado.guardada, estado: "derivada" };
        return { tipo: "respondio", texto: "Una persona te va a contactar.", conversacion: estado.guardada } as never;
      });
      await escribe("hola").catch(() => undefined);
      expect(estado.guardada).toMatchObject({ estado: "activa", paseEnCurso: { anotado: true } });
      estado.fallaElPase = false;
      await instancia.cerrarSinRespuesta();
      error.mockRestore();
      expect(pases.at(-1)).toBe("pase 1");
      expect(estado.guardada).toMatchObject({ estado: "derivada" });
    });

    it("si falla el pase a un vendedor, lo retoma sin repetir la nota ni la etapa", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { instancia, estado, pases } = armar(cargada({}, 30), { retorno: "no_corresponde" });
      estado.fallaElPase = true;
      await instancia.seguirPreaprobadas();
      await instancia.cerrarSinRespuesta();
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(pases).toHaveLength(2);
      estado.fallaElPase = false;
      await instancia.cerrarSinRespuesta();
      error.mockRestore();
      expect(pases.slice(2)).toEqual(["pase 1"]);
      expect(estado.guardada).toMatchObject({ estado: "derivada" });
    });

    it("si el cierre queda a medias lo termina; si escribe antes o mientras se cierra, va a la cola y no recibe el enlace", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const aMedias = async () => {
        const t = armar(conLasDos());
        t.estado.fallaElFin = true;
        expect(await t.instancia.seguirPreaprobadas()).toEqual(NADA);
        t.estado.fallaElFin = false;
        return t;
      };
      const sola = await aMedias();
      expect(await sola.instancia.seguirPreaprobadas()).toEqual({ ...NADA, cerradas: ["1"] });
      expect(sola.pases).toEqual([expect.stringContaining("no contestó"), "fin 1"]);

      const escribe = await aMedias();
      expect(await escribe.escribe("Sí, quiero asesoramiento")).toContain("cola");
      error.mockRestore();
      const mientras = armar(conLasDos());
      mientras.estado.alCerrar = () => { mientras.estado.ultimoEsDeLaPersona = true; };
      await mientras.instancia.seguirPreaprobadas();
      for (const { mensajes, pases, estado } of [escribe, mientras]) {
        expect(mensajes).toEqual([]);
        expect(pases).toContain("cola 1");
        expect(estado.guardada.estado).toBe("derivada");
      }
    });

    it("si no contesta, insiste una vez a los 3 días y a los 8 la cierra, sin pasarla a nadie", async () => {
      const { instancia, estado, pases, mensajes } = armar(conPlantilla(71));
      const pasan = (horas: number) => { estado.ahora = new Date(tarde.getTime() + horas * 3_600_000); };
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      pasan(1);
      expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, plantillas: ["1"] });
      pasan(4 * 24);
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect([estado.retornos, pases.length]).toEqual([1, 0]);
      pasan(5 * 24 + 1);
      expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, cerradas: ["1"] });
      expect(pases).toEqual([expect.stringContaining("no contestó"), "fin 1"]);
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(mensajes).toEqual([]);
    });

    it("al cerrar no mueve la que está en otra etapa ni repite el cierre que quedó a medias", async () => {
      const otra = armar(conLasDos());
      otra.estado.etapa = "oferta";
      await otra.instancia.seguirPreaprobadas();
      expect(otra.pases).toEqual([expect.stringContaining("no la cerró"), "fin 1"]);
      const aMedias = armar(conLasDos());
      aMedias.estado.etapa = "cerrada";
      await aMedias.instancia.seguirPreaprobadas();
      expect(aMedias.pases).toEqual(["fin 1"]);
    });

    it("con «Sí» manda el enlace en el momento, a cualquier hora, y no pasa por el modelo", async () => {
      vi.mocked(atenderMensaje).mockClear();
      const { mensajes, estado, escribe, instancia } = armar(conPlantilla(5));
      estado.ahora = new Date("2026-12-23T01:30:00Z");
      expect(await escribe("Sí, quiero asesoramiento")).toContain("enlace");
      expect(mensajes).toEqual([expect.stringContaining(URL_NUEVA)]);
      expect(estado.guardada.plantilla).toBeUndefined();
      expect((estado.guardada.mensajes as { texto: string }[]).at(-2)!.texto).toBe("Sí, quiero asesoramiento");
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(atenderMensaje).not.toHaveBeenCalled();
    });

    it("con «No, gracias» le cuenta que está preaprobada y le manda el enlace; no la pasa a nadie", async () => {
      const { mensajes, pases, estado, escribe } = armar(conPlantilla(5));
      expect(await escribe("No, gracias")).toContain("enlace");
      expect(mensajes).toEqual([expect.stringMatching(/preaprobado.*prestamo\/nuevo.*Si preferís no seguir/)]);
      expect(pases).toEqual([]);
      expect(estado.guardada).toMatchObject({ estado: "documentacion_cargada", enlace: { url: URL_NUEVA } });
    });

    it("otra respuesta, o la que dejó de estar preaprobada los atiende el modelo", async () => {
      const casos: [ReturnType<typeof armar>, string, object][] = [
        [armar(conPlantilla(5)), "¿Quién es?", {}], [armar(conPlantilla(5), { preaprobada: false }), "Sí", {}],
        [armar(conPlantilla(5)), "Sí", { 1: { id: "1", name: "a.pdf" } }],
        // El modelo ya le contó que está preaprobada: ese «no» no es por la plantilla.
        [armar({ ...conPlantilla(5), mensajes: [...conPlantilla(5).mensajes, { direccion: "entrante", texto: "¿Quién es?", at: hace(1) }, { direccion: "saliente", texto: "Tu préstamo está preaprobado", at: hace(1) }] }), "No, gracias", {}],
      ];
      for (const [{ mensajes, estado, escribe }, texto, archivos] of casos) {
        vi.mocked(atenderMensaje).mockReset().mockResolvedValue({ tipo: "respondio", texto: "Hola", conversacion: estado.guardada } as never);
        await escribe(texto, archivos);
        expect(atenderMensaje).toHaveBeenCalledTimes(1);
        expect(mensajes).toEqual(["Hola"]);
        expect(estado.enlaces).toBe(0);
      }
    });
  });

  it("no toca la que no está preaprobada, la que ya tiene un vendedor, una derivada ni una de prueba", async () => {
    const casos = [
      armar(cargada(), { preaprobada: false }), armar(cargada(), { responsable: 68579 }), armar(cargada({ estado: "derivada" })),
      armar(cargada({ auditoria: [{ at: tarde, tipo: "modo_de_prueba", detalle: {} }] })),
    ];
    for (const { instancia, mensajes, estado } of casos) {
      expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
      expect(mensajes).toEqual([]);
      expect(estado.enlaces).toBe(0);
    }
  });

  it("si falla el envío, lo vuelve a intentar en la revisión siguiente", async () => {
    const { instancia, estado } = armar(cargada(), { fallaElEnvio: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await instancia.seguirPreaprobadas()).toEqual(NADA);
    error.mockRestore();
    estado.fallaElEnvio = false;
    expect(await instancia.seguirPreaprobadas()).toEqual({ ...NADA, enviados: ["1"] });
  });
});
