import { describe, expect, it, vi } from "vitest";
import { aDatos } from "../adaptadores/compartido/lectura-de-datos.js";
import { RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { usoVacio } from "../dominio/costos/uso.js";
import { type DatosDelPedido, nuevoPedido } from "../dominio/pedido/pedido-de-datos.js";
import type { EleccionDelModelo, PeticionAlModelo } from "../puertos/modelo-conversacional.js";
import type { Precalificacion } from "../puertos/precalificador.js";
import { atenderPedido, type DependenciasDelPedido } from "./atender-pedido.js";

const CUIL = "20123456786";
const OTRO_CUIL = "27123456780";
const foto = { id: "a1", nombre: "a1", tipoMime: "image/jpeg", bytes: new Uint8Array([1]) };
const DEL_RECIBO: DatosDelPedido = { situacionLaboral: "Pensionado", organismo: "anses", banco: "Banco de la Nacion Argentina", cuil: CUIL };

const anotar = (argumentos: object = {}): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "1", nombre: "anotar_datos", argumentos }] });
const decir = (texto = "¿Está bien?"): EleccionDelModelo => ({ tipo: "texto", texto });

function armar(respuestas: EleccionDelModelo[], lecturas: (DatosDelPedido | Error)[]) {
  const peticiones: PeticionAlModelo[] = [];
  const precalificar = vi.fn(async (_id: string, _datos: DatosDelPedido): Promise<Precalificacion> => ({ tipo: "faltan", campos: ["cuil"] }));
  const dependencias = {
    modelo: {
      completar: async (peticion: PeticionAlModelo) => {
        peticiones.push({ ...peticion, mensajes: [...peticion.mensajes] });
        return { ...(respuestas.shift() ?? decir()), uso: usoVacio("guionado") };
      },
    },
    lectorDeDatos: {
      leer: async () => {
        const lectura = lecturas.shift() ?? {};
        if (lectura instanceof Error) throw lectura;
        return { datos: lectura, uso: usoVacio("lector") };
      },
    },
    precalificador: { precalificar },
    crm: { transferirConversacion: async () => undefined },
    reloj: new RelojFijo(new Date(2026, 11, 22)),
  } as unknown as DependenciasDelPedido;
  const resultado = (n: number) => peticiones[n]?.mensajes.at(-1);
  return { dependencias, precalificar, peticiones, resultado };
}

describe("fotos y PDF en el pedido de datos", () => {
  it("cuenta lo que leyó y no lo usa ni consulta a Nexo hasta que lo confirmen", async () => {
    const { dependencias, precalificar, peticiones, resultado } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO]);
    const primero = await atenderPedido(nuevoPedido("1", "1"), { texto: "[Mandó una imagen]", archivos: [foto] }, dependencias);
    expect(resultado(1)).toMatchObject({ resultado: { resultado: "confirmar", leido: { "quién le paga": "anses" } } });
    expect(primero.pedido.datos).toEqual({});
    expect(precalificar).not.toHaveBeenCalled();
    // El número no le llega al modelo.
    expect(JSON.stringify(peticiones)).not.toContain(CUIL);

    const segundo = await atenderPedido(primero.pedido, { texto: "sí, es mío" }, dependencias);
    expect(segundo.pedido.datos).toMatchObject(DEL_RECIBO);
    expect(segundo.pedido.leido).toBeUndefined();
    expect(precalificar.mock.calls[0]?.[1]).toMatchObject({ cuil: CUIL });
  });

  it.each([
    [{ situacionLaboral: "Jubilado", organismo: "fuerzas_federales" }, "Retirado de fuerzas federales"],
    [{ situacionLaboral: "Jubilado", organismo: "caja_municipal" }, "Jubilado Municipal"],
  ] satisfies [DatosDelPedido, string][])("al confirmar el recibo, quién paga define la situación: %o", async (leido, situacionLaboral) => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [leido]);
    const primero = await atenderPedido(nuevoPedido("1", "1"), { texto: "foto", archivos: [foto] }, dependencias);
    expect(primero.pedido.datos).toEqual({});
    const segundo = await atenderPedido(primero.pedido, { texto: "sí, es mío" }, dependencias);
    expect(segundo.pedido.datos.situacionLaboral).toBe(situacionLaboral);
  });

  it("el modelo no puede confirmar por la persona en el mismo turno", async () => {
    const { dependencias, precalificar } = armar([anotar(), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO]);
    const { pedido } = await atenderPedido(nuevoPedido("1", "1"), { texto: "foto", archivos: [foto] }, dependencias);
    expect(pedido.datos).toEqual({});
    expect(precalificar).not.toHaveBeenCalled();
  });

  it("si dice que es de otra persona, se descarta y sigue preguntando", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: false }), decir()], [DEL_RECIBO]);
    const { pedido } = await atenderPedido(nuevoPedido("1", "1"), { texto: "foto", archivos: [foto] }, dependencias);
    const final = await atenderPedido(pedido, { texto: "no, es de mi mamá" }, dependencias);
    expect(final.pedido.datos).toEqual({});
    expect(final.pedido.leido).toBeUndefined();
  });

  it("vale más lo que dijo la persona que lo leído", async () => {
    const { dependencias, resultado } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true, banco: "Otros" }), decir()], [DEL_RECIBO]);
    const previo = { ...nuevoPedido("1", "1"), datos: { situacionLaboral: "Jubilado" as const } };
    const { pedido } = await atenderPedido(previo, { texto: "foto", archivos: [foto] }, dependencias);
    expect(resultado(1)).not.toMatchObject({ resultado: { leido: { "de qué trabaja o qué cobra": expect.anything() } } });
    const final = await atenderPedido(pedido, { texto: "sí, pero cambié de banco" }, dependencias);
    expect(final.pedido.datos).toMatchObject({ situacionLaboral: "Jubilado Nacional", organismo: "anses", banco: "Otros" });
  });

  it("dos archivos con CUIL distintos: no se queda con ninguno", async () => {
    const { dependencias } = armar([anotar(), decir()], [DEL_RECIBO, { cuil: OTRO_CUIL }]);
    const { pedido } = await atenderPedido(nuevoPedido("1", "1"), { texto: "fotos", archivos: [foto, foto] }, dependencias);
    expect(pedido.leido?.datos).toMatchObject({ organismo: "anses" });
    expect(pedido.leido?.datos.cuil).toBeUndefined();
  });

  it.each([["ilegible", {}], ["con una falla del lector", new Error("caído")]])("un archivo %s se avisa y la charla sigue", async (_caso, lectura) => {
    const { dependencias, precalificar, peticiones } = armar([anotar(), decir("No pude leerlo, ¿me lo escribís?")], [lectura]);
    const { respuesta } = await atenderPedido(nuevoPedido("1", "1"), { texto: "foto", archivos: [foto] }, dependencias);
    expect(JSON.stringify(peticiones[0]?.mensajes)).toContain("no se pudo leer");
    expect(precalificar).toHaveBeenCalledOnce();
    expect(respuesta).toBe("No pude leerlo, ¿me lo escribís?");
  });

  it("dos seguidos que no sirven pasan a una persona, salvo que también haya escrito", async () => {
    const primero = armar([anotar(), decir()], [{}]);
    const { pedido } = await atenderPedido(nuevoPedido("1", "1"), { texto: "[Mandó una imagen]", archivos: [foto] }, primero.dependencias);
    const insiste = armar([], [{}]);
    const derivado = await atenderPedido(pedido, { texto: "[Mandó una imagen]", archivos: [foto] }, insiste.dependencias);
    expect(derivado.pedido.estado).toBe("derivado");
    expect(derivado.respuesta).toContain("Una persona del equipo");
    expect(insiste.peticiones).toHaveLength(0);
    const conTexto = armar([anotar(), decir()], [{}]);
    const sigue = await atenderPedido(pedido, { texto: "cobro en el Nación\n[Mandó una imagen]", archivos: [foto] }, conTexto.dependencias);
    expect(sigue.pedido.estado).toBe("pidiendo");
  });

  const mandaRecibo = async (dependencias: DependenciasDelPedido) => (await atenderPedido(nuevoPedido("1", "1"), { texto: "[Mandó una imagen]", archivos: [foto] }, dependencias)).pedido;

  it("si contesta con un audio o una pregunta, lo leído no se pierde y se le vuelve a preguntar", async () => {
    const { dependencias, resultado } = armar([anotar(), decir(), anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO]);
    const duda = await atenderPedido(await mandaRecibo(dependencias), { texto: "[Mandó un audio]" }, dependencias);
    expect(resultado(3)).toMatchObject({ resultado: { resultado: "confirmar", indicacion: expect.stringContaining("Todavía no dijo") } });
    expect(duda.pedido.datos).toEqual({});
    expect((await atenderPedido(duda.pedido, { texto: "sí, es mío" }, dependencias)).pedido.datos).toMatchObject(DEL_RECIBO);
  });

  it("a la segunda sin confirmar, se descarta y se piden los datos como siempre", async () => {
    const { dependencias, precalificar } = armar([anotar(), decir(), anotar(), decir(), anotar(), decir()], [DEL_RECIBO]);
    const duda = await atenderPedido(await mandaRecibo(dependencias), { texto: "¿para qué?" }, dependencias);
    const final = await atenderPedido(duda.pedido, { texto: "no sé" }, dependencias);
    expect(final.pedido.leido).toBeUndefined();
    expect(final.pedido.datos).toEqual({});
    expect(precalificar).toHaveBeenCalledOnce();
  });

  it("que el modelo anote lo leído no vale como confirmación, ni en ese turno ni en el siguiente", async () => {
    const leido = { situacionLaboral: "Pensionado", banco: "Banco de la Nacion Argentina" };
    const { dependencias, precalificar } = armar([anotar(), anotar(leido), decir(), anotar(leido), decir()], [DEL_RECIBO]);
    const pedido = await mandaRecibo(dependencias);
    expect(pedido.datos).toEqual({});
    expect((await atenderPedido(pedido, { texto: "¿para qué?" }, dependencias)).pedido.datos).toEqual({});
    expect(precalificar).not.toHaveBeenCalled();
  });

  it("si no lo confirmó pero dijo otro dato, ese dato vale", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ banco: "Otros" }), decir()], [DEL_RECIBO]);
    const { pedido } = await atenderPedido(await mandaRecibo(dependencias), { texto: "cobro en otro banco" }, dependencias);
    expect(pedido.datos).toEqual({ banco: "Otros" });
    expect(pedido.leido?.datos.cuil).toBe(CUIL);
  });

  it.each([["ilegible", {}], ["repetida", DEL_RECIBO]])("«sí, es mío» con otra foto %s confirma igual", async (_caso, segunda) => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO, segunda]);
    const { pedido } = await atenderPedido(await mandaRecibo(dependencias), { texto: "sí, es mío\n[Mandó una imagen]", archivos: [foto] }, dependencias);
    expect(pedido.datos).toMatchObject(DEL_RECIBO);
  });

  it("otra foto que agrega un dato no hace perder el CUIL ya leído", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [{ cuil: CUIL }, { provincia: "Catamarca" }]);
    const { pedido } = await atenderPedido(await mandaRecibo(dependencias), { texto: "sí", archivos: [foto] }, dependencias);
    expect(pedido.datos).toEqual({});
    expect(pedido.leido?.datos).toEqual({ cuil: CUIL, provincia: "Catamarca" });
  });

  it("no deriva a quien mandó algo útil junto con un audio", async () => {
    const conCuil = armar([], []);
    const { pedido } = await atenderPedido(nuevoPedido("1", "1"), { texto: "[Mandó un audio]" }, conCuil.dependencias);
    // Un audio, y después el CUIL escrito con otro audio.
    const escrito = await atenderPedido(pedido, { texto: `${CUIL}\n[Mandó un audio]` }, armar([anotar(), decir()], []).dependencias);
    expect(escrito.pedido).toMatchObject({ estado: "pidiendo", datos: { cuil: CUIL } });
    // Un audio, después una foto que se lee con otro audio, y después otro audio.
    const lector = armar([anotar(), decir(), anotar(), decir()], [DEL_RECIBO]).dependencias;
    const conFoto = await atenderPedido(pedido, { texto: "[Mandó una imagen]\n[Mandó un audio]", archivos: [foto] }, lector);
    expect(conFoto.pedido.estado).toBe("pidiendo");
    const final = await atenderPedido(conFoto.pedido, { texto: "[Mandó un audio]" }, lector);
    expect(final.pedido).toMatchObject({ estado: "pidiendo", leido: { datos: { cuil: CUIL } } });
  });

  it("si el modelo escribe la llamada en vez de hacerla, se le vuelve a preguntar y el dato no se pierde", async () => {
    const { dependencias } = armar([decir('[Llamada a anotar_datos con banco: "Otros"]. ¿De qué trabajás?'), decir("[Llamada sin datos]"), anotar({ banco: "Otros" }), decir("¿De qué trabajás?")], []);
    const { pedido, respuesta } = await atenderPedido(nuevoPedido("1", "1"), { texto: "cobro en otro banco" }, dependencias);
    expect(pedido.datos).toEqual({ banco: "Otros" });
    expect(respuesta).toBe("¿De qué trabajás?");
  });

  it("«sí, es mío» con la misma foto confirma aunque ya hubiera dicho uno de los datos", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO, DEL_RECIBO]);
    const previo = { ...nuevoPedido("1", "1"), datos: { situacionLaboral: "Pensionado" as const } };
    const { pedido } = await atenderPedido(previo, { texto: "foto", archivos: [foto] }, dependencias);
    expect((await atenderPedido(pedido, { texto: "sí, es mío", archivos: [foto] }, dependencias)).pedido.datos).toMatchObject(DEL_RECIBO);
  });

  it("si dice que no pero que un dato también es suyo, ese dato vale", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: false, situacionLaboral: "Pensionado" }), decir()], [DEL_RECIBO]);
    const { pedido } = await atenderPedido(await mandaRecibo(dependencias), { texto: "no, es de mi marido, pero yo también soy pensionada" }, dependencias);
    expect(pedido.datos).toEqual({ situacionLaboral: "Pensionado" });
  });

  it("después de un «no», en ese turno el modelo no puede anotar lo que leyó", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ confirmaLoLeido: false }), anotar({ situacionLaboral: "Pensionado" }), decir(), anotar({ situacionLaboral: "Pensionado" }), decir()], [DEL_RECIBO]);
    const no = await atenderPedido(await mandaRecibo(dependencias), { texto: "no, es de mi hermana" }, dependencias);
    expect(no.pedido.datos).toEqual({});
    // En el mensaje siguiente lo dice ella: vale.
    expect((await atenderPedido(no.pedido, { texto: "soy pensionada" }, dependencias)).pedido.datos).toEqual({ situacionLaboral: "Pensionado" });
  });

  it("si repite los datos sin decir que sí, el modelo puede confirmarlo en ese mismo turno", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar({ situacionLaboral: "Pensionado" }), anotar({ confirmaLoLeido: true }), decir()], [DEL_RECIBO]);
    expect((await atenderPedido(await mandaRecibo(dependencias), { texto: "soy pensionada de anses" }, dependencias)).pedido.datos).toMatchObject(DEL_RECIBO);
  });

  it("un CUIL mal leído no pasa", () => {
    const crudo = { situacionLaboral: null, organismo: "anses", provincia: null, banco: null };
    expect(aDatos(JSON.stringify({ ...crudo, cuil: "20-12345678-6" }))).toEqual({ organismo: "anses", cuil: CUIL });
    expect(aDatos(JSON.stringify({ ...crudo, cuil: "20-12345678-9" }))).toEqual({ organismo: "anses" });
    // El de una empresa es del empleador.
    expect(aDatos(JSON.stringify({ ...crudo, cuil: "30-12345678-1" }))).toEqual({ organismo: "anses" });
  });
});
