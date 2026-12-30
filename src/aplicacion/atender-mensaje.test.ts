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

  it("el CBU escrito lo toma el sistema y no lo deja en lo que responde el agente", async () => {
    const { modelo, dependencias } = await armar([
      ...conRecibo(),
      { tipo: "llamadas", llamadas: [{ id: "3", nombre: "cargar_escenario", argumentos: { clave: "E21" } }] },
      { tipo: "texto", texto: `Anotado tu CBU ${CBU}. ¿Tu domicilio?` },
    ]);
    await atenderMensaje({ conversacionId: "c1", texto: "", archivos: [archivo] }, dependencias);
    const resultado = await atenderMensaje({ conversacionId: "c1", texto: `mi cbu es ${CBU.slice(0, 8)} ${CBU.slice(8)}` }, dependencias);
    expect(resultado.conversacion.solicitud?.cbu).toBe(CBU);
    expect(resultado.tipo === "respondio" && resultado.texto).not.toContain(CBU);
    expect(modelo.peticiones.at(-1)?.sistema).toContain("CBU: ya está (lo escribió)");
    // En el historial guardado y en lo que vio el modelo queda la marca, no los números.
    expect(JSON.stringify(resultado.conversacion.mensajes)).not.toMatch(/28505909/);
    expect(JSON.stringify(modelo.peticiones.at(-1)?.mensajes)).not.toMatch(/28505909/);
    expect(resultado.conversacion.mensajes.at(-2)?.texto).toBe("mi cbu es [CBU recibido]");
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
    expect(resultado.conversacion.mensajes.at(-2)?.texto).toBe("[CBU con algún número mal]");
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

it("si deriva y después falla la respuesta, la derivación ya quedó guardada", async () => {
  const { dependencias } = await armar([
    { tipo: "llamadas", llamadas: [{ id: "1", nombre: "derivar", argumentos: { motivo: "pide una persona", destino: "vendedor" } }] },
  ]);
  await expect(atenderMensaje({ conversacionId: "c1", texto: "quiero hablar con alguien" }, dependencias)).rejects.toThrow("sin respuestas");
  expect((await dependencias.conversaciones.obtener("c1"))?.estado).toBe("derivada");
});
