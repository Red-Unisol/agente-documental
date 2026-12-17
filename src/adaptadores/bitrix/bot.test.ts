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
