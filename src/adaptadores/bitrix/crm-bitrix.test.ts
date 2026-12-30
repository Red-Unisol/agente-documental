import { describe, expect, it, vi } from "vitest";
import type { DevolucionANexo, ResultadoDeDevolucion } from "../nexo/devolucion-nexo.js";
import type { ClienteBitrix } from "./cliente-rest.js";
import { CrmBitrix } from "./crm-bitrix.js";
import { mapeoDeVentas, mapeoDelEmbudoDePrueba } from "./mapeo.js";

const mapeo = mapeoDelEmbudoDePrueba(7);

function crmConNegociacionEn(etapa: string) {
  const llamadas: { metodo: string; parametros: Record<string, unknown> }[] = [];
  const cliente = {
    async llamar(metodo: string, parametros: Record<string, unknown> = {}) {
      llamadas.push({ metodo, parametros });
      return metodo === "crm.deal.get" ? { STAGE_ID: etapa } : 1;
    },
  } as unknown as ClienteBitrix;
  const escrituras = () => llamadas.filter((llamada) => llamada.metodo !== "crm.deal.get");
  return { crm: new CrmBitrix(cliente, mapeo), escrituras };
}

it("cierra sin respuesta: etapa de cierre con «Otro motivo» y el motivo real en la nota", async () => {
  const { crm, escrituras } = crmConNegociacionEn(mapeo.etapas.DOCUMENTACION);
  await crm.cerrarSinRespuesta("10");
  expect(escrituras()[0]).toEqual({ metodo: "crm.deal.update", parametros: { id: "10", fields: { STAGE_ID: "C19:LOSE", UF_CRM_1783371254931: "4143" } } });
  expect(JSON.stringify(escrituras()[1])).toContain("8 días desde su último mensaje");
});

describe("mover de etapa", () => {
  it("dentro de las etapas de documentación, mueve la negociación y anota el motivo", async () => {
    const { crm, escrituras } = crmConNegociacionEn(mapeo.etapas.DOCUMENTACION);
    await crm.moverEtapa("10", "DOCU_RECIBIDA", "Recibo verificado y guardado (recibo.pdf).");
    expect(escrituras()).toEqual([
      { metodo: "crm.deal.update", parametros: { id: "10", fields: { STAGE_ID: mapeo.etapas.DOCU_RECIBIDA } } },
      { metodo: "crm.timeline.comment.add", parametros: { fields: { ENTITY_ID: 10, ENTITY_TYPE: "deal", COMMENT: "Agente documental: pasa a DOCU RECIBIDA. Recibo verificado y guardado (recibo.pdf)." } } },
    ]);
  });

  it.each(["C19:NEW", "C19:EXECUTING", "C19:WON", "C19:5", ""])("si la negociación está en otra etapa (%s), no la mueve: sólo deja la nota", async (etapa) => {
    const { crm, escrituras } = crmConNegociacionEn(etapa);
    await crm.moverEtapa("10", "DOCU_RECIBIDA", "Recibo verificado y guardado (recibo.pdf).");
    expect(escrituras().map((llamada) => llamada.metodo)).toEqual(["crm.timeline.comment.add"]);
    expect(JSON.stringify(escrituras())).toContain("no se movió de etapa");
  });

  it("una derivación desde otra etapa no la mueve ni agrega notas de más", async () => {
    const { crm, escrituras } = crmConNegociacionEn("C19:5");
    await crm.moverEtapa("10", "REVISION_DOCUMENTAL");
    expect(escrituras()).toEqual([]);
  });
});

function crmDeVentas(respuestaDeNexo: "recibida" | "no_corresponde" | Error = "recibida", { falla }: { falla?: string } = {}) {
  const llamadas: { metodo: string; parametros: Record<string, unknown> }[] = [];
  const devueltas: [string, ResultadoDeDevolucion][] = [];
  const cliente = {
    async llamar(metodo: string, parametros: Record<string, unknown> = {}) {
      llamadas.push({ metodo, parametros });
      if (metodo === falla) throw new Error("Bitrix respondió 503");
      return 1;
    },
  } as unknown as ClienteBitrix;
  const nexo = {
    async devolver(negociacionId: string, resultado: ResultadoDeDevolucion) {
      devueltas.push([negociacionId, resultado]);
      if (respuestaDeNexo instanceof Error) throw respuestaDeNexo;
      return respuestaDeNexo;
    },
  } as DevolucionANexo;
  const crm = new CrmBitrix(cliente, mapeoDeVentas(), nexo);
  crm.vincularChat("55", "903");
  return { crm, devueltas, metodos: () => llamadas.map((llamada) => llamada.metodo) };
}

describe("la solicitud del recibo aceptado", () => {
  const recibo = { id: "a1", nombre: "recibo.pdf", tipoMime: "application/pdf", bytes: new TextEncoder().encode("%PDF-") };

  function crmConSolicitudes({ contacto = { NAME: "Mariana", LAST_NAME: "Prueba", BIRTHDATE: "1980-05-04T03:00:00+03:00" }, falla = false }: { contacto?: Record<string, unknown>; falla?: boolean } = {}) {
    const pasos: string[] = [];
    const cliente = {
      async llamar(metodo: string, parametros?: { fields?: { COMMENT?: string } }) {
        if (metodo === "crm.timeline.comment.add") pasos.push(`comentario: ${parametros?.fields?.COMMENT ?? ""}`);
        if (metodo === "crm.deal.get") return { CONTACT_ID: "20", UF_CRM_659EBB0445E8E: "Haberes Premium", UF_CRM_64FF4F9B5C195: "20123456786.00" };
        return metodo === "crm.contact.get" ? contacto : 1;
      },
    } as unknown as ClienteBitrix;
    const nexo = { async devolver(_: string, resultado: string) { pasos.push(resultado); return "recibida"; } } as unknown as DevolucionANexo;
    const crear = vi.fn(async (_pedido: unknown) => {
      pasos.push("solicitud");
      if (falla) throw new Error("no respondió");
      return "s-1";
    });
    const crm = new CrmBitrix(cliente, mapeoDeVentas(), nexo, { web: { crear }, usuario: 127363 });
    crm.vincularChat("55", "903");
    crm.esperaAntesDelRescateMs = 0;
    return { crm, crear, pasos };
  }

  it("se crea en cuanto el agente tiene los datos, sin pasar el chat a nadie", async () => {
    const { crm, crear, pasos } = crmConSolicitudes();
    await crm.crearSolicitud("903", { recibo, datos: {} });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect(pasos).toEqual(["solicitud"]);
    expect(crear.mock.calls[0]![0]).toEqual({
      negociacionId: "903", vendedorBitrixId: "127363", lineaNexo: "Haberes Premium",
      titular: { nombre: "Mariana", apellido: "Prueba", cuit: "20123456786", fechaNacimiento: "1980-05-04" },
      recibo: { nombre: "recibo.pdf", contenidoBase64: "JVBERi0=" },
    });
  });

  it("si falla, no lanza: lo anota en la negociación y el chat pasa a un vendedor", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { crm, pasos } = crmConSolicitudes({ falla: true });
    await expect(crm.crearSolicitud("903", { recibo, datos: {}, chatId: "55" })).resolves.toBeUndefined();
    await vi.waitFor(() => expect(pasos).toContain("derivada"));
    expect(error).toHaveBeenCalledWith("No se creó la solicitud de la negociación 903: no respondió");
    expect(pasos).toEqual([
      "solicitud",
      "comentario: Agente documental: la solicitud no quedó enviada a Riesgo en Solicitudes Web (no respondió). El chat pasa a un vendedor: completala a mano (cargarla o enviarla a Riesgo) con el recibo y los datos de la conversación.",
      "derivada",
    ]);
    error.mockRestore();
  });

  it("si falla y una persona ya tomó el chat, sólo lo anota", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { crm, pasos } = crmConSolicitudes({ falla: true });
    await crm.crearSolicitud("903", { recibo, datos: {} });
    await vi.waitFor(() => expect(pasos).toHaveLength(2));
    await new Promise((listo) => setTimeout(listo, 5));
    expect(pasos).toEqual(["solicitud", "comentario: Agente documental: la solicitud no quedó enviada a Riesgo en Solicitudes Web (no respondió)."]);
    error.mockRestore();
  });

  it("lleva el celular del contacto y el bruto del recibo", async () => {
    const { crm, crear } = crmConSolicitudes({ contacto: { NAME: "Mariana", LAST_NAME: "Prueba", PHONE: [{ VALUE: "+5493834123456", VALUE_TYPE: "WORK" }] } });
    await crm.crearSolicitud("903", { recibo, datos: { bruto: 1234567.89 } });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect(crear.mock.calls[0]![0]).toMatchObject({ titular: { celular: "+543834123456" }, montoRecibo: 1234567.89 });
  });

  it.each([
    ["+54 9 383 412-3456", "+543834123456"],
    ["543834123456", "+543834123456"],
    ["03834123456", "+543834123456"],
    ["3834123456", "+543834123456"],
  ])("el celular %s va como %s", async (valor, esperado) => {
    const { crm, crear } = crmConSolicitudes({ contacto: { NAME: "Mariana", LAST_NAME: "Prueba", PHONE: [{ VALUE: "123" }, { VALUE: valor }] } });
    await crm.crearSolicitud("903", { recibo, datos: {} });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect((crear.mock.calls[0]![0] as { titular: { celular?: string } }).titular.celular).toBe(esperado);
  });

  it("sin un celular de 10 dígitos ni bruto, se crea sin ellos", async () => {
    const { crm, crear } = crmConSolicitudes({ contacto: { NAME: "Mariana", LAST_NAME: "Prueba", PHONE: [{ VALUE: "0383 15 412345" }] } });
    await crm.crearSolicitud("903", { recibo, datos: {} });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    const pedido = crear.mock.calls[0]![0] as Record<string, unknown> & { titular: Record<string, unknown> };
    expect("celular" in pedido.titular).toBe(false);
    expect("montoRecibo" in pedido).toBe(false);
  });

  it("con el titular del recibo, la solicitud va con su CUIL, apellido y nombres", async () => {
    const { crm, crear } = crmConSolicitudes();
    await crm.crearSolicitud("903", { recibo, datos: { cuil: "27876543219", apellido: "GOMEZ", nombres: "ANA MARIA" } });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect(crear.mock.calls[0]![0]).toMatchObject({ titular: { nombre: "ANA MARIA", apellido: "GOMEZ", cuit: "27876543219" } });
  });

  it("lleva el CBU, el domicilio y la constancia que juntó el agente", async () => {
    const { crm, crear } = crmConSolicitudes();
    const constancia = { ...recibo, id: "c1", nombre: "constancia.pdf" };
    await crm.crearSolicitud("903", { recibo, datos: {}, cbu: "2850590940090418135201", constancia, domicilio: { calle: "San Martín", numero: "123", localidad: "Valle Viejo", provincia: "Catamarca" } });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect(crear.mock.calls[0]![0]).toMatchObject({
      titular: { cbu: "2850590940090418135201" },
      domicilio: { calle: "San Martín", numero: "123", localidad: "Valle Viejo", provincia: "Catamarca" },
      constanciaCbu: { nombre: "constancia.pdf" },
    });
  });

  it("cargar el recibo solo no crea la solicitud: espera a que el agente junte los datos", async () => {
    const { crm, crear } = crmConSolicitudes();
    await crm.cargarRecibo("903", recibo);
    await new Promise((r) => setTimeout(r, 10));
    expect(crear).not.toHaveBeenCalled();
  });

  it("sin apellido en el contacto se crea igual, para verificar", async () => {
    const { crm, crear } = crmConSolicitudes({ contacto: { NAME: "Mariana" } });
    await crm.crearSolicitud("903", { recibo, datos: {} });
    await vi.waitFor(() => expect(crear).toHaveBeenCalledWith(expect.objectContaining({ titular: { nombre: "Mariana", apellido: "VERIFICAR", cuit: "20123456786" } })));
  });

  // La de una conversación de prueba la frena la aplicación (completarDatos): ver atender-mensaje.test.ts.
  it("una derivación no crea la solicitud", async () => {
    const { crm, crear, pasos } = crmConSolicitudes();
    await crm.transferirConversacion("55", "analista", "CUIL ajeno");
    await crm.completarTransferencia("55");
    await new Promise((listo) => setTimeout(listo, 5));
    expect(pasos.filter((paso) => !paso.startsWith("comentario"))).toEqual(["derivada"]);
    expect(crear).not.toHaveBeenCalled();
  });
});

describe("en VENTAS, la gestión vuelve a Nexo", () => {
  it("con el recibo cargado, Nexo la reparte para la oferta después de la última respuesta", async () => {
    const { crm, devueltas, metodos } = crmDeVentas();
    await crm.pasarParaLaOferta("55");
    expect(devueltas).toEqual([]);
    await crm.completarTransferencia("55");
    expect(devueltas).toEqual([["903", "documentacion_ok"]]);
    expect(metodos()).toEqual([]); // El bot suelta el chat cuando Nexo reasigna la negociación.
    await crm.completarTransferencia("55");
    expect(devueltas).toHaveLength(1);
  });

  it("una derivación también vuelve a Nexo, con el motivo anotado en la negociación", async () => {
    const { crm, devueltas, metodos } = crmDeVentas();
    await crm.transferirConversacion("55", "analista", "CUIL ajeno");
    await crm.completarTransferencia("55");
    expect(devueltas).toEqual([["903", "derivada"]]);
    expect(metodos()).toEqual(["crm.timeline.comment.add"]);
  });

  it.each(["cobranzas", "beneficios"] as const)("lo de %s vuelve a Nexo con su tema, para que vaya a ese equipo", async (tema) => {
    const { crm, devueltas, metodos } = crmDeVentas();
    await crm.transferirConversacion("55", tema, "consulta de prueba");
    await crm.completarTransferencia("55");
    expect(devueltas).toEqual([["903", tema]]);
    expect(metodos()).toEqual(["crm.timeline.comment.add"]);
  });

  it("si Nexo no se la había dado al agente, el chat va a la cola del canal", async () => {
    const { crm, metodos } = crmDeVentas("no_corresponde");
    await crm.transferirConversacion("55", "vendedor", "pide una persona");
    await crm.completarTransferencia("55");
    expect(metodos()).toEqual(["crm.timeline.comment.add", "imopenlines.bot.session.operator", "crm.timeline.comment.add"]);
  });

  it("si Nexo falla (apagado, caído, sin respuesta), el chat va a la cola y queda anotado", async () => {
    const { crm, metodos } = crmDeVentas(new Error("Nexo respondió 503"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await crm.pasarParaLaOferta("55");
    await expect(crm.completarTransferencia("55")).resolves.toBeUndefined();
    expect(metodos()).toEqual(["imopenlines.bot.session.operator", "crm.timeline.comment.add"]);
  });

  it("si en el mismo turno acepta el recibo y deriva, gana la derivación", async () => {
    const { crm, devueltas } = crmDeVentas();
    await crm.pasarParaLaOferta("55");
    await crm.transferirConversacion("55", "vendedor", "pide una persona");
    await crm.pasarParaLaOferta("55");
    await crm.completarTransferencia("55");
    expect(devueltas).toEqual([["903", "derivada"]]);
  });

  it("usa las etapas de VENTAS, con REVISIÓN DOCUMENTAL entre DOCUMENTACION y DOCU RECIBIDA", () => {
    expect(mapeoDeVentas()).toMatchObject({
      embudo: 1,
      etapas: { DOCUMENTACION: "C1:UC_53P7WJ", REVISION_DOCUMENTAL: "C1:UC_O6EE6U", DOCU_RECIBIDA: "C1:UC_TJIFLR", FALTA_DOCUMENTACION: "C1:UC_D4N3Y4" },
    });
    expect(mapeoDeVentas().usuariosDeDerivacion).toBeUndefined();
  });
});

describe("en VENTAS, una persona tomó el chat del bot", () => {
  it("la negociación pasa a su nombre", async () => {
    const { crm, metodos } = crmDeVentas();
    await crm.pasarNegociacion("903", 20);
    expect(metodos()).toEqual(["crm.deal.update"]);
  });

  it("si Bitrix no deja pasarla, queda un comentario para hacerlo a mano", async () => {
    const { crm, metodos } = crmDeVentas("recibida", { falla: "crm.deal.update" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(crm.pasarNegociacion("903", 20)).resolves.toBeUndefined();
    expect(metodos()).toEqual(["crm.deal.update", "crm.timeline.comment.add"]);
  });

  it("si no se pudo leer la negociación, el comentario pide revisarla antes de pasarla", async () => {
    const { crm, metodos } = crmDeVentas();
    await crm.anotarQueNoSePudoRevisar("903", "Bitrix respondió 503");
    expect(metodos()).toEqual(["crm.timeline.comment.add"]);
  });

  it("si tampoco se puede comentar, no lanza", async () => {
    const { crm } = crmDeVentas("recibida", { falla: "crm.timeline.comment.add" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(crm.anotarQueNoSePudoRevisar("903", "Bitrix respondió 503")).resolves.toBeUndefined();
  });

  it("a Nexo se le avisa como derivada, sin mandar el chat a la cola", async () => {
    const { crm, devueltas, metodos } = crmDeVentas();
    await crm.avisarQueLaTomoUnaPersona("55", "903");
    expect(devueltas).toEqual([["903", "derivada"]]);
    expect(metodos()).toEqual([]);
  });

  it("si Nexo no se la había dado al agente, no hace nada más", async () => {
    const { crm, metodos } = crmDeVentas("no_corresponde");
    await crm.avisarQueLaTomoUnaPersona("55", "903");
    expect(metodos()).toEqual([]);
  });

  it("si Nexo falla, sólo queda anotado: el chat y la negociación ya son de la persona", async () => {
    const { crm, metodos } = crmDeVentas(new Error("Nexo respondió 503"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(crm.avisarQueLaTomoUnaPersona("55", "903")).resolves.toBeUndefined();
    expect(metodos()).toEqual(["crm.timeline.comment.add"]);
  });

  it("si Nexo falla y tampoco se puede comentar, no lanza", async () => {
    const { crm } = crmDeVentas(new Error("Nexo respondió 503"), { falla: "crm.timeline.comment.add" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(crm.avisarQueLaTomoUnaPersona("55", "903")).resolves.toBeUndefined();
  });
});

describe("en el embudo de prueba", () => {
  it("con el recibo cargado el chat sigue con el agente, y una derivación va al usuario de prueba", async () => {
    const llamadas: { metodo: string; parametros: Record<string, unknown> }[] = [];
    const cliente = { async llamar(metodo: string, parametros: Record<string, unknown> = {}) { llamadas.push({ metodo, parametros }); return 1; } } as unknown as ClienteBitrix;
    const crm = new CrmBitrix(cliente, mapeo);
    await crm.pasarParaLaOferta("55");
    await crm.completarTransferencia("55");
    expect(llamadas).toEqual([]);
    await crm.transferirConversacion("55", "analista", "CUIL ajeno");
    await crm.completarTransferencia("55");
    expect(llamadas).toEqual([{ metodo: "imopenlines.bot.session.transfer", parametros: { CHAT_ID: 55, USER_ID: 7, LEAVE: "Y" } }]);
  });
});

it("si falla el comentario, la etapa queda movida y la derivación pendiente", async () => {
  const cliente = { llamar: async (metodo: string) => { if (metodo.includes("comment")) throw new Error("503"); return { STAGE_ID: mapeo.etapas.DOCUMENTACION }; } } as unknown as ClienteBitrix;
  const crm = new CrmBitrix(cliente, mapeo);
  crm.vincularChat("1", "10");
  expect(await crm.moverEtapa("10", "DOCU_RECIBIDA", "Recibo verificado.")).toBe(true);
  await expect(crm.transferirConversacion("1", "analista", "motivo")).resolves.toBeUndefined();
});

describe("bajar el recibo ya cargado", () => {
  const crmQueBaja = (bytes: number[], nombre?: string) =>
    new CrmBitrix({ descargarDelCrm: async () => ({ bytes: new Uint8Array(bytes), tipoMime: "application/octet-stream", ...(nombre && { nombre }) }) } as unknown as ClienteBitrix, mapeo);

  it("el tipo sale del contenido, no de lo que diga Bitrix", async () => {
    expect(await crmQueBaja([0x25, 0x50, 0x44, 0x46, 1], "abc.pdf").bajarRecibo({ id: "77", ruta: "/r" })).toMatchObject({ id: "crm-77", nombre: "abc.pdf", tipoMime: "application/pdf" });
    expect(await crmQueBaja([0xff, 0xd8, 0xff, 0xe0]).bajarRecibo({ id: "77", ruta: "/r" })).toMatchObject({ nombre: "recibo.jpg", tipoMime: "image/jpeg" });
  });

  it("si no es foto ni PDF, falla", async () => {
    await expect(crmQueBaja([1, 2, 3, 4], "x.docx").bajarRecibo({ id: "77", ruta: "/r" })).rejects.toThrow("no es una foto ni un PDF");
  });
});
