import { afterEach, describe, expect, it, vi } from "vitest";
import { ClienteBitrix, nombreEnLaCabecera } from "./cliente-rest.js";

describe("nombre del archivo en la cabecera de descarga", () => {
  it("toma el nombre simple o el codificado", () => {
    expect(nombreEnLaCabecera('attachment; filename="recibo octubre.pdf"')).toBe("recibo octubre.pdf");
    expect(nombreEnLaCabecera("attachment; filename=recibo.pdf")).toBe("recibo.pdf");
    expect(nombreEnLaCabecera("attachment; filename=\"viejo.pdf\"; filename*=utf-8''haberes%20a%C3%B1o.pdf")).toBe("haberes año.pdf");
  });

  it("sin cabecera o sin nombre, no inventa uno", () => {
    expect(nombreEnLaCabecera(null)).toBeUndefined();
    expect(nombreEnLaCabecera("inline")).toBeUndefined();
  });
});

describe("descarga de un archivo cargado en el CRM", () => {
  const tokens = {
    leer: async () => ({ dominio: "portal.bitrix24.es", accessToken: "token-de-prueba", refreshToken: "r", expiraAt: new Date(Date.now() + 3_600_000).toISOString() }),
    guardar: async () => undefined,
  };
  const cliente = new ClienteBitrix(tokens as never, undefined);
  const ruta = "/bitrix/components/bitrix/crm.deal.show/show_file.php?auth=&ownerId=1&fieldName=UF&dynamic=Y&fileId=77";

  afterEach(() => vi.unstubAllGlobals());

  it("pide la ruta al portal con el token de la aplicación", async () => {
    const pedidos: string[] = [];
    vi.stubGlobal("fetch", async (enlace: URL) => {
      pedidos.push(String(enlace));
      return new Response(new Uint8Array([37, 80, 68, 70]), { headers: { "content-type": "application/pdf; charset=binary", "content-disposition": 'attachment; filename="recibo.pdf"' } });
    });
    expect(await cliente.descargarDelCrm(ruta)).toEqual({ bytes: new Uint8Array([37, 80, 68, 70]), tipoMime: "application/pdf", nombre: "recibo.pdf" });
    expect(pedidos).toEqual(["https://portal.bitrix24.es/bitrix/components/bitrix/crm.deal.show/show_file.php?auth=token-de-prueba&ownerId=1&fieldName=UF&dynamic=Y&fileId=77"]);
  });

  it("si Bitrix contesta la página de ingreso en vez del archivo, falla", async () => {
    vi.stubGlobal("fetch", async () => new Response("<!DOCTYPE html>", { headers: { "content-type": "text/html; charset=UTF-8" } }));
    await expect(cliente.descargarDelCrm(ruta)).rejects.toThrow("HTTP 200 text/html");
  });

  it("no manda el token a un enlace que no es del portal", async () => {
    const fetchEspia = vi.fn();
    vi.stubGlobal("fetch", fetchEspia);
    await expect(cliente.descargarDelCrm("https://otro-sitio.example/archivo.pdf")).rejects.toThrow("no es del portal");
    expect(fetchEspia).not.toHaveBeenCalled();
  });
});

describe("descarga de un archivo del chat", () => {
  const tokens = {
    leer: async () => ({ dominio: "portal.bitrix24.es", accessToken: "token-de-la-app", refreshToken: "r", expiraAt: new Date(Date.now() + 3_600_000).toISOString() }),
    guardar: async () => undefined,
  };
  const cliente = new ClienteBitrix(tokens as never, undefined);
  const PDF = [37, 80, 68, 70];
  const delEvento = { dominio: "portal.bitrix24.es", accessToken: "token-del-evento" };

  // Contesta por REST lo que diga `rest` y sirve el PDF en los enlaces de descarga.
  function bitrix(rest: Record<string, unknown>, descarga = () => new Response(new Uint8Array(PDF), { headers: { "content-type": "application/pdf" } })) {
    const pedidos: { metodo: string; cuerpo: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (enlace: string, opciones?: { body: string }) => {
      const metodo = String(enlace).split("/rest/")[1];
      if (!metodo) return descarga();
      pedidos.push({ metodo, cuerpo: JSON.parse(opciones!.body) });
      return Response.json(rest[metodo]);
    });
    return pedidos;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lo baja como el bot, sin usar el token del evento", async () => {
    const pedidos = bitrix({ "imbot.v2.File.download": { result: { downloadUrl: "https://portal.bitrix24.es/descarga?clave=x" } } });
    expect(await cliente.descargarArchivo(7, "527003", delEvento)).toEqual(new Uint8Array(PDF));
    expect(pedidos).toEqual([{ metodo: "imbot.v2.File.download", cuerpo: { botId: 7, fileId: 527003, auth: "token-de-la-app" } }]);
  });

  it("si el bot no puede, prueba con el token del evento", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const pedidos = bitrix({ "imbot.v2.File.download": { error: "FILE_ACCESS_ERROR" }, "disk.file.get": { result: { DOWNLOAD_URL: "https://portal.bitrix24.es/descarga?clave=x" } } });
    expect(await cliente.descargarArchivo(7, "527003", delEvento)).toEqual(new Uint8Array(PDF));
    expect(pedidos[1]).toEqual({ metodo: "disk.file.get", cuerpo: { id: "527003", auth: "token-del-evento" } });
  });

  it("si no se puede bajar falla, sin mostrar el enlace", async () => {
    bitrix({ "imbot.v2.File.download": { result: { downloadUrl: "https://portal.bitrix24.es/descarga?clave=x" } } }, () => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expect(cliente.descargarArchivo(7, "527003")).rejects.toThrow(/^Bitrix descarga del archivo 527003: HTTP 200 text\/html$/);
  });
});
