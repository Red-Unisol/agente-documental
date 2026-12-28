import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { claveDeAvisos, RUTA_DE_AVISOS } from "../solicitudes/avisos.js";
import { crearServidorDeEventos } from "./servidor-eventos.js";

const CLAVE = claveDeAvisos("token-de-prueba-de-solicitudes-web");

async function conServidor(clave: string | undefined, probar: (pedir: (cuerpo: string, firma: string, metodo?: string) => Promise<number>, atendidas: string[]) => Promise<void>) {
  const atendidas: string[] = [];
  const bot = { atenderDecision: async (id: string) => { atendidas.push(id); return "ok"; }, atenderEvento: async () => { atendidas.push("evento de Bitrix"); return ""; } };
  const servidor = crearServidorDeEventos(bot as never, { registrar: () => undefined, claveDeAvisos: clave }).listen(0, "127.0.0.1");
  await once(servidor, "listening");
  const { port } = servidor.address() as AddressInfo;
  try {
    await probar(async (cuerpo, firma, method = "POST") => (await fetch(`http://127.0.0.1:${port}${RUTA_DE_AVISOS}`, { method, headers: { "X-Aviso-Firma": firma }, ...(method === "POST" && { body: cuerpo }) })).status, atendidas);
  } finally {
    servidor.close();
  }
}
const aviso = (at = new Date(), negociacionId = "4321") => JSON.stringify({ negociacionId, at: at.toISOString() });
const firmar = (cuerpo: string, clave = CLAVE) => createHmac("sha256", clave).update(cuerpo).digest("hex");

describe("avisos de Solicitudes Web", () => {
  it("con la firma correcta atiende esa negociación", async () => {
    await conServidor(CLAVE, async (pedir, atendidas) => {
      const cuerpo = aviso();
      expect(await pedir(cuerpo, firmar(cuerpo))).toBe(202);
      expect(atendidas).toEqual(["4321"]);
    });
  });

  it("rechaza otra firma, un cuerpo cambiado, uno viejo o mal formado", async () => {
    await conServidor(CLAVE, async (pedir, atendidas) => {
      const cuerpo = aviso();
      const viejo = aviso(new Date(Date.now() - 6 * 60 * 1000));
      const raro = aviso(new Date(), "12; borrar");
      expect(await pedir(cuerpo, firmar(cuerpo, "otra"))).toBe(401);
      expect(await pedir(cuerpo, "nada")).toBe(401);
      expect(await pedir(aviso(new Date(), "9"), firmar(cuerpo))).toBe(401);
      expect(await pedir(viejo, firmar(viejo))).toBe(401);
      expect(await pedir(raro, firmar(raro))).toBe(401);
      expect(await pedir("{", firmar("{"))).toBe(401);
      expect(atendidas).toEqual([]);
    });
  });

  it("corta un cuerpo de más de 4 KB, aunque venga firmado", async () => {
    await conServidor(CLAVE, async (pedir, atendidas) => {
      const largo = " ".repeat(4097) + aviso();
      expect(await pedir(largo, firmar(largo))).toBe(413);
      // Con un cuerpo enorme puede cortar la conexión antes de que termine de mandarlo.
      expect([413, "cortado"]).toContain(await pedir("x".repeat(20_000_000), "").catch(() => "cortado"));
      const cuerpo = aviso();
      expect(await pedir(cuerpo, firmar(cuerpo))).toBe(202);
      expect(atendidas).toEqual(["4321"]);
    });
  });

  it("sin Solicitudes Web configurado o con otro método, la ruta no existe", async () => {
    const cuerpo = aviso();
    await conServidor(undefined, async (pedir, atendidas) => {
      expect(await pedir(cuerpo, firmar(cuerpo))).toBe(404);
      expect(atendidas).toEqual([]);
    });
    await conServidor(CLAVE, async (pedir) => expect(await pedir("", "", "GET")).toBe(404));
  });
});
