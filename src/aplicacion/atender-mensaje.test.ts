import { describe, expect, it, vi } from "vitest";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojFijo } from "../adaptadores/memoria/repositorios.js";
import { nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import { usoVacio } from "../dominio/costos/uso.js";
import type { EstadoDeNegociacion, LecturaDeDocumento, Liquidacion } from "../dominio/tipos.js";
import type { EleccionDelModelo, ModeloConversacional, PeticionAlModelo, RespuestaDelModelo } from "../puertos/modelo-conversacional.js";
import type { BusquedaDeLocalidad } from "../puertos/solicitudes.js";
import { textoDeRecordatorio } from "../dominio/solicitud/datos.js";
import { atenderMensaje } from "./atender-mensaje.js";
import { completarDatos, datosVencidos, ESPERA_DE_DATOS_MS } from "./datos-de-la-solicitud.js";
import { configuracionInicial } from "./configuracion-inicial.js";
import type { Dependencias } from "./dependencias.js";

const ficha = {
  negociacionId: "N-1",
  nombre: "Mariana",
  dni: "12345678",
  provincia: "Catamarca",
  convenio: "EMPLEADOS_PUBLICOS_CATAMARCA",
  sectorDeclarado: "publico" as const,
  empleadorDeclarado: "Ministerio de Educación de Catamarca",
};

const liquidacionCorrecta: Liquidacion = {
  empleador: "Ministerio de Educación de Catamarca",
  cuil: "27-12345678-0",
  dni: undefined,
  periodo: { anio: 2026, mes: 9 },
  provincia: "Catamarca",
  sector: "publico",
  conHaberes: true,
};

function recibo(cambios: Partial<Liquidacion> = {}): LecturaDeDocumento {
  return { legible: true, otrosDocumentos: [], liquidaciones: [{ ...liquidacionCorrecta, ...cambios }] };
}

const reciboCorrecto = recibo();
const dniSuelto: LecturaDeDocumento = { legible: true, otrosDocumentos: ["dni"], liquidaciones: [] };

class ModeloGuionado implements ModeloConversacional {
  readonly peticiones: PeticionAlModelo[] = [];
  constructor(private readonly respuestas: EleccionDelModelo[]) {}

  async completar(peticion: PeticionAlModelo): Promise<RespuestaDelModelo> {
    this.peticiones.push(peticion);
    const siguiente = this.respuestas.shift();
    if (!siguiente) throw new Error("El modelo guionado se quedó sin respuestas");
    return { ...siguiente, uso: usoVacio("guionado") };
  }
}

async function armar(respuestas: EleccionDelModelo[], lectura: LecturaDeDocumento = reciboCorrecto, negociacion?: EstadoDeNegociacion) {
  const conversaciones = new ConversacionesEnMemoria();
  await conversaciones.guardar(nuevaConversacion("c1", "chat-1", ficha));
  const modelo = new ModeloGuionado(respuestas);
  const crm = new CrmSimulado(negociacion);
  const dependencias: Dependencias = {
    modelo,
    lector: { leer: async () => ({ lectura, uso: usoVacio("guionado") }) },
    crm,
    conversaciones,
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: new RelojFijo(new Date(2026, 9, 28)),
  };
  return { modelo, crm, dependencias };
}

const archivo = { id: "a1", nombre: "recibo.png", tipoMime: "image/png", bytes: new Uint8Array() };

const saludo: EleccionDelModelo[] = [
  { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E1" } }] },
  { tipo: "texto", texto: "Hola Mariana." },
];

describe("nadie queda sin respuesta", () => {
  const texto = "hola, sigue en pie?";
  const conModelo = async (completar: ModeloConversacional["completar"]) => {
    const { crm, dependencias } = await armar([]);
    return { crm, dependencias: { ...dependencias, modelo: { completar } } };
  };

  it("si el modelo falla una vez, se repite sólo esa consulta", async () => {
    let veces = 0;
    const { crm, dependencias } = await conModelo(async () => {
      if (++veces === 1) throw new Error("529");
      return { tipo: "texto", texto: "Hola Mariana.", uso: usoVacio("guionado") };
    });
    const resultado = await atenderMensaje({ conversacionId: "c1", texto }, dependencias);
    expect(resultado).toMatchObject({ tipo: "respondio", texto: "Hola Mariana.", conversacion: { estado: "activa" } });
    expect(crm.acciones.some((a) => a.tipo === "transferencia")).toBe(false);
  });

  it.each<[string, ModeloConversacional["completar"]]>([
    ["la API no contesta", async () => { throw new Error("529"); }],
    ["la respuesta sale vacía", async () => ({ tipo: "texto", texto: "  ", uso: usoVacio("guionado") })],
    ["sólo llama herramientas", async () => ({ tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E1" } }], uso: usoVacio("guionado") })],
  ])("si %s, avisa, deriva y guarda lo que escribió", async (_caso, completar) => {
    const { crm, dependencias } = await conModelo(completar);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto }, dependencias);
    expect(resultado).toMatchObject({ tipo: "respondio", conversacion: { estado: "derivada" } });
    expect(resultado.tipo === "respondio" && resultado.texto).toContain("te va a contactar");
    expect(crm.acciones.filter((a) => a.tipo === "transferencia")).toHaveLength(1);
    const guardada = await dependencias.conversaciones.obtener("c1");
    expect(guardada?.estado).toBe("derivada");
    expect(guardada?.mensajes.map((m) => m.direccion)).toEqual(["entrante", "saliente"]);
    expect(guardada?.mensajes[0]?.texto).toBe(texto);
  });
});

it("si falla una herramienta, también avisa y deriva", async () => {
  const { crm, dependencias } = await armar(guionDeRecibo());
  crm.cargarRecibo = async () => { throw new Error("Bitrix no contesta"); };
  const resultado = await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
  expect(resultado).toMatchObject({ tipo: "respondio", conversacion: { estado: "derivada" } });
  expect(resultado.conversacion.archivos).toHaveLength(1);
});

function guionDeRecibo(): EleccionDelModelo[] {
  return [{ tipo: "llamadas", llamadas: [{ id: "1", nombre: "revisar_recibo", argumentos: {} }] }, { tipo: "texto", texto: "¡Recibido!" }];
}

describe("no le llega una nota interna", () => {
  const conNota: EleccionDelModelo = { tipo: "texto", texto: "Falta recibo. No derivar.\n\nHola, Mariana." };

  it("se le pide que lo escriba de nuevo", async () => {
    const { dependencias } = await armar([conNota, { tipo: "texto", texto: "Hola, Mariana." }]);
    expect(await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias)).toMatchObject({ texto: "Hola, Mariana.", conversacion: { estado: "activa" } });
  });

  it("si insiste, no sale la nota y lo sigue una persona", async () => {
    const { dependencias } = await armar([conNota, conNota]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);
    expect(resultado).toMatchObject({ tipo: "respondio", conversacion: { estado: "derivada" } });
    expect(resultado.tipo === "respondio" && resultado.texto).not.toContain("No derivar");
  });
});

describe("no promete un contacto sin derivar", () => {
  const promesa: EleccionDelModelo = { tipo: "texto", texto: "Una persona te va a contactar." };

  it("se le pide que lo corrija y sale lo corregido, sin derivar", async () => {
    const { modelo, crm, dependencias } = await armar([promesa, { tipo: "texto", texto: "¿Me mandás el recibo?" }]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);
    expect(resultado).toMatchObject({ tipo: "respondio", texto: "¿Me mandás el recibo?", conversacion: { estado: "activa" } });
    expect(resultado.conversacion.mensajes).toHaveLength(2);
    expect(modelo.peticiones).toHaveLength(2);
    expect(crm.acciones.some((a) => a.tipo === "transferencia")).toBe(false);
  });

  it("si insiste, se deriva de verdad", async () => {
    const { crm, dependencias } = await armar([promesa, promesa]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);
    expect(resultado).toMatchObject({ tipo: "respondio", texto: promesa.texto, conversacion: { estado: "derivada" } });
    expect(crm.acciones.filter((a) => a.tipo === "transferencia")).toHaveLength(1);
  });
});

describe("la respuesta sale como la escribió", () => {
  it("no omite montos ni datos", async () => {
    const { dependencias } = await armar([{ tipo: "texto", texto: "Figura $1.500.000 a nombre del DNI 30.111.222." }]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "de cuánto es?" }, dependencias);

    expect(resultado).toMatchObject({ tipo: "respondio", texto: "Figura $1.500.000 a nombre del DNI 30.111.222." });
  });
});

describe("datos de la negociación en el prompt", () => {
  it("le pasa al modelo lo que la negociación tiene cargado en el CRM", async () => {
    const negociacion = { hayQuePedirElRecibo: true, datos: [{ etiqueta: "Cantidad de créditos activos", valor: "2" }] };
    const { modelo, dependencias } = await armar([...saludo], reciboCorrecto, negociacion);
    await atenderMensaje({ conversacionId: "c1", texto: "tengo créditos activos?" }, dependencias);

    const sistema = modelo.peticiones[0]?.sistema ?? "";
    expect(sistema).toContain("DATOS DE SU NEGOCIACIÓN (lo que figura hoy");
    expect(sistema).toContain("Cantidad de créditos activos: 2");
    expect(sistema).toContain("Recibo que necesitamos: el de");
  });

  it("si el recibo ya está o la negociación pasó la documentación, le dice que no lo pida", async () => {
    const negociacion = { hayQuePedirElRecibo: false, datos: [{ etiqueta: "Etapa de la solicitud", valor: "OFERTA" }] };
    const { modelo, dependencias } = await armar([...saludo], reciboCorrecto, negociacion);
    await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);

    const sistema = modelo.peticiones[0]?.sistema ?? "";
    expect(sistema).toContain("hoy NO hay que pedírselo");
    expect(sistema).not.toContain("Recibo que necesitamos");
  });

  it("sin datos en la negociación, el prompt no trae la sección", async () => {
    const { modelo, dependencias } = await armar([...saludo]);
    await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);
    expect(modelo.peticiones[0]?.sistema).not.toContain("DATOS DE SU NEGOCIACIÓN (lo que figura hoy");
  });

  it("si el CRM no responde, atiende igual con la ficha", async () => {
    const { modelo, dependencias } = await armar([...saludo]);
    dependencias.crm.estadoDeNegociacion = async () => {
      throw new Error("Bitrix no responde");
    };
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);

    expect(resultado.tipo).toBe("respondio");
    expect(modelo.peticiones[0]?.sistema).toContain("Recibo que necesitamos");
  });

  it("nunca pone el DNI de la ficha en el prompt", async () => {
    const { modelo, dependencias } = await armar([...saludo], reciboCorrecto, { hayQuePedirElRecibo: true, datos: [{ etiqueta: "Línea", valor: "Premium" }] });
    await atenderMensaje({ conversacionId: "c1", texto: "hola" }, dependencias);
    expect(modelo.peticiones[0]?.sistema).not.toContain(ficha.dni);
  });
});

describe("recibo que llega con la negociación fuera de documentación", () => {
  it("lo carga, y como la etapa no se mueve le dice al modelo que no anuncie que pasó a análisis", async () => {
    const { modelo, crm, dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Quedó cargado; tu solicitud sigue con el equipo." },
    ]);
    crm.moverEtapa = async () => false;
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "te dejo el recibo nuevo", archivos: [archivo] }, dependencias);

    // Aunque no se mueva la etapa, el recibo está: sigue pidiendo el CBU y el domicilio.
    expect(resultado.conversacion.estado).toBe("juntando_datos");
    expect(crm.acciones).toEqual([{ tipo: "recibo_cargado", negociacionId: "N-1", archivo: "recibo.png", cuil: "27123456780" }]);
    const loQueVioElModelo = JSON.stringify(modelo.peticiones.at(-1)?.mensajes);
    expect(loQueVioElModelo).toContain("sigue donde estaba");
    expect(loQueVioElModelo).toContain("Todavía no digas que pasó a análisis");
    const cargado = resultado.conversacion.auditoria.find((e) => e.tipo === "accion_crm");
    expect(cargado?.detalle).toEqual({ accion: "cargar_recibo", archivo: "recibo.png" });
  });
});

describe("atenderMensaje", () => {
  it("obliga a cargar un escenario antes de responder y guarda la respuesta", async () => {
    const { modelo, dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E1" } }] },
      { tipo: "texto", texto: "Hola Mariana, mandame tu recibo de septiembre." },
    ]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "Hola" }, dependencias);

    expect(resultado.tipo).toBe("respondio");
    expect(modelo.peticiones[0]?.herramientaObligatoria).toBe("cargar_escenario");
    expect(modelo.peticiones[1]?.herramientaObligatoria).toBeUndefined();
    expect(resultado.conversacion.auditoria.map((e) => e.tipo)).toEqual(["uso_de_modelo", "escenario_cargado", "uso_de_modelo"]);
    expect(resultado.conversacion.mensajes.map((m) => m.direccion)).toEqual(["entrante", "saliente"]);
  });

  it("con un recibo correcto lo carga en el CRM sin que el modelo decida", async () => {
    const { crm, dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Quedó cargado, pasa a análisis." },
    ]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "aca va", archivos: [archivo] }, dependencias);

    // El chat todavía no pasa al vendedor: primero junta el CBU y el domicilio.
    expect(resultado.conversacion.estado).toBe("juntando_datos");
    expect(resultado.conversacion.solicitud).toMatchObject({ reciboArchivoId: archivo.id, recibo: { cuil: "27123456780" } });
    expect(crm.acciones).toEqual([
      { tipo: "recibo_cargado", negociacionId: "N-1", archivo: "recibo.png", cuil: "27123456780" },
      { tipo: "etapa", negociacionId: "N-1", etapa: "DOCU_RECIBIDA" },
    ]);
  });

  it("con un CUIL válido que no es el de la ficha, lo carga con el titular del recibo", async () => {
    const { crm, dependencias } = await armar(
      [
        { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
        { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
        { tipo: "texto", texto: "Recibido." },
      ],
      recibo({ cuil: "20-87654321-5", apellido: "PEREZ", nombres: "JUAN CARLOS" }),
    );
    await atenderMensaje({ conversacionId: "c1", texto: "aca va", archivos: [archivo] }, dependencias);
    expect(crm.acciones[0]).toEqual({ tipo: "recibo_cargado", negociacionId: "N-1", archivo: "recibo.png", cuil: "20876543215", apellido: "PEREZ", nombres: "JUAN CARLOS" });
  });

  it("con un recibo de otra provincia deriva al analista y después se calla", async () => {
    const { crm, dependencias } = await armar(
      [
        { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
        { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
        { tipo: "texto", texto: "Te va a contactar una persona." },
      ],
      recibo({ provincia: "Tucumán" }),
    );
    const primero = await atenderMensaje({ conversacionId: "c1", texto: "aca va", archivos: [archivo] }, dependencias);
    const segundo = await atenderMensaje({ conversacionId: "c1", texto: "por qué?" }, dependencias);

    expect(primero.tipo).toBe("respondio");
    expect(crm.acciones.map((a) => a.tipo)).toEqual(["etapa", "transferencia"]);
    expect(segundo.tipo).toBe("silencio");
  });

  it("con el recibo ya aceptado, el archivo siguiente se lee como constancia: no se verifica como recibo ni mueve la etapa", async () => {
    let lecturas = 0;
    const { crm, dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Quedó cargado." },
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E10" } }] },
      { tipo: "llamadas", llamadas: [{ id: "4", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Ya está cargado, no hace falta más." },
    ]);
    dependencias.lector = { leer: async () => { lecturas += 1; return { lectura: reciboCorrecto, uso: usoVacio("guionado") }; } };
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const segundo = await atenderMensaje({ conversacionId: "c1", texto: "por las dudas", archivos: [{ ...archivo, id: "a2", nombre: "dni.png" }] }, dependencias);

    expect(lecturas).toBe(2);
    expect(segundo.tipo).toBe("respondio");
    expect(segundo.conversacion.auditoria.filter((e) => e.tipo === "lectura_de_constancia")).toHaveLength(1);
    expect(crm.acciones.filter((a) => a.tipo === "etapa")).toHaveLength(1);
    expect(segundo.conversacion.auditoria.filter((e) => e.tipo === "verificacion")).toHaveLength(1);
  });

  it("si manda el DNI y el recibo en archivos separados, lee los dos y carga el recibo", async () => {
    const { crm, dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Quedó cargado." },
    ]);
    const leidos: string[] = [];
    dependencias.lector = { leer: async (a) => { leidos.push(a.nombre); return { lectura: a.nombre === "dni.png" ? dniSuelto : recibo({ bruto: 850000 }), uso: usoVacio("guionado") }; } };
    const archivos = [{ ...archivo, id: "a1", nombre: "dni.png" }, { ...archivo, id: "a2", nombre: "recibo.pdf" }];
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "van los dos", archivos }, dependencias);

    expect(leidos).toEqual(["dni.png", "recibo.pdf"]);
    expect(resultado.conversacion.estado).toBe("juntando_datos");
    expect(crm.acciones[0]).toEqual({ tipo: "recibo_cargado", negociacionId: "N-1", archivo: "recibo.pdf", bruto: 850000, cuil: "27123456780" });
  });

  it("si primero mandó el DNI y después el recibo, el segundo archivo se revisa solo", async () => {
    const { dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Eso es el DNI, me falta el recibo." },
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
      { tipo: "llamadas", llamadas: [{ id: "4", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Quedó cargado." },
    ]);
    const leidos: string[] = [];
    dependencias.lector = { leer: async (a) => { leidos.push(a.nombre); return { lectura: a.nombre === "dni.png" ? dniSuelto : reciboCorrecto, uso: usoVacio("guionado") }; } };
    const primero = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [{ ...archivo, id: "a1", nombre: "dni.png" }] }, dependencias);
    const segundo = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [{ ...archivo, id: "a2", nombre: "recibo.pdf" }] }, dependencias);

    expect(primero.conversacion.estado).toBe("activa");
    expect(segundo.conversacion.estado).toBe("juntando_datos");
    expect(leidos).toEqual(["dni.png", "recibo.pdf"]);
  });

  it("le cuenta al modelo qué pasó con cada archivo del historial", async () => {
    const { modelo, dependencias } = await armar(
      [
        { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
        { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
        { tipo: "texto", texto: "Es de junio, mandame el de septiembre." },
        { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
        { tipo: "texto", texto: "Sí, lo vi: es de junio." },
      ],
      recibo({ periodo: { anio: 2026, mes: 6 } }),
    );
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: "pero ya te lo mandé!" }, dependencias);

    const primerMensaje = modelo.peticiones.at(-1)!.mensajes[0];
    const texto = primerMensaje?.rol === "usuario" ? primerMensaje.texto : "";
    expect(texto).toMatch(/no sirvió/);
    expect(texto).not.toMatch(/todavía no se revisó/);
  });

  it("rechaza herramientas que no existen y lo deja auditado", async () => {
    const { dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "aprobar_credito", argumentos: {} }] },
      { tipo: "texto", texto: "No puedo hacer eso." },
    ]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "aprobame" }, dependencias);

    expect(resultado.conversacion.auditoria.map((e) => e.tipo)).toContain("herramienta_rechazada");
  });
});

describe("datos para la solicitud, después del recibo", () => {
  const CBU = "2850590940090418135201";
  const constancia: LecturaDeDocumento = { legible: true, otrosDocumentos: ["constancia_bancaria"], liquidaciones: [], cbu: CBU };
  const conRecibo = (): EleccionDelModelo[] => [
    { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E4" } }] },
    { tipo: "llamadas", llamadas: [{ id: "2", nombre: "revisar_recibo", argumentos: {} }] },
    { tipo: "texto", texto: "¡Recibido! Ahora mandame la constancia de CBU." },
  ];

  it("lee el CBU de la constancia, guarda el domicilio y el email y recién ahí crea la solicitud, sin pasar el chat", async () => {
    const { crm, dependencias } = await armar([
      ...conRecibo(),
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E21" } }] },
      { tipo: "llamadas", llamadas: [{ id: "4", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Gracias. ¿Me pasás tu domicilio?" },
      { tipo: "llamadas", llamadas: [{ id: "5", nombre: "cargar_escenario", argumentos: { clave: "E21" } }] },
      { tipo: "llamadas", llamadas: [{ id: "6", nombre: "anotar_domicilio", argumentos: { calle: "San Martín", numero: "123", localidad: "Valle Viejo" } }] },
      { tipo: "texto", texto: "Gracias. ¿Me pasás tu email?" },
      { tipo: "llamadas", llamadas: [{ id: "7", nombre: "anotar_email", argumentos: { email: "ana@" } }] },
      { tipo: "texto", texto: "Ese email no parece completo, ¿me lo pasás de nuevo?" },
      { tipo: "llamadas", llamadas: [{ id: "8", nombre: "anotar_email", argumentos: { email: "Ana@Mail.com" } }] },
      { tipo: "texto", texto: "Listo, pasa a análisis." },
    ]);
    dependencias.lector = { leer: async (a) => ({ lectura: a.nombre === "constancia.pdf" ? constancia : reciboCorrecto, uso: usoVacio("guionado") }) };
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const conCbu = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [{ ...archivo, id: "a2", nombre: "constancia.pdf" }] }, dependencias);
    expect(conCbu.conversacion.estado).toBe("juntando_datos");
    expect(conCbu.conversacion.solicitud).toMatchObject({ cbu: CBU, constanciaArchivoId: "a2" });
    expect(crm.acciones.some((a) => a.tipo === "para_la_oferta")).toBe(false);

    const conDomicilio = await atenderMensaje({ conversacionId: "c1", texto: "San Martín 123, Valle Viejo" }, dependencias);
    expect(conDomicilio.conversacion.estado).toBe("juntando_datos");
    const malEscrito = await atenderMensaje({ conversacionId: "c1", texto: "ana@" }, dependencias);
    expect(malEscrito.conversacion.solicitud?.email).toBeUndefined();
    const final = await atenderMensaje({ conversacionId: "c1", texto: "Ana@Mail.com" }, dependencias);
    expect(final.conversacion.estado).toBe("documentacion_cargada");
    expect(final.conversacion.solicitud?.email).toBe("ana@mail.com");
    expect(crm.acciones.slice(-2)).toEqual([
      { tipo: "etapa", negociacionId: "N-1", etapa: "DOCU_RECIBIDA" },
      { tipo: "solicitud_creada", negociacionId: "N-1", recibo: "recibo.png", cbu: true, email: true, constancia: true, domicilio: true },
    ]);
    expect(crm.acciones.some((a) => a.tipo === "para_la_oferta")).toBe(false);
  });

  const anota = (localidad: string): EleccionDelModelo => ({ tipo: "llamadas", llamadas: [{ id: "d", nombre: "anotar_domicilio", argumentos: { calle: "Belgrano", numero: "450", localidad } }] });
  const conLocalidades = (dependencias: Dependencias, buscar: (texto: string) => BusquedaDeLocalidad) => {
    dependencias.solicitudes = { buscarLocalidad: async (texto: string) => buscar(texto) } as never;
  };
  const parecidas = (texto: string): BusquedaDeLocalidad => (texto === "ANDALGALA" ? { resultado: "encontrada", localidad: { id: "77", nombre: "ANDALGALA" } } : { resultado: "parecidas", opciones: ["ANDALGALA"] });

  it("el email del formulario no se vuelve a pedir", async () => {
    const { dependencias } = await armar(conRecibo());
    const c = (await dependencias.conversaciones.obtener("c1"))!;
    await dependencias.conversaciones.guardar({ ...c, ficha: { ...c.ficha, email: "ana@example.test" } });
    const r = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    expect(r.conversacion.solicitud?.email).toBe("ana@example.test");
  });

  it("si la localidad no figura pregunta por las parecidas y guarda la confirmada con su ID", async () => {
    const { dependencias } = await armar([...conRecibo(), anota("Andagala"), { tipo: "texto", texto: "¿Es Andalgalá?" }, anota("ANDALGALA"), { tipo: "texto", texto: "Listo." }]);
    conLocalidades(dependencias, parecidas);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const pregunta = await atenderMensaje({ conversacionId: "c1", texto: "Belgrano 450, Andagala" }, dependencias);
    expect(pregunta.conversacion.solicitud?.domicilio).toBeUndefined();
    const confirmada = await atenderMensaje({ conversacionId: "c1", texto: "sí" }, dependencias);
    expect(confirmada.conversacion.solicitud?.domicilio).toEqual({ calle: "Belgrano", numero: "450", localidad: "ANDALGALA", localidadId: "77" });
    expect(confirmada.conversacion.solicitud?.domicilioAConfirmar).toBeUndefined();
  });

  it("pregunta por la localidad una sola vez: si no es ninguna, queda como la escribió", async () => {
    const { dependencias } = await armar([...conRecibo(), anota("Andagala"), { tipo: "texto", texto: "¿Es Andalgalá?" }, anota("Andagala"), { tipo: "texto", texto: "Listo." }]);
    conLocalidades(dependencias, parecidas);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: "Belgrano 450, Andagala" }, dependencias);
    const r = await atenderMensaje({ conversacionId: "c1", texto: "no, Andagala" }, dependencias);
    expect(r.conversacion.solicitud?.domicilio).toEqual({ calle: "Belgrano", numero: "450", localidad: "Andagala" });
  });

  it("si no contesta por la localidad, a las 24 horas la solicitud va con el domicilio que dio", async () => {
    const { crm, dependencias } = await armar([...conRecibo(), anota("Andagala"), { tipo: "texto", texto: "¿Es Andalgalá?" }]);
    conLocalidades(dependencias, parecidas);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "Belgrano 450, Andagala" }, dependencias);
    await completarDatos(conversacion, dependencias, "vencido");
    expect(crm.acciones.at(-1)).toMatchObject({ tipo: "solicitud_creada", domicilio: true });
  });

  it("si cambia el domicilio que ya dio por uno con una localidad que no figura, no queda el anterior", async () => {
    const { crm, dependencias } = await armar([...conRecibo(), anota("ANDALGALA"), { tipo: "texto", texto: "Gracias." }, { tipo: "llamadas", llamadas: [{ id: "d", nombre: "anotar_domicilio", argumentos: { calle: "Mitre", numero: "9", localidad: "Belem" } }] }, { tipo: "texto", texto: "¿Es Andalgalá?" }]);
    conLocalidades(dependencias, parecidas);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: "Belgrano 450, Andalgalá" }, dependencias);
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "no, me mudé a Mitre 9, Belem" }, dependencias);
    expect(conversacion.solicitud?.domicilio).toBeUndefined();
    expect(textoDeRecordatorio("Ana", conversacion.solicitud!)).toContain("que nos confirmes la localidad de tu domicilio");
    expect(textoDeRecordatorio("Ana", conversacion.solicitud!)).not.toContain("calle, número");
    const creadas: unknown[] = [];
    crm.crearSolicitud = async (_id, pedido) => void creadas.push(pedido);
    await completarDatos(conversacion, dependencias, "vencido");
    expect(creadas).toMatchObject([{ domicilio: { calle: "Mitre", localidad: "Belem" } }]);
  });

  it("si Solicitudes Web no contesta, guarda el domicilio como lo escribió", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { dependencias } = await armar([...conRecibo(), anota("Belén"), { tipo: "texto", texto: "Gracias." }]);
    conLocalidades(dependencias, () => { throw new Error("503"); });
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const r = await atenderMensaje({ conversacionId: "c1", texto: "Belgrano 450, Belén" }, dependencias);
    expect(r.conversacion.solicitud?.domicilio?.localidad).toBe("Belén");
    error.mockRestore();
  });

  it("el CBU escrito lo toma el sistema y el chat queda como se escribió", async () => {
    const { modelo, dependencias } = await armar([
      ...conRecibo(),
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E21" } }] },
      { tipo: "texto", texto: `Anotado tu CBU ${CBU}. ¿Tu domicilio?` },
    ]);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: `mi cbu es ${CBU.slice(0, 8)} ${CBU.slice(8)}` }, dependencias);
    expect(resultado.conversacion.solicitud?.cbu).toBe(CBU);
    expect(resultado).toMatchObject({ tipo: "respondio", texto: `Anotado tu CBU ${CBU}. ¿Tu domicilio?` });
    expect(modelo.peticiones.at(-1)?.sistema).toContain("CBU: ya está (lo escribió)");
    expect(resultado.conversacion.mensajes.at(-2)?.texto).toBe(`mi cbu es ${CBU.slice(0, 8)} ${CBU.slice(8)} [CBU guardado]`);
  });

  it("si avisa que puso mal el CBU y escribe otro, vale el último", async () => {
    const OTRO = "0110599520000001235579";
    const { dependencias } = await armar([
      ...conRecibo(),
      { tipo: "texto", texto: "¿Tu domicilio?" },
      { tipo: "texto", texto: "Listo, lo cambié. ¿Tu domicilio?" },
    ]);
    await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: CBU }, dependencias);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: `lo puse mal, es ${OTRO}` }, dependencias);
    expect(resultado.conversacion.solicitud?.cbu).toBe(OTRO);
  });

  it("si corrige el CBU mandando la constancia, vale la constancia", async () => {
    const { dependencias } = await armar([
      ...conRecibo(),
      { tipo: "texto", texto: "¿Tu domicilio?" },
      { tipo: "llamadas", llamadas: [{ id: "9", nombre: "revisar_recibo", argumentos: {} }] },
      { tipo: "texto", texto: "Cambiado." },
    ]);
    await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: "0110599520000001235579" }, dependencias);
    dependencias.lector = { leer: async () => ({ lectura: constancia, uso: usoVacio("guionado") }) };
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "lo puse mal, va la constancia", archivos: [{ ...archivo, id: "a9" }, { ...archivo, id: "dni" }] }, dependencias);
    expect(conversacion.solicitud).toMatchObject({ cbu: CBU, constanciaArchivoId: "a9" });
  });

  it("si nombra el viejo y el nuevo, queda el nuevo", async () => {
    const OTRO = "0110599520000001235579";
    const { dependencias } = await armar([...conRecibo(), { tipo: "texto", texto: "¿Tu domicilio?" }, { tipo: "texto", texto: "Cambiado." }]);
    await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
    await atenderMensaje({ conversacionId: "c1", texto: CBU }, dependencias);
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: `el ${CBU} está mal, es ${OTRO}` }, dependencias);
    expect(conversacion.solicitud?.cbu).toBe(OTRO);
    expect(conversacion.mensajes.at(-2)?.texto).toBe(`el ${CBU} [CBU sin guardar] está mal, es ${OTRO} [CBU guardado]`);
  });

  it("con la solicitud ya enviada no lo cambia y el modelo ve que no se guardó", async () => {
    const OTRO = "0110599520000001235579";
    const { dependencias } = await armar([{ tipo: "texto", texto: "Lo recibí." }]);
    const base = await dependencias.conversaciones.obtener("c1");
    await dependencias.conversaciones.guardar({ ...base!, estado: "documentacion_cargada", solicitud: { reciboArchivoId: "a1", recibo: {}, cbu: CBU, desde: "2026-10-28T12:00:00.000Z" } });
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: `me equivoqué, es ${OTRO}` }, dependencias);
    expect(conversacion.solicitud?.cbu).toBe(CBU);
    expect(conversacion.mensajes.at(-2)?.texto).toContain("[CBU sin guardar]");
  });

  it("si falla el modelo mientras junta datos, crea la solicitud con lo que haya antes de derivar", async () => {
    const { crm, dependencias } = await armar(conRecibo());
    await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
    dependencias.modelo.completar = async () => { throw new Error("529"); };
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: CBU }, dependencias);
    expect(conversacion.estado).toBe("derivada");
    expect(crm.acciones.filter((a) => a.tipo === "solicitud_creada")).toMatchObject([{ cbu: true }]);
  });

  it("si insiste en prometer un contacto mientras junta datos, también crea la solicitud", async () => {
    const promesa: EleccionDelModelo = { tipo: "texto", texto: "Una persona te va a contactar." };
    const { crm, dependencias } = await armar([...conRecibo(), promesa, promesa]);
    await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [archivo] }, dependencias);
    expect((await atenderMensaje({ conversacionId: "c1", texto: CBU }, dependencias)).conversacion.estado).toBe("derivada");
    expect(crm.acciones.filter((a) => a.tipo === "solicitud_creada")).toHaveLength(1);
    expect(crm.acciones.find((a) => a.tipo === "transferencia")).toMatchObject({ motivo: expect.stringContaining("ya se mandó a crear") });
  });

  it("una constancia anterior sin revisar no pisa el CBU que escribió, y si la nueva no se lee el modelo se entera", async () => {
    const { modelo, dependencias } = await armar([{ tipo: "llamadas", llamadas: [{ id: "9", nombre: "revisar_recibo", argumentos: {} }] }, { tipo: "texto", texto: "No se lee." }]);
    const base = await dependencias.conversaciones.obtener("c1");
    const OTRO = "0110599520000001235579";
    await dependencias.conversaciones.guardar({ ...base!, estado: "juntando_datos", archivos: [{ ...archivo, id: "vieja" }], mensajes: [{ direccion: "entrante", texto: "va", at: new Date("2026-10-28T12:00:00Z"), archivoId: "vieja" }], solicitud: { reciboArchivoId: "a1", recibo: {}, cbu: OTRO, desde: "2026-10-28T12:00:00.000Z" } });
    dependencias.lector = { leer: async (a) => ({ lectura: a.id === "vieja" ? constancia : { legible: false, otrosDocumentos: [], liquidaciones: [] }, uso: usoVacio("guionado") }) };
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "va", archivos: [{ ...archivo, id: "nueva" }] }, dependencias);
    expect(conversacion.solicitud?.cbu).toBe(OTRO);
    expect(JSON.stringify(modelo.peticiones.at(-1)?.mensajes)).toContain("sigue_el_anterior");
  });

  it("si repite el CBU que ya está en la solicitud enviada, figura guardado", async () => {
    const { dependencias } = await armar([{ tipo: "texto", texto: "Sí, es ése." }]);
    const base = await dependencias.conversaciones.obtener("c1");
    await dependencias.conversaciones.guardar({ ...base!, estado: "documentacion_cargada", solicitud: { reciboArchivoId: "a1", recibo: {}, cbu: CBU, desde: "2026-10-28T12:00:00.000Z" } });
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: `es ${CBU}, no?` }, dependencias);
    expect(conversacion.mensajes.at(-2)?.texto).toContain("[CBU guardado]");
  });

  it("si lo escribe antes del recibo, el modelo ve si está bien pero no se guarda", async () => {
    const { dependencias } = await armar([{ tipo: "texto", texto: "¿Lo revisás?" }]);
    const { conversacion } = await atenderMensaje({ conversacionId: "c1", texto: "2850590940090418135209" }, dependencias);
    expect(conversacion.mensajes[0]?.texto).toContain("[CBU con algún número mal]");
    expect(conversacion.solicitud).toBeUndefined();
  });

  it("un CBU con el dígito verificador mal no se toma", async () => {
    const { dependencias } = await armar([
      ...conRecibo(),
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E21" } }] },
      { tipo: "texto", texto: "Ese CBU no parece correcto, ¿lo revisás?" },
    ]);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "2850590940090418135209" }, dependencias);
    expect(resultado.conversacion.solicitud?.cbu).toBeUndefined();
    expect(resultado.conversacion.mensajes.at(-2)?.texto).toBe("2850590940090418135209 [CBU con algún número mal]");
  });

  it("si con el recibo vino la constancia, el CBU ya queda tomado", async () => {
    const { dependencias } = await armar(conRecibo(), { ...reciboCorrecto, otrosDocumentos: ["constancia_bancaria"], cbu: CBU });
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    expect(resultado.conversacion.solicitud).toMatchObject({ cbu: CBU, constanciaArchivoId: archivo.id });
  });

  it("no guarda un domicilio antes de aceptar el recibo", async () => {
    const { dependencias } = await armar([
      { tipo: "llamadas", llamadas: [{ id: "1", nombre: "cargar_escenario", argumentos: { clave: "E1" } }] },
      { tipo: "llamadas", llamadas: [{ id: "2", nombre: "anotar_domicilio", argumentos: { calle: "San Martín", numero: null, localidad: "Valle Viejo" } }] },
      { tipo: "texto", texto: "Primero mandame el recibo." },
    ]);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: "vivo en San Martín, Valle Viejo" }, dependencias);
    expect(resultado.conversacion.solicitud).toBeUndefined();
    expect(resultado.conversacion.estado).toBe("activa");
  });

  it("una conversación de prueba no crea la solicitud", async () => {
    const { crm, dependencias } = await armar(conRecibo());
    const prueba = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const marcada = { ...prueba.conversacion, auditoria: [...prueba.conversacion.auditoria, { at: new Date(), tipo: "modo_de_prueba" as const, detalle: {} }] };
    const completada = await completarDatos(marcada, dependencias, "vencido");
    expect(completada.estado).toBe("documentacion_cargada");
    expect(crm.acciones.some((a) => a.tipo === "solicitud_creada")).toBe(false);
  });

  it("vencida la espera, crea la solicitud con lo que haya", async () => {
    const { crm, dependencias } = await armar(conRecibo());
    const conRecibo1 = await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const ahora = new Date(new Date(conRecibo1.conversacion.solicitud!.desde).getTime() + ESPERA_DE_DATOS_MS);
    expect(datosVencidos(conRecibo1.conversacion, new Date(ahora.getTime() - 1))).toBe(false);
    expect(datosVencidos(conRecibo1.conversacion, ahora)).toBe(true);
    const completada = await completarDatos(conRecibo1.conversacion, dependencias, "vencido");
    expect(completada.estado).toBe("documentacion_cargada");
    expect(crm.acciones.slice(-2)).toEqual([
      { tipo: "etapa", negociacionId: "N-1", etapa: "DOCU_RECIBIDA" },
      { tipo: "solicitud_creada", negociacionId: "N-1", recibo: "recibo.png", cbu: false, email: false, constancia: false, domicilio: false },
    ]);
    expect(completada.auditoria.at(-1)?.detalle).toEqual({ accion: "datos_para_la_solicitud", motivo: "vencido", faltan: ["cbu", "domicilio", "email"] });
  });
});

it("si deriva y después falla la respuesta, no deriva de nuevo y le avisa", async () => {
  const { crm, dependencias } = await armar([
    { tipo: "llamadas", llamadas: [{ id: "1", nombre: "derivar", argumentos: { motivo: "pide una persona", destino: "vendedor" } }] },
  ]);
  const resultado = await atenderMensaje({ conversacionId: "c1", texto: "quiero hablar con alguien" }, dependencias);
  expect(resultado.tipo === "respondio" && resultado.texto).toContain("te va a contactar");
  expect(crm.acciones.filter((a) => a.tipo === "transferencia")).toHaveLength(1);
  expect((await dependencias.conversaciones.obtener("c1"))?.estado).toBe("derivada");
});
