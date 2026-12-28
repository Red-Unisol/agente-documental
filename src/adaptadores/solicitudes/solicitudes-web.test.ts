import { afterEach, describe, expect, it, vi } from "vitest";
import { type PedidoDeSolicitud, SolicitudesWeb } from "./solicitudes-web.js";

const pedido: PedidoDeSolicitud = {
  negociacionId: "903", vendedorBitrixId: "127363", lineaNexo: "AMEJUCA Premium",
  titular: { nombre: "Mariana", apellido: "Prueba", cuit: "20123456786" }, recibo: { nombre: "recibo.pdf", contenidoBase64: "JVBERi0=" },
};

function servidor(...respuestas: (Response | Error)[]) {
  const fetchFalso = vi.fn(async (_url: URL, _opciones: RequestInit) => {
    const respuesta = respuestas.shift()!;
    if (respuesta instanceof Error) throw respuesta;
    return respuesta;
  });
  vi.stubGlobal("fetch", fetchFalso);
  const esperas: number[] = [];
  return { fetchFalso, esperas, solicitudes: new SolicitudesWeb("https://solicitudes.test", "clave", async (ms) => void esperas.push(ms)) };
}

afterEach(() => vi.unstubAllGlobals());

describe("alta en Solicitudes Web", () => {
  it("manda el pedido con la clave y devuelve la solicitud", async () => {
    const { solicitudes, fetchFalso } = servidor(Response.json({ resultado: "creada", solicitudId: "s-1" }));
    expect(await solicitudes.crear(pedido)).toBe("s-1");
    const [url, opciones] = fetchFalso.mock.calls[0]!;
    expect(String(url)).toBe("https://solicitudes.test/integrations/nexo/v1/solicitudes");
    expect(opciones.headers).toMatchObject({ Authorization: "Bearer clave" });
    expect(JSON.parse(String(opciones.body))).toEqual(pedido);
  });

  it("enviada a Riesgo, o un Solicitudes Web que no informa el envío, es éxito", async () => {
    for (const cuerpo of [{ resultado: "creada", solicitudId: "s-1", enviada: true }, { resultado: "ya_existe", solicitudId: "s-1" }]) {
      const { solicitudes } = servidor(Response.json(cuerpo));
      await expect(solicitudes.crear(pedido)).resolves.toBe("s-1");
    }
  });

  it("reintenta las fallas pasajeras", async () => {
    const { solicitudes, esperas } = servidor(new Error("red"), new Response("", { status: 503 }), Response.json({ resultado: "ya_existe", solicitudId: "s-1" }));
    expect(await solicitudes.crear(pedido)).toBe("s-1");
    expect(esperas).toEqual([10_000, 60_000]);
  });

  it("se rinde después de tres intentos", async () => {
    const { solicitudes, fetchFalso } = servidor(new Error("red"), new Error("red"), new Error("red"));
    await expect(solicitudes.crear(pedido)).rejects.toThrow("no respondió");
    expect(fetchFalso).toHaveBeenCalledTimes(3);
  });

  it.each([
    [() => new Response("", { status: 401 }), "respondió 401"],
    [() => Response.json({ resultado: "no_creada", motivo: "vendedor_sin_mapeo" }), "vendedor_sin_mapeo"],
    [() => Response.json({ resultado: "creada", solicitudId: "s-1", enviada: false, motivoEnvio: "SolicitudReciboSueldoAdjuntoRequiredError" }), "cargada pero no enviada a Riesgo: SolicitudReciboSueldoAdjuntoRequiredError"],
  ])("lo que no se arregla solo no se reintenta", async (respuesta, motivo) => {
    const { solicitudes, fetchFalso } = servidor(respuesta());
    await expect(solicitudes.crear(pedido)).rejects.toThrow(motivo);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });
});

describe("préstamo preaprobado", () => {
  it("está preaprobada sólo con el estado y el cupo", async () => {
    const { solicitudes, fetchFalso } = servidor(
      Response.json({ resultado: "ok", solicitudId: "s-1", estado: "PreAprobada", cupo: true }),
      Response.json({ resultado: "ok", solicitudId: "s-1", estado: "PreAprobada", cupo: false }),
      Response.json({ resultado: "ok", solicitudId: "s-1", estado: "RevisionRiesgo", cupo: true }),
      Response.json({ resultado: "sin_solicitud" }),
    );
    const respuestas = [];
    for (let i = 0; i < 4; i++) respuestas.push(await solicitudes.estaPreaprobada("903"));
    expect(respuestas).toEqual([true, false, false, false]);
    const [url, opciones] = fetchFalso.mock.calls[0]!;
    expect(String(url)).toBe("https://solicitudes.test/integrations/nexo/v1/solicitudes/903/estado");
    expect(opciones).toMatchObject({ method: "GET", headers: { Authorization: "Bearer clave" } });
  });

  it("pide el enlace; si ya no está para elegir, no hay enlace; si falla, lo dice", async () => {
    const venceEn = "2026-12-25T18:00:00.000Z";
    const { solicitudes, fetchFalso } = servidor(
      Response.json({ resultado: "ok", url: "https://web.test/prestamo/abc", venceEn }), Response.json({ resultado: "no_preaprobada" }), new Response("", { status: 503 }),
    );
    expect(await solicitudes.pedirEnlace("903")).toEqual({ url: "https://web.test/prestamo/abc", venceEn });
    expect(fetchFalso.mock.calls[0]![1].method).toBe("POST");
    expect(await solicitudes.pedirEnlace("903")).toBeUndefined();
    await expect(solicitudes.pedirEnlace("903")).rejects.toThrow("503");
  });
});

describe("solicitud ya creada", () => {
  it("lee la devolución de Riesgo", async () => {
    const revision = { id: "r-1", comentario: "Recibo", desde: "RevisionRiesgo", vez: 1 };
    const { solicitudes } = servidor(Response.json({ resultado: "ok", estado: "Revisar", cupo: false, revision }), Response.json({ resultado: "sin_solicitud" }));
    expect(await solicitudes.estado("903")).toEqual({ estado: "Revisar", revision });
    expect(await solicitudes.estado("903")).toBeUndefined();
  });

  it("manda la corrección con la forma que espera Solicitudes Web", async () => {
    const { solicitudes, fetchFalso } = servidor(Response.json({ resultado: "reenviada" }), new Response("{}", { status: 400 }), new Response("", { status: 503 }));
    const correccion = { revisionId: "r-1", documentos: [{ tipo: "dni" as const, archivo: { id: "a", nombre: "dni.png", tipoMime: "image/png", bytes: new Uint8Array([1, 2]) } }], email: "a@b.com", montoRecibo: 10 };
    expect(await solicitudes.corregir("903", correccion)).toEqual({ resultado: "reenviada" });
    expect(JSON.parse(String(fetchFalso.mock.calls[0]![1].body))).toEqual({ revisionId: "r-1", documentos: [{ tipo: "dni", nombre: "dni.png", contenidoBase64: "AQI=" }], titular: { email: "a@b.com" }, montoRecibo: 10 });
    expect(await solicitudes.corregir("903", correccion)).toMatchObject({ resultado: "no_se_pudo" });
    await expect(solicitudes.corregir("903", correccion)).rejects.toThrow("503");
  });

  it("desestima, o dice en qué estado está", async () => {
    const { solicitudes } = servidor(Response.json({ resultado: "desestimada" }), Response.json({ resultado: "no_corresponde", estado: "Confirmada" }));
    expect(await solicitudes.desestimar("903")).toEqual({ resultado: "desestimada" });
    expect(await solicitudes.desestimar("903")).toEqual({ resultado: "no_se_pudo", motivo: "está en Confirmada" });
  });
});

describe("localidad", () => {
  it("la busca por nombre y provincia, y de las parecidas devuelve los nombres", async () => {
    const { solicitudes, fetchFalso } = servidor(
      Response.json({ resultado: "encontrada", localidad: { id: "4", nombre: "BELEN CATAMARCA", provincia: "CATAMARCA" } }),
      Response.json({ resultado: "parecidas", opciones: [{ id: "6", nombre: "ANDALGALA " }] }),
      Response.json({ resultado: "ninguna" }),
      new Response("", { status: 404 }),
    );
    expect(await solicitudes.buscarLocalidad("Belén", "Catamarca")).toEqual({ resultado: "encontrada", localidad: { id: "4", nombre: "BELEN CATAMARCA" } });
    expect(String(fetchFalso.mock.calls[0]![0])).toBe("https://solicitudes.test/integrations/nexo/v1/localidades?texto=Bel%C3%A9n&provincia=Catamarca");
    expect(await solicitudes.buscarLocalidad("andagala", "")).toEqual({ resultado: "parecidas", opciones: ["ANDALGALA"] });
    expect(await solicitudes.buscarLocalidad("x", "")).toEqual({ resultado: "ninguna" });
    await expect(solicitudes.buscarLocalidad("x", "")).rejects.toThrow("404");
  });
});
