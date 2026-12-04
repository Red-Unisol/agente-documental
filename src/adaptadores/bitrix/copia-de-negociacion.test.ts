import { describe, expect, it } from "vitest";
import { CopiaDeNegociacion, camposDeLaCopia, etapaEquivalente, mensajesDelHistorial, nombreParaElRecibo, pareceUnPedidoDePrueba, pedidoDePrueba, pedidoDePruebaRechazado, rutaDelArchivo } from "./copia-de-negociacion.js";
import { mapeoDelEmbudoDePrueba } from "./mapeo.js";

const mapeo = mapeoDelEmbudoDePrueba(7);
const etapas = new Set(["C19:UC_53P7WJ", "C19:EXECUTING", "C19:5"]);

describe("pedido de prueba con una negociación real", () => {
  const enlace = "https://portal.bitrix24.es/crm/deal/details/45678/";

  it("vale con el enlace de la negociación y la clave como palabra suelta", () => {
    expect(pedidoDePrueba(`probar ${enlace} clave-123`, "clave-123")).toEqual({ negociacionId: "45678" });
    expect(pedidoDePrueba(`clave-123\n${enlace}?IFRAME=Y`, "clave-123")).toEqual({ negociacionId: "45678" });
  });

  it("sin clave configurada el modo está apagado", () => {
    expect(pedidoDePrueba(`probar ${enlace} clave-123`, undefined)).toBeUndefined();
    expect(pedidoDePrueba(`probar ${enlace}`, "")).toBeUndefined();
  });

  it("no vale sin la clave, con otra clave o con la clave metida en el enlace", () => {
    expect(pedidoDePrueba(`probar ${enlace}`, "clave-123")).toBeUndefined();
    expect(pedidoDePrueba(`probar ${enlace} clave-124`, "clave-123")).toBeUndefined();
    expect(pedidoDePrueba(`${enlace}?x=clave-123`, "clave-123")).toBeUndefined();
    expect(pedidoDePrueba("https://portal.bitrix24.es/crm/deal/details/45678/?45678", "45678")).toBeUndefined();
  });

  it("un mensaje con la clave pero sin enlace es un mensaje común", () => {
    expect(pedidoDePrueba("hola clave-123", "clave-123")).toBeUndefined();
  });

  it("un pedido con otra clave o sin clave se rechaza, y dice por qué para el registro", () => {
    expect(pedidoDePruebaRechazado(`probar ${enlace} clave-124`, "clave-123")).toBe("clave incorrecta");
    expect(pedidoDePruebaRechazado(`Probar ${enlace} clave-123 con-recibo-extra`, "clave-999")).toBe("clave incorrecta");
    expect(pedidoDePruebaRechazado(`probar ${enlace}`, "clave-123")).toBe("clave incorrecta");
    expect(pedidoDePruebaRechazado(`probar ${enlace} clave-123`, undefined)).toBe("modo apagado");
  });

  it("un pedido que vale no se rechaza", () => {
    expect(pedidoDePruebaRechazado(`probar ${enlace} clave-123`, "clave-123")).toBeUndefined();
  });

  it("lo que escribe un socio no se toma por un pedido de prueba", () => {
    for (const texto of ["hola", "quiero probar con otro recibo", "probar", `mirá ${enlace}`, "probar https://portal.bitrix24.es/online/pruebaagente"]) {
      expect(pareceUnPedidoDePrueba(texto)).toBe(false);
      expect(pedidoDePruebaRechazado(texto, "clave-123")).toBeUndefined();
      expect(pedidoDePruebaRechazado(texto, undefined)).toBeUndefined();
    }
  });
});

describe("campos que se lleva la copia", () => {
  const original = {
    ID: "45678",
    CATEGORY_ID: "1",
    STAGE_ID: "C1:EXECUTING",
    CONTACT_ID: "99",
    ASSIGNED_BY_ID: "321",
    OPPORTUNITY: "850000.00",
    CURRENCY_ID: "ARS",
    [mapeo.campos.cuil]: 20123456789,
    [mapeo.campos.provincia]: "55",
    [mapeo.campos.dni]: "",
    [mapeo.campos.recibo]: [{ id: 1 }],
    UF_CRM_6A34379BDE41B: "2",
    UF_CRM_6602D534A38CF: false,
    UF_CRM_BCRA_RAW: "situación 4",
    UF_CRM_TELEFONO: "+5493510000000",
  };

  it("copia la ficha y los datos para el socio que tienen valor, en la etapa equivalente del embudo de prueba", () => {
    expect(camposDeLaCopia(original, mapeo, etapas)).toEqual({
      CATEGORY_ID: 19,
      STAGE_ID: "C19:EXECUTING",
      OPPORTUNITY: "850000.00",
      CURRENCY_ID: "ARS",
      [mapeo.campos.cuil]: 20123456789,
      [mapeo.campos.provincia]: "55",
      UF_CRM_6A34379BDE41B: "2",
    });
  });

  it("no se lleva el recibo, el contacto, el responsable ni campos que no están en el mapeo", () => {
    const campos = camposDeLaCopia(original, mapeo, etapas);
    for (const ausente of [mapeo.campos.recibo, "CONTACT_ID", "ASSIGNED_BY_ID", "UF_CRM_BCRA_RAW", "UF_CRM_TELEFONO", "ID"]) expect(campos).not.toHaveProperty(ausente);
  });

  it("si el embudo de prueba no tiene la etapa, arranca en DOCUMENTACIÓN", () => {
    expect(etapaEquivalente("C1:ETAPA_NUEVA", mapeo, etapas)).toBe(mapeo.etapas.DOCUMENTACION);
    expect(etapaEquivalente("C1:5", mapeo, etapas)).toBe("C19:5");
    expect(etapaEquivalente("", mapeo, etapas)).toBe(mapeo.etapas.DOCUMENTACION);
  });
});

describe("recibo de la negociación original", () => {
  const ruta = "/bitrix/components/bitrix/crm.deal.show/show_file.php?auth=&ownerId=45678&fieldName=UF&dynamic=Y&fileId=77";
  const original = { ID: "45678", CATEGORY_ID: "1", STAGE_ID: "C1:EXECUTING", CONTACT_ID: null, [mapeo.campos.recibo]: { id: 77, showUrl: "/ver", downloadUrl: ruta } };

  // Bitrix de mentira: contesta lo mínimo para armar una copia y anota lo que se le pide.
  function bitrixDeMentira(negociacion: Record<string, unknown>, descarga: () => Promise<{ bytes: Uint8Array; tipoMime: string; nombre?: string }>) {
    const llamadas: { metodo: string; parametros: Record<string, unknown> }[] = [];
    const descargas: string[] = [];
    const respuestas: Record<string, unknown> = {
      "crm.deal.get": negociacion,
      "crm.status.list": [{ STATUS_ID: "C19:EXECUTING", NAME: "OFERTA" }],
      "imopenlines.crm.chat.get": [],
      "crm.contact.add": 500,
      "crm.deal.add": 900,
      "crm.deal.update": true,
    };
    const cliente = {
      llamar: async (metodo: string, parametros: Record<string, unknown> = {}) => {
        llamadas.push({ metodo, parametros });
        return respuestas[metodo];
      },
      descargarDelCrm: async (pedida: string) => {
        descargas.push(pedida);
        return descarga();
      },
    };
    return { copias: new CopiaDeNegociacion(cliente as never, mapeo, 7), llamadas, descargas };
  }

  it("encuentra la ruta de descarga en un campo simple o múltiple, y no inventa una si el campo está vacío", () => {
    expect(rutaDelArchivo({ id: 77, downloadUrl: ruta })).toBe(ruta);
    expect(rutaDelArchivo([{ id: 77, downloadUrl: ruta }, { id: 78, downloadUrl: "/otra" }])).toBe(ruta);
    for (const vacio of [undefined, null, "", false, [], {}, { id: 77 }, "77"]) expect(rutaDelArchivo(vacio)).toBeUndefined();
  });

  it("si Bitrix no dice el nombre del archivo, le pone uno según el tipo", () => {
    expect(nombreParaElRecibo("haberes octubre.pdf", "application/pdf")).toBe("haberes octubre.pdf");
    expect(nombreParaElRecibo(undefined, "application/pdf")).toBe("recibo.pdf");
    expect(nombreParaElRecibo(undefined, "image/jpeg")).toBe("recibo.jpg");
    expect(nombreParaElRecibo(undefined, "application/octet-stream")).toBe("recibo.bin");
  });

  it("baja el recibo de la original y lo sube a la copia, sin escribir en la original", async () => {
    const { copias, llamadas, descargas } = bitrixDeMentira(original, async () => ({ bytes: new Uint8Array([37, 80, 68, 70]), tipoMime: "application/pdf" }));
    const copia = await copias.copiar("45678");
    expect(copia).toMatchObject({ negociacionId: "900", esCopia: true, etapa: "OFERTA", recibo: { estado: "copiado" } });
    expect(descargas).toEqual([ruta]);
    const escrituras = llamadas.filter((llamada) => /\.(add|update|delete)$/.test(llamada.metodo));
    expect(escrituras.map((llamada) => llamada.metodo)).toEqual(["crm.contact.add", "crm.deal.add", "crm.deal.update"]);
    expect(escrituras[2]?.parametros).toEqual({ id: "900", fields: { [mapeo.campos.recibo]: { fileData: ["recibo.pdf", "JVBERg=="] } } });
  });

  it("si la original no tiene recibo, no intenta bajar nada", async () => {
    const { copias, llamadas, descargas } = bitrixDeMentira({ ...original, [mapeo.campos.recibo]: false }, async () => ({ bytes: new Uint8Array(), tipoMime: "application/pdf" }));
    expect((await copias.copiar("45678")).recibo).toEqual({ estado: "sin recibo" });
    expect(descargas).toEqual([]);
    expect(llamadas.some((llamada) => llamada.metodo === "crm.deal.update")).toBe(false);
  });

  it("si el recibo no se puede bajar, la copia se arma igual y avisa por qué", async () => {
    const { copias, llamadas } = bitrixDeMentira(original, async () => {
      throw new Error("Bitrix descarga del CRM: HTTP 200 text/html");
    });
    const copia = await copias.copiar("45678");
    expect(copia).toMatchObject({ negociacionId: "900", recibo: { estado: "no se pudo copiar", detalle: "Bitrix descarga del CRM: HTTP 200 text/html" } });
    expect(llamadas.some((llamada) => llamada.metodo === "crm.deal.update")).toBe(false);
  });

  it("una negociación que ya es del embudo de prueba se usa tal cual, sin tocar su recibo", async () => {
    const { copias, llamadas, descargas } = bitrixDeMentira({ ...original, CATEGORY_ID: "19", STAGE_ID: "C19:EXECUTING" }, async () => ({ bytes: new Uint8Array(), tipoMime: "application/pdf" }));
    const copia = await copias.copiar("45678");
    expect(copia).toMatchObject({ negociacionId: "45678", esCopia: false });
    expect(copia.recibo).toBeUndefined();
    expect(descargas).toEqual([]);
    expect(llamadas.some((llamada) => /\.(add|update)$/.test(llamada.metodo))).toBe(false);
  });
});

describe("conversación anterior de la negociación", () => {
  it("el socio es quien entra por un conector; el resto habla por Red Unisol; los avisos del sistema no van", () => {
    const mensajes = mensajesDelHistorial({
      users: { "10": { connector: true }, "20": { connector: false } },
      message: {
        "3": { id: 3, senderid: 20, date: "2026-11-10T10:02:00-03:00", text: "Hola, necesitamos tu recibo" },
        "1": { id: 1, senderid: 0, date: "2026-11-10T10:00:00-03:00", text: "Se abrió la conversación" },
        "2": { id: 2, senderid: 10, date: "2026-11-10T10:01:00-03:00", text: " Hola " },
        "4": { id: 4, senderid: 10, date: "2026-11-10T10:03:00-03:00", text: "", params: { fileId: [77] } },
        "5": { id: 5, senderid: 10, date: "2026-11-10T10:04:00-03:00", text: "" },
      },
    });
    expect(mensajes.map((m) => [m.direccion, m.texto])).toEqual([
      ["entrante", "Hola"],
      ["saliente", "Hola, necesitamos tu recibo"],
      ["entrante", "(archivo enviado en la conversación original; no se copió)"],
    ]);
  });

  it("trae sólo los últimos 40 mensajes", () => {
    const message = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [String(i + 1), { id: i + 1, senderid: 10, date: "2026-11-10T10:00:00-03:00", text: `mensaje ${i + 1}` }]));
    const mensajes = mensajesDelHistorial({ users: { "10": { connector: true } }, message });
    expect(mensajes).toHaveLength(40);
    expect(mensajes[0]?.texto).toBe("mensaje 16");
  });

  it("un historial vacío no rompe", () => {
    expect(mensajesDelHistorial({})).toEqual([]);
  });
});
