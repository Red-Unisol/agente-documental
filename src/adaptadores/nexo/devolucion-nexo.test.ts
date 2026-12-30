import { afterEach, describe, expect, it, vi } from "vitest";
import { DevolucionANexo } from "./devolucion-nexo.js";

const nexo = new DevolucionANexo("http://nexo/api/agente-vendedor/devoluciones", "clave-de-dieciseis");

function responder(cuerpo: unknown, status = 200) {
  const fetch = vi.fn(async (_url: string, _opciones: RequestInit) => new Response(JSON.stringify(cuerpo), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("devolución a Nexo", () => {
  it("manda la negociación y el resultado con el token", async () => {
    const fetch = responder({ tipo: "recibida", gestion: 42 }, 202);
    expect(await nexo.devolver("903", "documentacion_ok")).toBe("recibida");
    const [url, opciones] = fetch.mock.calls[0]!;
    expect(url).toBe("http://nexo/api/agente-vendedor/devoluciones");
    expect(JSON.parse(String(opciones.body))).toEqual({ negociacion: 903, resultado: "documentacion_ok" });
    expect(new Headers(opciones.headers).get("Authorization")).toBe("Bearer clave-de-dieciseis");
  });

  it("avisa cuando Nexo no le había dado la negociación al agente", async () => {
    responder({ tipo: "no_corresponde" });
    expect(await nexo.devolver("903", "derivada")).toBe("no_corresponde");
  });

  it("pide la plantilla de retorno en la ruta de al lado, con el mismo token", async () => {
    const fetch = responder({ tipo: "pedida" });
    expect(await nexo.pedirRetorno("903")).toBe("pedida");
    const [url, opciones] = fetch.mock.calls[0]!;
    expect(url).toBe("http://nexo/api/agente-vendedor/retorno");
    expect(JSON.parse(String(opciones.body))).toEqual({ negociacion: 903 });
    expect(new Headers(opciones.headers).get("Authorization")).toBe("Bearer clave-de-dieciseis");
    responder({}, 404);
    await expect(nexo.pedirRetorno("903")).rejects.toThrow("404");
  });

  it("un error o una respuesta desconocida no se toma como válida", async () => {
    responder({ code: "unauthorized" }, 401);
    await expect(nexo.devolver("903", "derivada")).rejects.toThrow("401");
    responder({ tipo: "otra cosa" });
    await expect(nexo.devolver("903", "derivada")).rejects.toThrow();
  });
});
