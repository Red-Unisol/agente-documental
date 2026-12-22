import { describe, expect, it, vi } from "vitest";
import { RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { usoVacio } from "../dominio/costos/uso.js";
import { nuevoPedido } from "../dominio/pedido/pedido-de-datos.js";
import type { EleccionDelModelo, PeticionAlModelo } from "../puertos/modelo-conversacional.js";
import { atenderPedido, type DependenciasDelPedido } from "./atender-pedido.js";

const CUIL = "20123456786";
const audio = { id: "a1", nombre: "a1", tipoMime: "audio/ogg", bytes: new Uint8Array([1]) };
const foto = { ...audio, id: "f1", tipoMime: "image/jpeg" };
const anotar = (argumentos: object = {}): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "1", nombre: "anotar_datos", argumentos }] });
const decir = (texto = "¿Es el tuyo?"): EleccionDelModelo => ({ tipo: "texto", texto });

function armar(respuestas: EleccionDelModelo[], audios: (string | Error)[], conTranscriptor = true) {
  const peticiones: PeticionAlModelo[] = [];
  const leer = vi.fn(async () => ({ datos: {}, uso: usoVacio("lector") }));
  const dependencias = {
    modelo: {
      completar: async (peticion: PeticionAlModelo) => {
        peticiones.push({ ...peticion, mensajes: [...peticion.mensajes] });
        return { ...(respuestas.shift() ?? decir()), uso: usoVacio("guionado") };
      },
    },
    lectorDeDatos: { leer },
    ...(conTranscriptor && {
      transcriptor: {
        transcribir: async () => {
          const dicho = audios.shift() ?? "";
          if (dicho instanceof Error) throw dicho;
          return { texto: dicho, uso: usoVacio("transcriptor") };
        },
      },
    }),
    precalificador: { precalificar: async () => ({ tipo: "faltan", campos: ["cuil"] }) },
    crm: { transferirConversacion: async () => undefined },
    reloj: new RelojFijo(new Date(2026, 11, 22)),
  } as unknown as DependenciasDelPedido;
  return { dependencias, peticiones, leer };
}

const mandar = (pedido: ReturnType<typeof nuevoPedido>, dependencias: DependenciasDelPedido, texto = "[Mandó un audio]") => atenderPedido(pedido, { texto, archivos: [audio] }, dependencias);

describe("audios en el pedido de datos", () => {
  it("lo que dijo en el audio le llega al modelo como si lo hubiera escrito", async () => {
    const { dependencias, peticiones, leer } = armar([anotar({ situacionLaboral: "Jubilado", organismo: "anses" }), decir()], ["Soy jubilada de ANSES"]);
    const { pedido } = await mandar(nuevoPedido("1", "1"), dependencias);
    expect(peticiones[0]?.mensajes.at(-1)).toMatchObject({ rol: "usuario", texto: expect.stringContaining("Soy jubilada de ANSES") });
    expect(pedido.datos).toEqual({ situacionLaboral: "Jubilado Nacional", organismo: "anses" });
    expect(leer).not.toHaveBeenCalled();
  });

  it("el CUIL dictado se confirma por el final y nunca le llega entero al modelo", async () => {
    const { dependencias, peticiones } = armar([anotar(), decir(), anotar({ confirmaLoLeido: true }), decir()], ["Mi CUIL es 20 12345678 6", "Sí, es ese"]);
    const primero = await mandar(nuevoPedido("1", "1"), dependencias);
    expect(primero.pedido.datos.cuil).toBeUndefined();
    expect(peticiones[1]?.mensajes.at(-1)).toMatchObject({ resultado: { resultado: "confirmar", leido: { CUIL: "termina en 786" } } });
    expect(JSON.stringify(peticiones)).not.toMatch(/20123456786|12345678/);
    // También se puede confirmar con otro audio.
    expect((await mandar(primero.pedido, dependencias)).pedido.datos.cuil).toBe(CUIL);
  });

  it.each(["27, 12345678, 0", "2, 7, 1, 2, 3, 4, 5, 6, 7, 8, 0"])("reconoce el CUIL dictado que quedó con comas: %s", async (dictado) => {
    const { dependencias, peticiones } = armar([anotar(), decir()], [`Es ${dictado}.`]);
    const { pedido } = await mandar(nuevoPedido("1", "1"), dependencias);
    expect(pedido.leido?.datos.cuil).toBe("27123456780");
    expect(JSON.stringify(peticiones)).not.toContain(dictado);
  });

  it("si corrige el CUIL con otro audio, vale el último", async () => {
    const { dependencias } = armar([anotar(), decir(), anotar(), decir()], ["20-12345678-6", "No, es 27-12345678-0"]);
    const primero = await mandar(nuevoPedido("1", "1"), dependencias);
    const segundo = await mandar(primero.pedido, dependencias);
    expect(segundo.pedido.datos.cuil).toBeUndefined();
    expect(segundo.pedido.leido?.datos.cuil).toBe("27123456780");
  });

  it("vale más el CUIL escrito que el dictado", async () => {
    const { dependencias } = armar([anotar(), decir()], ["27-12345678-0"]);
    const { pedido } = await mandar(nuevoPedido("1", "1"), dependencias, `${CUIL}\n[Mandó un audio]`);
    expect(pedido.datos.cuil).toBe(CUIL);
    expect(pedido.leido).toBeUndefined();
  });

  it.each([["no se entiende", [""], true], ["falla el servicio", [new Error("caído")], true], ["no hay transcriptor", [], false]])("si %s, el modelo sabe que no se pudo escuchar", async (_caso, audios, conTranscriptor) => {
    const { dependencias, peticiones, leer } = armar([anotar(), decir("No pude escucharlo, ¿me lo escribís?")], audios, conTranscriptor);
    const { respuesta } = await mandar(nuevoPedido("1", "1"), dependencias);
    expect(peticiones[0]?.mensajes.at(-1)).toMatchObject({ texto: expect.stringContaining("no se pudo escuchar") });
    expect(respuesta).toBe("No pude escucharlo, ¿me lo escribís?");
    expect(leer).not.toHaveBeenCalled();
  });

  it.each([["[Mandó un audio]", "no se pudo escuchar"], ["[Mandó una imagen]", "no se pudo leer"], ["[Mandó un documento]", "no se pudo leer"]])("si Nexo avisa %s sin pasar el archivo, el modelo lo sabe y a la segunda va a una persona", async (texto, marca) => {
    const { dependencias, peticiones } = armar([anotar(), decir("¿Me lo escribís?")], []);
    const primero = await atenderPedido(nuevoPedido("1", "1"), { texto }, dependencias);
    expect(peticiones[0]?.mensajes.at(-1)).toMatchObject({ texto: expect.stringContaining(marca) });
    expect(primero.pedido.estado).toBe("pidiendo");
    expect((await atenderPedido(primero.pedido, { texto }, dependencias)).pedido.estado).not.toBe("pidiendo");
  });

  it("un audio y una foto juntos van cada uno a lo suyo", async () => {
    const { dependencias, peticiones, leer } = armar([anotar(), decir()], ["ahí va el recibo"]);
    await atenderPedido(nuevoPedido("1", "1"), { texto: "", archivos: [audio, foto] }, dependencias);
    expect(leer).toHaveBeenCalledExactlyOnceWith(foto);
    expect(peticiones[0]?.mensajes.at(-1)).toMatchObject({ texto: expect.stringContaining("ahí va el recibo") });
  });
});
