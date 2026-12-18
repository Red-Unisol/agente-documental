import { describe, expect, it } from "vitest";
import { BotDeBitrix, sigueVigente } from "./bot.js";

// Cambios de negociación en modo asignación: en VENTAS cambian muchas, así que las ajenas se descartan sin
// consultar sus chats.
function bot(responsable: number, guardadas: Record<string, { estado: string; ficha: { negociacionId: string } }> = {}) {
  const consultas: string[] = [];
  const colaboradores = {
    dependencias: { conversaciones: { obtener: async (chatId: string) => guardadas[chatId] } },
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
    const { instancia, consultas } = bot(127363, { "55": { estado: "derivada", ficha: { negociacionId: "800" } } });
    await instancia.atenderCambioDeNegociacion("903");
    expect(consultas).toEqual(["chats 903", "tomar 55"]);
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
// también el caso (Nexo le pasa la negociación). El bot no lo retoma aunque la negociación siga a su nombre.
describe("una persona escribe en el chat del bot", () => {
  function conPersona(modo: "asignacion" | "canal" = "asignacion", guardada?: { estado: string; ficha: { negociacionId: string } }) {
    const llamadas: string[] = [];
    const guardadas: unknown[] = [];
    const colaboradores = {
      cliente: { llamar: async (metodo: string, parametros: { USER_ID?: number }) => { llamadas.push(`${metodo} ${parametros.USER_ID ?? ""}`.trim()); } },
      dependencias: { conversaciones: {
        obtener: async () => guardada,
        guardar: async (conversacion: unknown) => { guardadas.push(conversacion); },
      } },
      crm: {
        asignacion: async () => ({ responsableId: 127363, esDelEmbudo: true }),
        cedidaAUnaPersona: async (chatId: string, negociacionId?: string) => { llamadas.push(`nexo ${chatId} ${negociacionId}`); },
      },
      sesiones: {
        chatsDeNegociacion: async () => ["55"],
        tomarChat: async (chatId: string) => { llamadas.push(`tomar ${chatId}`); return "tomado" as const; },
        soltarChat: async () => undefined,
      },
    };
    const instancia = new BotDeBitrix({ botId: 1, negociacionDePrueba: undefined, modo, usuarioAgente: 127363 }, colaboradores as never);
    const escribe = (usuario: number) => instancia.atenderEvento({
      event: "ONIMBOTMESSAGEADD",
      data: {
        PARAMS: { CHAT_ID: "55", DIALOG_ID: "chat55", FROM_USER_ID: String(usuario), CHAT_ENTITY_DATA_1: "Y|DEAL|903|N|N|7001", MESSAGE: "hola" },
        USER: { IS_CONNECTOR: "N", IS_BOT: "N" },
      },
    });
    return { instancia, llamadas, guardadas, escribe };
  }

  it("le cede el chat, avisa a Nexo para que le pase la negociación y marca la conversación como terminada", async () => {
    const { llamadas, guardadas, escribe } = conPersona("asignacion", { estado: "activa", ficha: { negociacionId: "903" } });
    expect(await escribe(20)).toContain("el agente se retira");
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "nexo 55 903"]);
    expect(guardadas).toEqual([{ estado: "derivada", ficha: { negociacionId: "903" } }]);
  });

  it("después, un cambio de la negociación que sigue a nombre del agente no le saca el chat", async () => {
    const guardada = { estado: "activa", ficha: { negociacionId: "903" } };
    const { instancia, llamadas, guardadas, escribe } = conPersona("asignacion", guardada);
    await escribe(20);
    Object.assign(guardada, guardadas[0]);
    expect(await instancia.atenderCambioDeNegociacion("903")).toContain("no retoma");
    expect(llamadas).not.toContain("tomar 55");
  });

  it("sin conversación guardada igual avisa a Nexo, que es quien le pasa la negociación", async () => {
    const { llamadas, guardadas, escribe } = conPersona("asignacion");
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20", "nexo 55 903"]);
    expect(guardadas).toEqual([]);
  });

  it("no toca una conversación guardada de otra negociación", async () => {
    const { guardadas, escribe } = conPersona("asignacion", { estado: "activa", ficha: { negociacionId: "800" } });
    await escribe(20);
    expect(guardadas).toEqual([]);
  });

  it("un mensaje del propio usuario del agente no avisa a Nexo", async () => {
    const { llamadas, escribe } = conPersona("asignacion");
    await escribe(127363);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 127363"]);
  });

  it("en modo canal (embudo de prueba) sólo cede el chat, como antes", async () => {
    const { llamadas, guardadas, escribe } = conPersona("canal", { estado: "activa", ficha: { negociacionId: "903" } });
    await escribe(20);
    expect(llamadas).toEqual(["imopenlines.bot.session.transfer 20"]);
    expect(guardadas).toEqual([]);
  });
});
