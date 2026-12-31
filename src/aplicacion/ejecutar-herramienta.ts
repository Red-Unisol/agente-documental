import { buscarEscenario, indiceDeEscenarios, textoDeEscenario } from "../dominio/agente/escenarios.js";
import { type ArgumentosDe, definicionesDeHerramientas, esNombreDeHerramienta } from "../dominio/agente/herramientas.js";
import { type Archivo, type Conversacion, conEvento } from "../dominio/conversacion/conversacion.js";
import { type Verificacion, verificacionQueDecide } from "../dominio/verificacion/verificar.js";
import type { LlamadaAHerramienta } from "../puertos/modelo-conversacional.js";
import type { ConfiguracionDelAgente } from "../puertos/repositorios.js";
import type { Dependencias } from "./dependencias.js";
import type { Liquidacion } from "../dominio/tipos.js";
import { cuilCorrespondeADni, cuilDeLiquidacion } from "../dominio/verificacion/identidad.js";
import type { DatosDelRecibo } from "../puertos/cliente-crm.js";
import { type RevisionDeArchivo, revisarArchivo } from "./revisar-archivo.js";
import type { BusquedaDeLocalidad } from "../puertos/solicitudes.js";
import { cbuEsValido, type DatosParaLaSolicitud, type Domicilio, emailValido, textoDeDatos } from "../dominio/solicitud/datos.js";
import { celularValido, type CorreccionEnCurso, MESES, pedidosPendientes, type PedidoDeRiesgo, textoDeCorreccion, type TipoDeDocumento } from "../dominio/solicitud/correccion.js";
import { conCorreccion, pasarAVendedor } from "./correccion-de-riesgo.js";
import { conDatos } from "./datos-de-la-solicitud.js";
import { siNoEstanAtendiendo } from "./horario-de-analisis.js";

interface Contexto {
  conversacion: Conversacion;
  configuracion: ConfiguracionDelAgente;
  dependencias: Dependencias;
}

export interface ResultadoDeHerramienta {
  conversacion: Conversacion;
  resultado: unknown;
}

export async function ejecutarHerramienta(llamada: LlamadaAHerramienta, contexto: Contexto): Promise<ResultadoDeHerramienta> {
  if (!esNombreDeHerramienta(llamada.nombre)) return rechazar(contexto, llamada, "No existe esa herramienta");
  const argumentos = definicionesDeHerramientas[llamada.nombre].argumentos.safeParse(llamada.argumentos ?? {});
  if (!argumentos.success) return rechazar(contexto, llamada, "Argumentos inválidos");

  switch (llamada.nombre) {
    case "cargar_escenario":
      return cargarEscenario(contexto, argumentos.data as ArgumentosDe<"cargar_escenario">);
    case "revisar_recibo":
      return revisarRecibo(contexto);
    case "anotar_domicilio":
      return anotarDomicilio(contexto, argumentos.data as ArgumentosDe<"anotar_domicilio">);
    case "anotar_email":
      return anotarEmail(contexto, argumentos.data as ArgumentosDe<"anotar_email">);
    case "anotar_celular":
      return anotarCelular(contexto, argumentos.data as ArgumentosDe<"anotar_celular">);
    case "desestimar_solicitud":
      return desestimarSolicitud(contexto, argumentos.data as ArgumentosDe<"desestimar_solicitud">);
    case "marcar_falta_documentacion":
      return marcarFaltaDocumentacion(contexto, argumentos.data as ArgumentosDe<"marcar_falta_documentacion">);
    case "derivar":
      return derivar(contexto, argumentos.data as ArgumentosDe<"derivar">);
  }
}

function rechazar({ conversacion, dependencias }: Contexto, llamada: LlamadaAHerramienta, error: string): ResultadoDeHerramienta {
  const evento = { at: dependencias.reloj.ahora(), tipo: "herramienta_rechazada" as const, detalle: { herramienta: llamada.nombre, error } };
  return { conversacion: conEvento(conversacion, evento), resultado: { error } };
}

function cargarEscenario({ conversacion, configuracion, dependencias }: Contexto, { clave }: ArgumentosDe<"cargar_escenario">): ResultadoDeHerramienta {
  const escenario = buscarEscenario(configuracion.escenarios, clave);
  if (!escenario) {
    return { conversacion, resultado: { error: `No existe el escenario "${clave}".`, disponibles: indiceDeEscenarios(configuracion.escenarios) } };
  }
  const evento = { at: dependencias.reloj.ahora(), tipo: "escenario_cargado" as const, detalle: { clave: escenario.clave, nombre: escenario.nombre } };
  return { conversacion: conEvento(conversacion, evento), resultado: { escenario: textoDeEscenario(escenario) } };
}

// Tope de archivos que se leen en una misma revisión, para que un socio que manda veinte fotos no dispare veinte lecturas.
const MAXIMO_DE_ARCHIVOS_POR_REVISION = 5;

// Revisa todo lo que el socio mandó y todavía no se revisó (puede haber mandado el DNI en un archivo
// y el recibo en otro). Vale el primero que sirve; si ninguno sirve, decide `verificacionQueDecide`.
async function revisarRecibo({ conversacion, configuracion, dependencias }: Contexto): Promise<ResultadoDeHerramienta> {
  if (conversacion.archivos.length === 0) return { conversacion, resultado: { error: "El socio todavía no mandó ningún archivo." } };
  if (conversacion.estado === "juntando_datos" && conversacion.solicitud) return revisarConstancia({ conversacion, configuracion, dependencias }, conversacion.solicitud);
  if (conversacion.estado === "corrigiendo" && conversacion.correccion) return revisarParaCorreccion({ conversacion, configuracion, dependencias }, conversacion.correccion);
  if (conversacion.estado === "documentacion_cargada") {
    return { conversacion, resultado: { yaCargado: true, efecto: "Esta solicitud ya tiene un recibo aceptado y cargado. No se revisa otro archivo: confirmale que ya está y que le van a avisar por este chat cómo sigue." } };
  }
  const pendientes = archivosSinRevisar(conversacion).slice(-MAXIMO_DE_ARCHIVOS_POR_REVISION);
  if (pendientes.length === 0) {
    const previa = conversacion.auditoria.filter((e) => e.tipo === "verificacion").at(-1);
    return { conversacion, resultado: { yaRevisado: true, decision: previa?.detalle.decision, motivos: previa?.detalle.motivos, efecto: "Ese archivo ya se revisó con el resultado indicado; no se vuelve a revisar. Respondé según ese resultado, sin pedirle nada nuevo salvo que mande otro archivo." } };
  }

  const ahora = dependencias.reloj.ahora();
  const revisados: { archivo: Archivo; verificacion: Verificacion; liquidacion: Liquidacion | undefined; cbu: string | undefined }[] = [];
  let actualizada = conversacion;
  for (const archivo of pendientes) {
    const revision = await revisarArchivo(archivo, { lector: dependencias.lector, lectorDeRespaldo: dependencias.lectorDeRespaldo, ficha: conversacion.ficha, reglas: configuracion.reglas, hoy: ahora });
    const { verificacion } = revision;
    for (const uso of revision.usos) actualizada = conEvento(actualizada, { at: ahora, tipo: "uso_de_modelo", detalle: { proposito: "lectura", ...uso } });
    actualizada = conEvento(actualizada, { at: ahora, tipo: "lectura_de_recibo", detalle: { archivo: archivo.nombre, ...resumenParaAuditoria(revision) } });
    actualizada = conEvento(actualizada, { at: ahora, tipo: "verificacion", detalle: { archivoId: archivo.id, decision: verificacion.decision, motivos: verificacion.motivos, chequeos: verificacion.chequeos } });
    // Si con el recibo vino la constancia de CBU, ya queda tomado.
    revisados.push({ archivo, verificacion, liquidacion: revision.liquidacion, cbu: revision.lectura.cbu && cbuEsValido(revision.lectura.cbu) ? revision.lectura.cbu : undefined });
    if (verificacion.decision === "aceptar") break;
  }

  const decisivo = verificacionQueDecide(revisados);
  if (!decisivo) return { conversacion: actualizada, resultado: { error: "No se pudo revisar ningún archivo." } };
  const { archivo, verificacion, liquidacion } = decisivo;
  const conCbu = decisivo.cbu ? decisivo : revisados.find((r) => r.cbu);
  const aplicada = await aplicarDecision({ ...actualizada, ultimaVerificacion: verificacion }, archivo, dependencias, liquidacion, conCbu);
  actualizada = aplicada.conversacion;

  const chequeos = verificacion.chequeos.map((c) => `${c.ok ? "OK" : "FALLA"} ${c.nombre}: ${c.detalle}`);
  const resultado = { decision: verificacion.decision, chequeos, motivos: verificacion.motivos, ...(revisados.length > 1 && { archivosRevisados: revisados.length }), ...efectoDe(verificacion.decision, aplicada.etapaMovida, ahora, actualizada.solicitud) };
  return { conversacion: actualizada, resultado };
}

function archivosSinRevisar(conversacion: Conversacion): Archivo[] {
  const revisados = new Set(conversacion.auditoria.filter((e) => e.tipo === "verificacion" || e.tipo === "lectura_de_constancia" || e.tipo === "lectura_de_correccion").map((e) => e.detalle.archivoId));
  return conversacion.archivos.filter((archivo) => !revisados.has(archivo.id));
}

// Lo que queda en la auditoría de una lectura. El CUIL y el DNI no se guardan: sólo si se leyeron.
function resumenParaAuditoria({ lectura, liquidacion, conSegundaLectura }: RevisionDeArchivo): Record<string, unknown> {
  return {
    ...(conSegundaLectura && { segundaLectura: true }),
    esReciboDeSueldo: liquidacion !== undefined,
    legible: lectura.legible,
    liquidaciones: lectura.liquidaciones.length,
    otrosDocumentos: lectura.otrosDocumentos,
    empleador: liquidacion?.empleador,
    periodo: liquidacion?.periodo,
    provincia: liquidacion?.provincia,
    sector: liquidacion?.sector ?? "desconocido",
    conHaberes: liquidacion?.conHaberes ?? false,
    cuil: liquidacion?.cuil ? "leído" : "ausente",
    dni: liquidacion?.dni ? "leído" : "ausente",
    bruto: liquidacion?.bruto !== undefined ? "leído" : "ausente",
    titular: liquidacion?.apellido ? "leído" : "ausente",
  };
}

function efectoDe(decision: Verificacion["decision"], etapaMovida: boolean, at: Date, solicitud?: DatosParaLaSolicitud): Record<string, string> {
  switch (decision) {
    case "aceptar":
      return {
        efecto: `El recibo quedó cargado${etapaMovida ? "" : " (la solicitud no estaba en la etapa de documentación y sigue donde estaba)"}. Acusá recibo («¡Recibido!») y pedí lo que falta para completar la solicitud. Todavía no digas que pasó a análisis.\n${solicitud ? textoDeDatos(solicitud) : ""}`,
      };
    case "derivar":
      return { efecto: `La conversación ya fue derivada a un analista. Mandá un solo mensaje de cierre sin explicar el motivo interno.${siNoEstanAtendiendo(at)}` };
    case "pedir_de_nuevo":
      return { efecto: "No se cargó nada. Explicale qué falló y pedile el recibo de nuevo." };
  }
}

// Lo del recibo aceptado que va a la solicitud: el bruto y el titular (CUIL, apellido y nombres).
function datosDelRecibo(liquidacion: Liquidacion | undefined): DatosDelRecibo {
  if (!liquidacion) return {};
  const cuil = cuilDeLiquidacion(liquidacion);
  return {
    ...(liquidacion.bruto !== undefined && { bruto: liquidacion.bruto }),
    ...(cuil && { cuil }),
    ...(liquidacion.apellido && liquidacion.nombres && { apellido: liquidacion.apellido, nombres: liquidacion.nombres }),
  };
}

// La etapa no decide el resultado: si Bitrix falla (o la mueve y se pierde la respuesta), el recibo queda aceptado o la
// conversación derivada igual. Si no, la persona queda sin respuesta y nadie sigue el caso.
async function moverSiSePuede(dependencias: Dependencias, negociacionId: string, etapa: "DOCU_RECIBIDA" | "REVISION_DOCUMENTAL", motivo?: string): Promise<boolean> {
  try {
    return await dependencias.crm.moverEtapa(negociacionId, etapa, motivo);
  } catch (error) {
    console.error(`No se pudo mover la negociación ${negociacionId} a ${etapa}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

async function aplicarDecision(conversacion: Conversacion, archivo: Archivo, dependencias: Dependencias, liquidacion?: Liquidacion, constancia?: { archivo: Archivo; cbu: string | undefined }): Promise<{ conversacion: Conversacion; etapaMovida: boolean }> {
  const verificacion = conversacion.ultimaVerificacion;
  if (!verificacion) return { conversacion, etapaMovida: false };
  const { negociacionId } = conversacion.ficha;
  const at = dependencias.reloj.ahora();

  if (verificacion.decision === "aceptar") {
    const datos = datosDelRecibo(liquidacion);
    // El que ya estaba en la negociación no se vuelve a subir.
    if (archivo.id !== `crm-${conversacion.reciboYaMirado}`) await dependencias.crm.cargarRecibo(negociacionId, archivo, datos);
    const otroCuil = datos.cuil && !cuilCorrespondeADni(datos.cuil, conversacion.ficha.dni) ? " El CUIL del recibo no es el de la ficha: la solicitud va con el del recibo." : "";
    const etapaMovida = await moverSiSePuede(dependencias, negociacionId, "DOCU_RECIBIDA", `Recibo verificado y guardado (${archivo.nombre}).${otroCuil}`);
    // El chat todavía no pasa: el agente pide el CBU y el domicilio y pasa cuando los tiene (o se vence la espera).
    const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "cargar_recibo", ...(etapaMovida && { etapa: "DOCU_RECIBIDA" }), archivo: archivo.nombre } };
    const solicitud = { reciboArchivoId: archivo.id, recibo: datos, desde: at.toISOString(), ...(conversacion.ficha.email && { email: conversacion.ficha.email }), ...(constancia?.cbu && { cbu: constancia.cbu, constanciaArchivoId: constancia.archivo.id }) };
    return { conversacion: { ...conEvento(conversacion, evento), estado: "juntando_datos", solicitud }, etapaMovida };
  }
  if (verificacion.decision === "derivar") {
    const motivo = verificacion.motivos.join("; ");
    const etapaMovida = await moverSiSePuede(dependencias, negociacionId, "REVISION_DOCUMENTAL");
    await dependencias.crm.transferirConversacion(conversacion.chatId, "analista", motivo);
    return { conversacion: { ...conEvento(conversacion, { at, tipo: "derivacion", detalle: { destino: "analista", motivo } }), estado: "derivada" }, etapaMovida };
  }
  return { conversacion, etapaMovida: false };
}

async function marcarFaltaDocumentacion({ conversacion, dependencias }: Contexto, { motivo }: ArgumentosDe<"marcar_falta_documentacion">): Promise<ResultadoDeHerramienta> {
  const etapaMovida = await dependencias.crm.moverEtapa(conversacion.ficha.negociacionId, "FALTA_DOCUMENTACION", `Motivo: ${motivo}`);
  if (!etapaMovida) return { conversacion, resultado: { ok: true, nota: "La solicitud no está en la etapa de documentación: no se cambió de etapa. El motivo quedó anotado." } };
  const evento = { at: dependencias.reloj.ahora(), tipo: "accion_crm" as const, detalle: { accion: "mover_etapa", etapa: "FALTA_DOCUMENTACION", motivo } };
  return { conversacion: conEvento(conversacion, evento), resultado: { ok: true, etapa: "FALTA DOCUMENTACION" } };
}

async function derivar({ conversacion, dependencias }: Contexto, { motivo, destino }: ArgumentosDe<"derivar">): Promise<ResultadoDeHerramienta> {
  if (conversacion.estado === "derivada") return { conversacion, resultado: { ok: true, nota: "Ya estaba derivada; no hace falta hacer nada más." } };
  // Toda derivación deja la negociación en REVISIÓN DOCUMENTAL: así en el embudo se distingue
  // de una que nadie tocó, y la persona que la toma sabe que el agente ya intervino.
  await moverSiSePuede(dependencias, conversacion.ficha.negociacionId, "REVISION_DOCUMENTAL");
  await dependencias.crm.transferirConversacion(conversacion.chatId, destino, motivo);
  const at = dependencias.reloj.ahora();
  const evento = { at, tipo: "derivacion" as const, detalle: { destino, motivo } };
  const efecto = siNoEstanAtendiendo(at).trim();
  return { conversacion: { ...conEvento(conversacion, evento), estado: "derivada" }, resultado: { ok: true, derivadoA: destino, ...(efecto && { efecto }) } };
}

// Un mensaje guarda sólo el id de su último archivo: los suyos son los que siguen al último del mensaje anterior con archivos.
function archivosDelUltimoMensaje({ archivos, mensajes }: Conversacion): Archivo[] {
  if (!mensajes.at(-1)?.archivoId) return [];
  const anterior = mensajes.slice(0, -1).filter((m) => m.archivoId).at(-1)?.archivoId;
  return archivos.slice(archivos.findIndex((a) => a.id === anterior) + 1);
}

// Después del recibo, lo que manda es la constancia de CBU: se lee sólo para sacar el CBU, sin verificarla.
async function revisarConstancia({ conversacion, dependencias }: Contexto, datos: DatosParaLaSolicitud): Promise<ResultadoDeHerramienta> {
  const yaEsta = { yaEsta: true, efecto: `El CBU ya está; no hace falta otra constancia. ${textoDeDatos(datos)}` };
  const sinRevisar = archivosSinRevisar(conversacion).slice(-MAXIMO_DE_ARCHIVOS_POR_REVISION);
  // Con un CBU ya tomado sólo cuenta lo que manda ahora: una constancia anterior no pisa el que escribió después.
  const deAhora = new Set(archivosDelUltimoMensaje(conversacion).map((a) => a.id));
  const pendientes = datos.cbu ? sinRevisar.filter((archivo) => deAhora.has(archivo.id)) : sinRevisar;
  if (datos.cbu && pendientes.length === 0) return { conversacion, resultado: yaEsta };
  if (pendientes.length === 0) return { conversacion, resultado: { yaRevisado: true, efecto: textoDeDatos(datos) } };
  const ahora = dependencias.reloj.ahora();
  let actualizada = conversacion;
  for (const archivo of pendientes) {
    let cbu: string | undefined;
    let leido = "no se pudo leer";
    try {
      const { lectura, uso } = await dependencias.lector.leer(archivo);
      actualizada = conEvento(actualizada, { at: ahora, tipo: "uso_de_modelo", detalle: { proposito: "lectura", ...uso } });
      cbu = lectura.cbu && cbuEsValido(lectura.cbu) ? lectura.cbu : undefined;
      leido = cbu ? "leído" : lectura.cbu ? "inválido" : "ausente";
    } catch {
      // Un archivo que no se puede leer cuenta como sin CBU: se le pide de nuevo.
    }
    actualizada = conEvento(actualizada, { at: ahora, tipo: "lectura_de_constancia", detalle: { archivoId: archivo.id, archivo: archivo.nombre, cbu: leido } });
    if (cbu) return conDatos(actualizada, { ...datos, cbu, constanciaArchivoId: archivo.id }, dependencias, "Se leyó el CBU de la constancia: es el que queda en la solicitud.");
  }
  if (datos.cbu) return { conversacion: actualizada, resultado: { cbu: "sigue_el_anterior", efecto: `En lo que mandó no se leyó un CBU: sigue el que ya estaba. Si lo estaba corrigiendo, decile que no se pudo leer y pedile una constancia más clara o los 22 números. Si mandó otra cosa, seguí con lo que falta. ${textoDeDatos(datos)}` } };
  return { conversacion: actualizada, resultado: { cbu: "no_leido", efecto: "En lo que mandó no se pudo leer un CBU válido. Pedile la constancia de CBU de nuevo (que se vean los 22 números), o que los escriba." } };
}

async function anotarDomicilio({ conversacion, dependencias }: Contexto, { calle, numero, localidad }: ArgumentosDe<"anotar_domicilio">): Promise<ResultadoDeHerramienta> {
  const escrito: Domicilio = { calle: calle.trim(), localidad: localidad.trim(), ...(numero?.trim() && { numero: numero.trim() }) };
  const correccion = correccionQuePide(conversacion, "domicilio");
  const solicitud = conversacion.estado === "juntando_datos" ? conversacion.solicitud : undefined;
  const { domicilioAConfirmar: yaPreguntada, ...datos } = correccion ?? solicitud ?? {};
  if (!correccion && !solicitud) return { conversacion, resultado: { error: "Ahora no hace falta el domicilio: se pide recién después de aceptar el recibo." } };

  const busqueda = await buscarLocalidad(escrito.localidad, conversacion, dependencias);
  if (busqueda.resultado === "parecidas" && !yaPreguntada) {
    // Si ya había dado otro domicilio, deja de valer: si no, la solicitud saldría con el anterior.
    const { domicilio: _anterior, ...sinDomicilio } = datos as Partial<DatosParaLaSolicitud>;
    const conPendiente = { ...sinDomicilio, domicilioAConfirmar: escrito };
    const pendiente = correccion ? { correccion: conPendiente as unknown as CorreccionEnCurso } : { solicitud: conPendiente as DatosParaLaSolicitud };
    return { conversacion: { ...conversacion, ...pendiente }, resultado: { localidad: "a_confirmar", opciones: busqueda.opciones, efecto: EFECTO_DE_LOCALIDAD_PARECIDA } };
  }
  const domicilio: Domicilio = busqueda.resultado === "encontrada" ? { ...escrito, localidad: busqueda.localidad.nombre.trim(), localidadId: busqueda.localidad.id } : escrito;
  return correccion
    ? conCorreccion(conversacion, { ...(datos as CorreccionEnCurso), domicilio }, dependencias, "Domicilio guardado.")
    : conDatos(conversacion, { ...(datos as DatosParaLaSolicitud), domicilio }, dependencias, "Domicilio guardado.");
}

const EFECTO_DE_LOCALIDAD_PARECIDA =
  "Esa localidad no figura con ese nombre. Preguntale en una frase si es alguna de las opciones, con el nombre bien escrito. Cuando conteste, volvé a llamar a anotar_domicilio con la misma calle y número y la localidad que confirmó, tal como figura en las opciones; si dice que no es ninguna, con la que dijo.";

// Si Solicitudes Web no contesta, el domicilio se guarda como lo escribió: la localidad la elige un vendedor.
async function buscarLocalidad(localidad: string, conversacion: Conversacion, dependencias: Dependencias): Promise<BusquedaDeLocalidad> {
  try {
    return (await dependencias.solicitudes?.buscarLocalidad(localidad, conversacion.ficha.provincia)) ?? { resultado: "ninguna" };
  } catch (error) {
    console.error(`Localidad de la negociación ${conversacion.ficha.negociacionId}: ${error instanceof Error ? error.message : String(error)}`);
    return { resultado: "ninguna" };
  }
}

async function anotarEmail({ conversacion, dependencias }: Contexto, { email }: ArgumentosDe<"anotar_email">): Promise<ResultadoDeHerramienta> {
  const correccion = correccionQuePide(conversacion, "email");
  if (!correccion && (conversacion.estado !== "juntando_datos" || !conversacion.solicitud)) {
    return { conversacion, resultado: { error: "Ahora no hace falta el email: se pide recién después de aceptar el recibo." } };
  }
  const valido = emailValido(email);
  if (!valido) return { conversacion, resultado: { email: "invalido", efecto: "Eso no parece un email (tiene que ser como nombre@dominio.com). Pedíselo de nuevo." } };
  if (correccion) return conCorreccion(conversacion, { ...correccion, email: valido }, dependencias, "Email guardado.");
  if (!conversacion.solicitud) return { conversacion, resultado: { error: "No hay una solicitud en curso." } };
  return conDatos(conversacion, { ...conversacion.solicitud, email: valido }, dependencias, "Email guardado.");
}

function correccionQuePide(conversacion: Conversacion, pedido: PedidoDeRiesgo): CorreccionEnCurso | undefined {
  const { correccion } = conversacion;
  return conversacion.estado === "corrigiendo" && correccion && pedidosPendientes(correccion).includes(pedido) ? correccion : undefined;
}

async function anotarCelular({ conversacion, dependencias }: Contexto, { celular }: ArgumentosDe<"anotar_celular">): Promise<ResultadoDeHerramienta> {
  const correccion = correccionQuePide(conversacion, "celular");
  if (!correccion) return { conversacion, resultado: { error: "Ahora no hace falta el celular: no lo pidas." } };
  const valido = celularValido(celular);
  if (!valido) return { conversacion, resultado: { celular: "invalido", efecto: "No son 10 números con el código de área. Pedíselo de nuevo, sin 0 ni 15." } };
  return conCorreccion(conversacion, { ...correccion, celular: valido }, dependencias, "Celular guardado.");
}

// La persona no quiere seguir con una solicitud ya creada: se desestima en Solicitudes Web. Si ahí no se puede
// (la está mirando Riesgo o ya eligió monto y cuotas), la cierra un vendedor.
async function desestimarSolicitud({ conversacion, dependencias }: Contexto, { motivo }: ArgumentosDe<"desestimar_solicitud">): Promise<ResultadoDeHerramienta> {
  if (conversacion.cierre) return { conversacion, resultado: { ok: true, nota: "La solicitud ya estaba cerrada." } };
  const creada = conversacion.solicitud && (conversacion.estado === "documentacion_cargada" || conversacion.estado === "corrigiendo");
  if (!creada) return { conversacion, resultado: { error: "Todavía no hay una solicitud creada. Llamá a derivar al vendedor con motivo «no lo quiere» y lo que dijo." } };
  const { negociacionId } = conversacion.ficha;
  const efecto = "Listo. Mandale sólo el texto de E18 para quien ya contó el motivo; no digas que lo va a contactar una persona.";
  let falla = "Solicitudes Web no está configurado";
  try {
    const respuesta = await dependencias.solicitudes?.desestimar(negociacionId);
    if (respuesta?.resultado === "desestimada") {
      await dependencias.crm.anotar(negociacionId, `Agente documental: el socio no quiere seguir (${motivo}). La solicitud quedó desestimada en Solicitudes Web (negativa del cliente).`);
      const at = dependencias.reloj.ahora();
      const { correccion: _yaNo, enlace: _tampoco, ...resto } = conversacion;
      const evento = { at, tipo: "accion_crm" as const, detalle: { accion: "solicitud_desestimada", motivo } };
      return { conversacion: { ...conEvento(resto, evento), estado: "documentacion_cargada", cierre: { motivo: "no_quiere_seguir", at: at.toISOString() } }, resultado: { ok: true, efecto } };
    }
    if (respuesta) falla = respuesta.motivo;
  } catch (error) {
    falla = error instanceof Error ? error.message : String(error);
  }
  return { conversacion: await pasarAVendedor(conversacion, dependencias, `El socio no quiere seguir (${motivo}). No se pudo desestimar en Solicitudes Web (${falla}): cerrala a mano.`), resultado: { ok: true, efecto } };
}

// Lo que manda después de una devolución de Riesgo. El recibo se verifica como el primero; el resto sólo tiene que
// leerse, y lo mira Riesgo: si no era eso, la devuelve otra vez y sigue un vendedor.
async function revisarParaCorreccion({ conversacion, configuracion, dependencias }: Contexto, inicial: CorreccionEnCurso): Promise<ResultadoDeHerramienta> {
  const nuevos = new Set(conversacion.archivos.slice(inicial.archivosPrevios).map((a) => a.id));
  const pendientes = archivosSinRevisar(conversacion).filter((a) => nuevos.has(a.id)).slice(-MAXIMO_DE_ARCHIVOS_POR_REVISION);
  if (pendientes.length === 0) return { conversacion, resultado: { yaRevisado: true, efecto: textoDeCorreccion(inicial) } };
  const ahora = dependencias.reloj.ahora();
  let actualizada = conversacion;
  let correccion = inicial;
  const problemas: string[] = [];
  for (const archivo of pendientes) {
    const faltan = pedidosPendientes(correccion);
    if (faltan.length === 0) break;
    let hecho: Coincidencia;
    try {
      const revision = await revisarArchivo(archivo, { lector: dependencias.lector, ...(faltan.includes("recibo") && { lectorDeRespaldo: dependencias.lectorDeRespaldo }), ficha: conversacion.ficha, reglas: configuracion.reglas, hoy: ahora });
      for (const uso of revision.usos) actualizada = conEvento(actualizada, { at: ahora, tipo: "uso_de_modelo", detalle: { proposito: "lectura", ...uso } });
      hecho = coincidencia(revision, archivo, correccion, faltan);
    } catch {
      hecho = { problema: "no se pudo leer" };
    }
    if ("derivar" in hecho) {
      actualizada = conEvento(actualizada, { at: ahora, tipo: "lectura_de_correccion", detalle: { archivoId: archivo.id, archivo: archivo.nombre, resultado: "lo revisa una persona" } });
      return { conversacion: await pasarAVendedor({ ...actualizada, correccion }, dependencias, `Mandó el recibo que pidió Riesgo, pero hay algo para revisar: ${hecho.derivar}.`), resultado: { decision: "derivar", efecto: "La conversación ya fue derivada. Mandá un solo mensaje de cierre sin explicar el motivo interno." } };
    }
    if ("problema" in hecho) problemas.push(hecho.problema);
    else correccion = hecho.correccion;
    actualizada = conEvento(actualizada, { at: ahora, tipo: "lectura_de_correccion", detalle: { archivoId: archivo.id, archivo: archivo.nombre, resultado: "problema" in hecho ? `no sirvió (${hecho.problema})` : `sirvió (${hecho.pedido})` } });
  }
  if (correccion === inicial) return { conversacion: actualizada, resultado: { decision: "pedir_de_nuevo", motivos: problemas, efecto: `Lo que mandó no sirve. Explicale en una frase qué falló y pedíselo de nuevo.\n${textoDeCorreccion(inicial)}` } };
  return conCorreccion(actualizada, correccion, dependencias, `Se guardó lo que mandó.${problemas.length ? ` Otro archivo no sirvió: ${problemas.join("; ")}.` : ""}`);
}

type Coincidencia = { pedido: PedidoDeRiesgo; correccion: CorreccionEnCurso } | { problema: string } | { derivar: string };

function coincidencia({ lectura, liquidacion, verificacion }: RevisionDeArchivo, archivo: Archivo, c: CorreccionEnCurso, faltan: PedidoDeRiesgo[]): Coincidencia {
  const con = (pedido: PedidoDeRiesgo, tipo: TipoDeDocumento, cambios: Partial<CorreccionEnCurso> = {}): Coincidencia =>
    ({ pedido, correccion: { ...c, ...cambios, documentos: [...c.documentos, { pedido, tipo, archivoId: archivo.id }] } });
  if (lectura.liquidaciones.length > 0) {
    if (!faltan.includes("recibo")) return { problema: "es un recibo, y no es lo que falta" };
    if (verificacion.decision === "derivar") return { derivar: verificacion.motivos.join("; ") };
    if (verificacion.decision === "pedir_de_nuevo") return { problema: verificacion.motivos.join("; ") };
    if (c.mes && liquidacion?.periodo && MESES[liquidacion.periodo.mes - 1] !== c.mes) return { problema: `el recibo no es de ${c.mes}` };
    return con("recibo", "recibo", liquidacion?.bruto !== undefined ? { bruto: liquidacion.bruto } : {});
  }
  if (!lectura.legible) return { problema: "no se lee bien" };
  if (faltan.includes("cbu") && lectura.cbu && cbuEsValido(lectura.cbu)) return con("cbu", "constancia_cbu", { cbu: lectura.cbu });
  if (lectura.otrosDocumentos.includes("dni")) return faltan.includes("dni") ? con("dni", "dni") : { problema: "es un DNI, y no es lo que falta" };
  const adicional = faltan.find((p) => p === "movimientos" || p === "certificado");
  return adicional ? con(adicional, "adicional") : { problema: "no es lo que se pidió" };
}
