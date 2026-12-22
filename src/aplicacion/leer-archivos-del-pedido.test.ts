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

  it("un CUIL mal leído no pasa", () => {
    const crudo = { situacionLaboral: null, organismo: "anses", provincia: null, banco: null };
    expect(aDatos(JSON.stringify({ ...crudo, cuil: "20-12345678-6" }))).toEqual({ organismo: "anses", cuil: CUIL });
    expect(aDatos(JSON.stringify({ ...crudo, cuil: "20-12345678-9" }))).toEqual({ organismo: "anses" });
  });
});
