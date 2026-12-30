import { herramientasDelPedido, nombresDeHerramientasDelPedido } from "../dominio/agente/herramientas.js";
import { type Archivo, type Conversacion, nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import { omitirIdentificadores } from "../dominio/conversacion/datos-sensibles.js";
import { BANCOS, ORGANISMOS, PROVINCIAS, SITUACIONES_DECLARABLES } from "../dominio/pedido/catalogos.js";
import { separarIdentificadores } from "../dominio/pedido/identificadores.js";
import { type CampoDelPedido, conDatos, conEventoDelPedido, faltaQuienLePaga, type PedidoDeDatos, pensionSinRegla } from "../dominio/pedido/pedido-de-datos.js";
import { confirmado, conLoLeido, descartarLoLeido, describir, loQueAgrega, sinLoLeido, sinLoNoConfirmado } from "../dominio/pedido/lo-leido.js";
import type { ClienteCrm } from "../puertos/cliente-crm.js";
import type { LectorDeDatos } from "../puertos/lector-de-datos.js";
import type { LlamadaAHerramienta, MensajeParaElModelo, ModeloConversacional } from "../puertos/modelo-conversacional.js";
import type { CausaDePase, Precalificacion, Precalificador } from "../puertos/precalificador.js";
import type { Reloj } from "../puertos/repositorios.js";
import type { Transcriptor } from "../puertos/transcriptor.js";
import { armarPromptDelPedido, PREGUNTAS } from "./prompt-del-pedido.js";

const MAXIMO_DE_VUELTAS = 4;
const MENSAJES_QUE_VE_EL_MODELO = 60;
// Sin esto en la charla (lo dijo la persona o se lo preguntó el agente), el organismo lo dedujo el modelo.
const NOMBRA_QUIEN_LE_PAGA = /anses|\bcaja\b|\biaf\b|militar|gendarmer|prefectura|ej[eé]rcito|\barmadas?\b|fuerza a[eé]rea|(?:polic[ií]a|penitenciario|fuerzas?) federal|\b(?:pagan?|cobro)\b[^.,!?\n]*municipalidad/i;
const JUBILADO_DE = /\bnacional\b|\bprovincial\b/i;
const MUNICIPAL = /municipal/i;
const LO_PREGUNTA = /qui[eé]n (?:te )?(?:la )?paga|qu[eé] organismo|de una fuerza/i;
const DESPEDIDA = "Una persona de Red Unisol te va a contactar para seguir.";

const CIERRE = "Gracias, ya tengo todo. Vamos a revisar tus datos y te respondemos por este chat.";
// Sin el dato que no quiso o no pudo dar: lo sigue Nexo, no una persona, y no hay que prometerle un contacto.
const CIERRE_SIN_TODO = "Gracias. Vamos a revisar tu consulta y te respondemos por este chat.";
// Que no tenga un dato no es un rechazo: eso lo decide una persona, o Nexo si no tiene recibo.
const CIERRE_SIN_UN_DATO = "Gracias por contarme. Una persona del equipo de Red Unisol va a revisar tu consulta y te escribe por este chat.";
const SIN_UN_DATO = new Set<unknown>(["no_puede_dar_un_dato", "sin_recibo", "solo_asignaciones"] satisfies CausaDePase[]);
const SIN_HABER_FORMAL = new Set<PedidoDeDatos["datos"]["situacionLaboral"]>(["Empleado Privado", "Monotributista", "Autonomo Independiente", "Beneficiario de Plan Social"]);
const SALUDO = "Hola, te escribimos de Red Unisol.";
// El chat ya siguió sin el agente.
const TERMINADOS = new Set<PedidoDeDatos["estado"]>(["derivado", "recibido", "ajeno"]);

export interface DependenciasDelPedido {
  modelo: ModeloConversacional;
  precalificador: Precalificador;
  // Sin lector, el agente pide por escrito lo que haya en una foto o un PDF.
  lectorDeDatos?: LectorDeDatos;
  // Sin transcriptor, pide por escrito lo que haya en un audio.
  transcriptor?: Transcriptor;
  crm: Pick<ClienteCrm, "transferirConversacion">;
  reloj: Reloj;
}

export interface ResultadoDelPedido {
  pedido: PedidoDeDatos;
  // Sin definir cuando el chat ya lo lleva una persona.
  respuesta?: string;
  // Cuando calificó: la conversación con la que sigue el pedido del recibo (atenderMensaje).
  conversacion?: Conversacion;
}

interface Ejecucion {
  pedido: PedidoDeDatos;
  resultado: unknown;
  conversacion?: Conversacion;
}

export async function atenderPedido(previo: PedidoDeDatos, entrante: { texto: string; archivos?: Archivo[] }, dependencias: DependenciasDelPedido): Promise<ResultadoDelPedido> {
  if (TERMINADOS.has(previo.estado)) return { pedido: previo };
  const audios = (entrante.archivos ?? []).filter(esAudio);
  const archivos = (entrante.archivos ?? []).filter((archivo) => !esAudio(archivo));
  const registrado = registrarEntrante(previo, { texto: entrante.texto, archivos }, dependencias.reloj.ahora());
  const conAvisos = avisarLoQueNoLlego(registrado, entrante.texto, audios, archivos);
  let pedido = await leerArchivos(await escucharAudios(conAvisos, audios, dependencias), archivos, dependencias);
  if (pedido.estado === "pidiendo" && insisteConArchivosQueNoSirven(pedido)) {
    pedido = await derivar(pedido, "Mandó dos veces seguidas archivos que no se pudieron leer o escuchar", "no_puede_dar_un_dato", dependencias);
    return cerrar(pedido, presentado(pedido, pedido.estado === "recibido" ? CIERRE_SIN_TODO : CIERRE_SIN_UN_DATO), undefined, dependencias);
  }
  let conversacion: Conversacion | undefined;
  const mensajes = historial(pedido);

  for (let vuelta = 0; vuelta < MAXIMO_DE_VUELTAS; vuelta++) {
    const respuesta = await dependencias.modelo.completar({
      sistema: armarPromptDelPedido(pedido),
      mensajes,
      herramientas: nombresDeHerramientasDelPedido,
      // Así lo que dijo queda anotado antes de que el modelo le responda.
      ...(mensajes.at(-1)?.rol === "usuario" && { herramientaObligatoria: "anotar_datos" as const }),
    });
    pedido = auditar(pedido, dependencias, "uso_de_modelo", { proposito: "pedido_de_datos", ...respuesta.uso });
    if (respuesta.tipo === "texto") {
      // A veces escribe la llamada, «[Llamada a anotar_datos…]», en vez de hacerla: se le vuelve a preguntar.
      if (NOMBRA_UNA_HERRAMIENTA.test(respuesta.texto) || (respuesta.texto.trim() && !sinMarcasInternas(respuesta.texto))) continue;
      const texto = respuesta.texto.trim() || (pedido.estado === "derivado" ? DESPEDIDA : "");
      if (texto) return cerrar(pedido, texto, conversacion, dependencias);
      break;
    }
    mensajes.push({ rol: "asistente_llama", llamadas: respuesta.llamadas, original: respuesta.original });
    for (const llamada of respuesta.llamadas) {
      const ejecucion = await ejecutar(llamada, pedido, dependencias);
      pedido = ejecucion.pedido;
      conversacion = ejecucion.conversacion ?? conversacion;
      mensajes.push({ rol: "resultado", llamadaId: llamada.id, nombre: llamada.nombre, resultado: ejecucion.resultado });
    }
    if (pedido.estado === "ajeno") return { pedido };
    // El cierre no lo redacta el modelo: no puede prometer nada ni adelantar si califica.
    if (pedido.estado === "recibido") {
      const cierre = pedido.auditoria.at(-1)?.tipo === "derivacion" ? CIERRE_SIN_TODO : CIERRE;
      return cerrar(pedido, presentado(pedido, cierre), undefined, dependencias);
    }
    if (pedido.estado === "derivado" && SIN_UN_DATO.has(pedido.auditoria.at(-1)?.detalle.causa)) {
      return cerrar(pedido, presentado(pedido, CIERRE_SIN_UN_DATO), undefined, dependencias);
    }
  }
  // El modelo no cerró una respuesta: nadie queda esperando en silencio.
  if (pedido.estado !== "derivado") pedido = await derivar(pedido, "El agente no pudo responder", "error", dependencias);
  return cerrar(pedido, DESPEDIDA, undefined, dependencias);
}

function registrarEntrante(pedido: PedidoDeDatos, { texto, archivos = [] }: { texto: string; archivos?: Archivo[] }, at: Date): PedidoDeDatos {
  const limpio = separarIdentificadores(texto);
  const ultimo = archivos.at(-1);
  const mensaje = { direccion: "entrante" as const, texto: limpio.texto, at, ...(ultimo && { archivoId: ultimo.id }) };
  const registrado = { ...pedido, mensajes: [...pedido.mensajes, mensaje], archivos: [...pedido.archivos, ...archivos] };
  return pedido.estado === "pidiendo" ? conDatos(registrado, { cuil: limpio.cuil }) : registrado;
}

const NO_SE_ESCUCHO = "[el audio llegó pero no se pudo escuchar]";
const LETRAS_DE_UN_AUDIO = 4000;

function esAudio({ tipoMime }: Archivo): boolean {
  return tipoMime.startsWith("audio/");
}

async function escucharAudios(pedido: PedidoDeDatos, audios: Archivo[], dependencias: DependenciasDelPedido): Promise<PedidoDeDatos> {
  const escuchados = await Promise.allSettled(audios.map(async (audio) => dependencias.transcriptor?.transcribir(audio)));
  return escuchados.reduce((parcial, escuchado) => {
    const transcripcion = escuchado.status === "fulfilled" ? escuchado.value : undefined;
    if (!transcripcion) return conMarca(parcial, NO_SE_ESCUCHO);
    const auditado = auditar(parcial, dependencias, "uso_de_modelo", { proposito: "transcripcion", ...transcripcion.uso });
    if (!transcripcion.texto) return conMarca(auditado, NO_SE_ESCUCHO);
    const { texto, cuil } = separarIdentificadores(transcripcion.texto.slice(0, LETRAS_DE_UN_AUDIO));
    const dicho = conMarca(auditado, `[dijo en el audio] ${texto}`);
    // Un número dictado se puede entender mal: se confirma, como lo leído de una foto.
    return cuil && dicho.estado === "pidiendo" ? conLoLeido(dicho, [{ cuil }]) : dicho;
  }, pedido);
}

// Nexo avisa por escrito lo que mandó la persona, aunque no pase el archivo: los audios no los pasa y una bajada puede fallar.
function avisarLoQueNoLlego(pedido: PedidoDeDatos, texto: string, audios: Archivo[], archivos: Archivo[]): PedidoDeDatos {
  const conAudio = !audios.length && texto.includes("[Mandó un audio]") ? conMarca(pedido, NO_SE_ESCUCHO) : pedido;
  return !archivos.length && /\[Mandó (una imagen|un documento|un video)\]/.test(texto) ? conMarca(conAudio, SIN_DATOS) : conAudio;
}

const SE_LEYO = "[se leyeron datos del archivo: anotar_datos te dice cuáles]";
const SIN_DATOS = "[el archivo no se pudo leer o no trae los datos que faltan]";

async function leerArchivos(pedido: PedidoDeDatos, archivos: Archivo[], dependencias: DependenciasDelPedido): Promise<PedidoDeDatos> {
  const { lectorDeDatos } = dependencias;
  if (!archivos.length || !lectorDeDatos || pedido.estado !== "pidiendo") return pedido;
  const lecturas = await Promise.allSettled(archivos.map((archivo) => lectorDeDatos.leer(archivo)));
  const leidas = lecturas.flatMap((lectura) => (lectura.status === "fulfilled" ? [lectura.value] : []));
  const fallas = lecturas.flatMap((lectura) => (lectura.status === "rejected" ? [lectura.reason] : []));
  // Sin esto, un lector caído se ve igual que una foto borrosa. Del error va sólo el tipo.
  for (const falla of fallas) console.error(`Gestión ${pedido.id}: falló la lectura de un archivo (${falla instanceof Error ? falla.name : "desconocido"})`);
  const auditado = leidas.reduce((parcial, { uso }) => auditar(parcial, dependencias, "uso_de_modelo", { proposito: "lectura_de_datos", ...uso }), pedido);
  const leido = conLoLeido(auditado, leidas.map(({ datos }) => datos));
  return conMarca(leido, leidas.some(({ datos }) => Object.keys(datos).length) && leido.leido ? SE_LEYO : SIN_DATOS);
}

const AVISOS_DE_ARCHIVO = /\[Mandó (?:un audio|una imagen|un documento|un video)\]/g;

// Ya se le pidió que lo escriba y volvió a mandar algo que no sirve, sin escribir nada: una persona sí puede abrirlo.
function insisteConArchivosQueNoSirven({ mensajes }: PedidoDeDatos): boolean {
  const ultimos = mensajes.filter((m) => m.direccion === "entrante").slice(-2);
  return ultimos.length === 2 && ultimos.every(({ texto }) => noSirvio(texto));
}

// Sólo archivos sin nada útil: un CUIL escrito al lado deja su marca, y un archivo leído también.
function noSirvio(texto: string): boolean {
  const resto = texto.replace(AVISOS_DE_ARCHIVO, "").replaceAll(SIN_DATOS, "").replaceAll(NO_SE_ESCUCHO, "").trim();
  return !resto && (texto.includes(SIN_DATOS) || texto.includes(NO_SE_ESCUCHO));
}

function conMarca(pedido: PedidoDeDatos, marca: string): PedidoDeDatos {
  return { ...pedido, mensajes: pedido.mensajes.map((m, i) => (i === pedido.mensajes.length - 1 ? { ...m, texto: `${m.texto} ${marca}`.trim() } : m)) };
}

function historial(pedido: PedidoDeDatos): MensajeParaElModelo[] {
  return pedido.mensajes.slice(-MENSAJES_QUE_VE_EL_MODELO).map((m) =>
    m.direccion === "saliente" ? { rol: "asistente", texto: m.texto } : { rol: "usuario", texto: `${m.texto}${m.archivoId ? " [mandó un archivo]" : ""}`.trim() },
  );
}

async function ejecutar(llamada: LlamadaAHerramienta, pedido: PedidoDeDatos, dependencias: DependenciasDelPedido): Promise<Ejecucion> {
  const rechazar = (error: string): Ejecucion => ({ pedido: auditar(pedido, dependencias, "herramienta_rechazada", { herramienta: llamada.nombre, error }), resultado: { error } });
  if (pedido.estado === "derivado") return { pedido, resultado: { resultado: "derivado", indicacion: "Ya lo sigue una persona." } };

  if (llamada.nombre === "pasar_a_persona") {
    // Un segundo pase en la misma respuesta: Nexo ya lo sigue.
    if (TERMINADOS.has(pedido.estado)) return { pedido, resultado: { resultado: pedido.estado, indicacion: "Ya se pasó." } };
    const argumentos = herramientasDelPedido.pasar_a_persona.argumentos.safeParse(llamada.argumentos ?? {});
    if (!argumentos.success) return rechazar("Argumentos inválidos");
    return { pedido: await derivar(pedido, argumentos.data.motivo, causaQueCorresponde(pedido, argumentos.data.causa), dependencias), resultado: { resultado: "derivado" } };
  }
  if (llamada.nombre !== "anotar_datos") return rechazar("No existe esa herramienta");
  if (pedido.estado !== "pidiendo") return { pedido, resultado: { resultado: pedido.estado, indicacion: "Ya se evaluó: no se vuelve a evaluar por este chat." } };
  const argumentos = herramientasDelPedido.anotar_datos.argumentos.safeParse(comoEnLasListas(llamada.argumentos));
  if (!argumentos.success) return rechazar("Algún valor no está en la lista: elegí uno de los permitidos o no lo anotes.");
  const { organismo, confirmaLoLeido, consultaPorSuCredito, ...resto } = argumentos.data;
  const seHablo = pedido.mensajes.some(hablaDeQuienLePaga);
  const anotado = conDatos(pedido, sinLoNoConfirmado(pedido, { ...resto, ...(seHablo && { organismo }) }, confirmaLoLeido));
  // Lo que falta para un crédito nuevo no le sirve: lo atiende cobros con lo que ya dijo.
  if (consultaPorSuCredito) return { pedido: await derivar(confirmaLoLeido && contestoLoLeido(anotado) ? confirmado(anotado) : anotado, "Consulta por un crédito que ya tiene", "cobros", dependencias), resultado: { resultado: "derivado" } };
  return anotado.leido ? seguirConLoLeido(anotado, confirmaLoLeido, dependencias) : precalificar(anotado, dependencias);
}

// Con estas causas Nexo rechaza solo. Si ya contó que tiene un sueldo o un haber formal, el modelo entendió mal: que lo vea
// una persona.
function causaQueCorresponde({ datos }: PedidoDeDatos, causa: CausaDePase = "otra_consulta"): CausaDePase {
  const rechaza = causa === "sin_recibo" || causa === "solo_asignaciones";
  return rechaza && datos.situacionLaboral && !SIN_HABER_FORMAL.has(datos.situacionLaboral) ? "no_puede_dar_un_dato" : causa;
}

// «Jubilado municipal provincial» no dice quién le paga: puede ser la caja de la provincia o una municipal.
function hablaDeQuienLePaga({ texto, direccion }: PedidoDeDatos["mensajes"][number]): boolean {
  if (direccion === "saliente" && LO_PREGUNTA.test(texto)) return true;
  return NOMBRA_QUIEN_LE_PAGA.test(texto) || (JUBILADO_DE.test(texto) && !MUNICIPAL.test(texto));
}

const NOMBRA_UNA_HERRAMIENTA = /anotar_datos|pasar_a_persona/;

const PREGUNTAS_POR_LO_LEIDO = 2;
const REPREGUNTA = "Todavía no dijo si está bien. Si en su último mensaje dijo que sí o repitió esos mismos datos, volvé a llamar a anotar_datos con confirmaLoLeido true. Si no, contestale lo que haya preguntado o avisale lo que no se pudo leer o escuchar, y volvé a preguntarle si esos datos están bien y si son suyos. No pidas ningún otro dato todavía.";

// Ya se le preguntó si lo leído está bien, en un mensaje anterior.
function contestoLoLeido({ leido, mensajes }: PedidoDeDatos): boolean {
  return leido?.preguntadoEn !== undefined && mensajes.length > leido.preguntadoEn;
}

async function seguirConLoLeido(pedido: PedidoDeDatos, confirma: boolean | undefined, dependencias: DependenciasDelPedido): Promise<Ejecucion> {
  const { preguntadoEn, repreguntadoEn, veces = 0 } = pedido.leido ?? {};
  const turno = pedido.mensajes.length;
  const contesto = preguntadoEn !== undefined && contestoLoLeido(pedido);
  if (contesto && confirma) return precalificar(confirmado(pedido), dependencias);
  // Dijo que no, o ya se le preguntó dos veces: se le piden los datos como siempre.
  if (contesto && (confirma === false || (veces >= PREGUNTAS_POR_LO_LEIDO && repreguntadoEn !== turno))) return precalificar(descartarLoLeido(pedido), dependencias);
  const agrega = loQueAgrega(pedido);
  if (!Object.keys(agrega).length) return precalificar(sinLoLeido(pedido), dependencias);
  return {
    pedido: { ...pedido, leido: { datos: agrega, preguntadoEn: contesto ? preguntadoEn : turno, veces: [preguntadoEn, repreguntadoEn].includes(turno) ? veces : veces + 1, ...(contesto && { repreguntadoEn: turno }) } },
    resultado: { resultado: "confirmar", leido: describir(agrega), indicacion: contesto ? REPREGUNTA : "Contale en una frase lo que leíste de su archivo o el CUIL que entendiste de su audio, y preguntale si está bien y si es suyo. No pidas ningún otro dato todavía." },
  };
}

// Las listas de Nexo van sin tildes («Policia») y el modelo a veces las pone: vale igual.
const VALORES = new Map<string, string>([...SITUACIONES_DECLARABLES, ...PROVINCIAS, ...BANCOS, ...ORGANISMOS].map((valor) => [sinTildes(valor), valor]));

function comoEnLasListas(argumentos: unknown): unknown {
  if (typeof argumentos !== "object" || argumentos === null) return argumentos ?? {};
  return Object.fromEntries(Object.entries(argumentos).map(([campo, valor]) => [campo, typeof valor === "string" ? (VALORES.get(sinTildes(valor)) ?? valor) : valor]));
}

function sinTildes(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

async function precalificar(pedido: PedidoDeDatos, dependencias: DependenciasDelPedido): Promise<Ejecucion> {
  // Nexo no conoce «Jubilado» a secas: sin quién le paga no hay qué consultarle.
  if (faltaQuienLePaga(pedido.datos)) return pedir(pedido, "organismo", dependencias);
  if (pensionSinRegla(pedido.datos)) return { pedido: await derivar(pedido, "Cobra una pensión de una caja municipal o de una fuerza federal: hay que ver si corresponde", "otra_consulta", dependencias), resultado: { resultado: "derivado" } };
  let precalificacion: Precalificacion;
  try {
    precalificacion = await dependencias.precalificador.precalificar(pedido.id, pedido.datos);
  } catch {
    precalificacion = { tipo: "derivar", motivo: "No se pudo consultar a Nexo" };
  }
  const auditado = auditar(pedido, dependencias, "precalificacion", { resultado: precalificacion.tipo, ...(precalificacion.tipo === "faltan" && { faltan: precalificacion.campos }) });
  switch (precalificacion.tipo) {
    case "faltan":
      return pedir(auditado, precalificacion.campos[0], dependencias);
    case "recibida":
      return { pedido: { ...auditado, estado: "recibido" }, resultado: { resultado: "recibida" } };
    case "ajeno":
      return { pedido: { ...auditado, estado: "ajeno" }, resultado: { resultado: "ajeno" } };
    case "califica": {
      const calificado = { ...auditado, estado: "calificado" as const };
      return { pedido: calificado, resultado: { resultado: "califica" }, conversacion: nuevaConversacion(pedido.id, pedido.chatId, precalificacion.ficha) };
    }
    case "no_califica":
      return { pedido: { ...auditado, estado: "no_califica" }, resultado: { resultado: "no_califica", mensaje: precalificacion.mensaje } };
    case "derivar":
      return { pedido: await derivar(auditado, precalificacion.motivo, "error", dependencias), resultado: { resultado: "derivado" } };
  }
}

function pedir(pedido: PedidoDeDatos, campo: CampoDelPedido, dependencias: DependenciasDelPedido): Ejecucion {
  const { pregunta, paraQue, otraForma } = PREGUNTAS[campo];
  // Si intentó contestar y no sirvió, el modelo ya tiene qué decirle: otraForma lo confundiría.
  const veces = intentoContestar(pedido) ? 0 : vecesPedido(pedido, campo);
  return {
    pedido: auditar(pedido, dependencias, "dato_pedido", { campo, mensaje: pedido.mensajes.length }),
    resultado: { resultado: "falta", pedir: pregunta, paraQue, ...(veces && { yaSeLoPediste: veces, otraForma }) },
  };
}

function intentoContestar({ mensajes }: PedidoDeDatos): boolean {
  const texto = mensajes.at(-1)?.texto ?? "";
  return ["[CUIL inválido]", SIN_DATOS, NO_SE_ESCUCHO].some((marca) => texto.includes(marca));
}

// En cuántos mensajes anteriores se le pidió. En un mismo mensaje el modelo puede anotar más de una vez.
function vecesPedido({ auditoria, mensajes }: PedidoDeDatos, campo: CampoDelPedido): number {
  const pedidos = auditoria.filter((e) => e.tipo === "dato_pedido" && e.detalle.campo === campo && e.detalle.mensaje !== mensajes.length);
  return new Set(pedidos.map((e) => e.detalle.mensaje)).size;
}

function presentado(pedido: PedidoDeDatos, texto: string): string {
  return pedido.mensajes.some((m) => m.direccion === "saliente") ? texto : `${SALUDO} ${texto}`;
}

async function derivar(pedido: PedidoDeDatos, motivo: string, causa: CausaDePase, dependencias: DependenciasDelPedido): Promise<PedidoDeDatos> {
  const sigue = await pasarPorNexo(pedido, causa, dependencias);
  if (sigue === "nexo") return { ...auditar(pedido, dependencias, "derivacion", { destino: "nexo", motivo, causa }), estado: "recibido" };
  if (!sigue) await dependencias.crm.transferirConversacion(pedido.chatId, "vendedor", motivo);
  return { ...auditar(pedido, dependencias, "derivacion", { destino: "vendedor", motivo, causa }), estado: "derivado" };
}

// Si Nexo no está o falla, el pase lo hace el CRM: nadie queda sin atención.
async function pasarPorNexo(pedido: PedidoDeDatos, causa: CausaDePase, { precalificador }: DependenciasDelPedido): Promise<"persona" | "nexo" | undefined> {
  if (!precalificador.pasarAPersona) return undefined;
  try {
    return await precalificador.pasarAPersona(pedido.id, pedido.datos, causa);
  } catch {
    return undefined;
  }
}

function auditar(pedido: PedidoDeDatos, { reloj }: DependenciasDelPedido, tipo: "uso_de_modelo" | "herramienta_rechazada" | "precalificacion" | "derivacion" | "dato_sensible_omitido" | "dato_pedido", detalle: Record<string, unknown>): PedidoDeDatos {
  return conEventoDelPedido(pedido, { at: reloj.ahora(), tipo, detalle });
}

// «[CUIL recibido]» y similares son marcas para el modelo: la frase que las repita no sale.
function sinMarcasInternas(texto: string): string {
  if (!/\[[^\]]*\]/.test(texto)) return texto;
  const frases = texto.split(/(?<=[.!?])\s+/).filter((frase) => !/[[\]]/.test(frase));
  return frases.join(" ");
}

function cerrar(pedido: PedidoDeDatos, textoDelModelo: string, conversacion: Conversacion | undefined, dependencias: DependenciasDelPedido): ResultadoDelPedido {
  const { texto, omitidos } = omitirIdentificadores(sinMarcasInternas(textoDelModelo));
  const auditado = omitidos.length ? auditar(pedido, dependencias, "dato_sensible_omitido", { tipos: omitidos }) : pedido;
  const final = { ...auditado, mensajes: [...auditado.mensajes, { direccion: "saliente" as const, texto, at: dependencias.reloj.ahora() }] };
  if (!conversacion || final.estado !== "calificado") return { pedido: final, respuesta: texto };
  return { pedido: final, respuesta: texto, conversacion: { ...conversacion, mensajes: final.mensajes, archivos: final.archivos, auditoria: final.auditoria } };
}
