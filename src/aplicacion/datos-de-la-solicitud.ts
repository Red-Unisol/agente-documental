import { type Conversacion, conEvento } from "../dominio/conversacion/conversacion.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";
import { cbuNuevoEnTexto, cbusEnTexto, type DatosParaLaSolicitud, datosFaltantes, marcarCbus, textoDeDatos } from "../dominio/solicitud/datos.js";
import { pedidosPendientes } from "../dominio/solicitud/correccion.js";
import { conCorreccion } from "./correccion-de-riesgo.js";
import type { Dependencias } from "./dependencias.js";
import type { ResultadoDeHerramienta } from "./ejecutar-herramienta.js";
import { siNoEstanAnalizando } from "./horario-de-analisis.js";

// El agente es el vendedor: no pasa el chat a nadie. Si faltan datos, a las 4 horas le recuerda lo que falta
// (sólo en horario de 9 a 21) y, si a las 24 horas sigue faltando, crea la solicitud con lo que tenga.
export const RECORDATORIO_DE_DATOS_MS = 4 * 60 * 60 * 1000;
export const ESPERA_DE_DATOS_MS = 24 * 60 * 60 * 1000;

// Con todo lo que juntó, porque se venció la espera o porque una persona tomó el chat: crea la solicitud.
// Una conversación de prueba no crea solicitudes.
export async function completarDatos(conversacion: Conversacion, dependencias: Dependencias, motivo: "completos" | "vencido" | "persona"): Promise<Conversacion> {
  const datos = conversacion.solicitud;
  if (!datos || conversacion.estado !== "juntando_datos") return conversacion;
  const recibo = conversacion.archivos.find((a) => a.id === datos.reciboArchivoId);
  const constancia = datos.constanciaArchivoId ? conversacion.archivos.find((a) => a.id === datos.constanciaArchivoId) : undefined;
  const domicilio = datos.domicilio ?? datos.domicilioAConfirmar;
  if (recibo && !esDePrueba(conversacion)) {
    await dependencias.crm.crearSolicitud(conversacion.ficha.negociacionId, {
      recibo,
      ...(motivo !== "persona" && { chatId: conversacion.chatId }),
      datos: datos.recibo,
      ...(datos.cbu && { cbu: datos.cbu }),
      ...(datos.email && { email: datos.email }),
      ...(constancia && { constancia }),
      ...(domicilio && { domicilio: { ...domicilio, provincia: conversacion.ficha.provincia } }),
    });
  }
  const evento = { at: dependencias.reloj.ahora(), tipo: "accion_crm" as const, detalle: { accion: "datos_para_la_solicitud", motivo, faltan: datosFaltantes(datos) } };
  return { ...conEvento(conversacion, evento), estado: "documentacion_cargada" };
}

// Guarda lo nuevo y, si ya no falta nada, completa. El resultado le dice al modelo qué pedir o que cierre.
export async function conDatos(conversacion: Conversacion, datos: DatosParaLaSolicitud, dependencias: Dependencias, nota: string): Promise<ResultadoDeHerramienta> {
  const actualizada: Conversacion = { ...conversacion, solicitud: datos };
  if (datosFaltantes(datos).length) return { conversacion: actualizada, resultado: { ok: true, nota, efecto: textoDeDatos(datos) } };
  return {
    conversacion: await completarDatos(actualizada, dependencias, "completos"),
    resultado: { ok: true, nota, efecto: `Ya están todos los datos: la solicitud quedó cargada y pasa a análisis. Agradecele y avisale que el equipo de Red Unisol la va a revisar y le va a avisar por este chat cómo sigue, sin prometer plazos.${siNoEstanAnalizando(dependencias.reloj.ahora())}` },
  };
}

// El CBU escrito en el chat lo toma el sistema, no el modelo: un dígito mal copiado manda la plata a otra cuenta.
// El mensaje queda como lo escribió, con una marca al lado que le dice al modelo si ese número quedó guardado o no.
export async function conCbuDelTexto(conversacion: Conversacion, texto: string, dependencias: Dependencias): Promise<Conversacion> {
  if (cbusEnTexto(texto).length === 0) return conversacion;
  const { estado, solicitud, correccion } = conversacion;
  const tomado = { at: dependencias.reloj.ahora(), tipo: "accion_crm" as const, detalle: { accion: "cbu_escrito" } };
  const marcada = (guardado?: string) => conUltimoMensaje(conversacion, marcarCbus(texto, guardado));
  if (estado === "corrigiendo" && correccion && pedidosPendientes(correccion).includes("cbu")) {
    const cbu = cbuNuevoEnTexto(texto);
    return cbu ? (await conCorreccion(conEvento(marcada(cbu), tomado), { ...correccion, cbu }, dependencias, "")).conversacion : marcada();
  }
  if (estado === "juntando_datos" && solicitud) {
    const cbu = cbuNuevoEnTexto(texto, solicitud.cbu);
    if (!cbu) return marcada(solicitud.cbu);
    // Si ya había uno, lo está corrigiendo: la constancia del anterior no va.
    const { constanciaArchivoId: _anterior, ...sinConstancia } = solicitud;
    return (await conDatos(conEvento(marcada(cbu), tomado), { ...sinConstancia, cbu }, dependencias, "")).conversacion;
  }
  // Antes del recibo o con la solicitud ya enviada no se guarda en ningún lado: lo tiene que cambiar una persona.
  return marcada(correccion?.cbu ?? solicitud?.cbu);
}

function conUltimoMensaje(conversacion: Conversacion, texto: string): Conversacion {
  const ultimo = conversacion.mensajes.at(-1);
  if (!ultimo) return conversacion;
  return { ...conversacion, mensajes: [...conversacion.mensajes.slice(0, -1), { ...ultimo, texto }] };
}

// Las conversaciones que esperan datos desde hace más de la espera.
export function datosVencidos(conversacion: Conversacion, ahora: Date): boolean {
  if (conversacion.estado !== "juntando_datos" || !conversacion.solicitud) return false;
  return ahora.getTime() - new Date(conversacion.solicitud.desde).getTime() >= ESPERA_DE_DATOS_MS;
}

// Las que esperan datos desde hace 4 horas, sin recordatorio todavía, y es horario de escribirle (9 a 21, Argentina).
export function tocaRecordatorio(conversacion: Conversacion, ahora: Date): boolean {
  if (conversacion.estado !== "juntando_datos" || !conversacion.solicitud || conversacion.solicitud.recordatorio) return false;
  return ahora.getTime() - new Date(conversacion.solicitud.desde).getTime() >= RECORDATORIO_DE_DATOS_MS && esHorarioDeEscribir(ahora);
}

// De 9 a 21, hora de Argentina.
export function esHorarioDeEscribir(ahora: Date): boolean {
  const hora = (ahora.getUTCHours() + 21) % 24;
  return hora >= 9 && hora < 21;
}

// El recordatorio queda en la conversación como un mensaje del agente.
export function conRecordatorio(conversacion: Conversacion, texto: string, at: Date): Conversacion {
  if (!conversacion.solicitud) return conversacion;
  const conMensaje = { ...conversacion, mensajes: [...conversacion.mensajes, { direccion: "saliente" as const, texto, at }] };
  return conEvento({ ...conMensaje, solicitud: { ...conversacion.solicitud, recordatorio: at.toISOString() } }, { at, tipo: "accion_crm", detalle: { accion: "recordatorio_de_datos", faltan: datosFaltantes(conversacion.solicitud) } });
}
