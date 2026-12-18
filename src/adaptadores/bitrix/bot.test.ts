import { describe, expect, it, vi } from "vitest";
import type { ListaBlanca } from "./politica-de-atencion.js";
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
