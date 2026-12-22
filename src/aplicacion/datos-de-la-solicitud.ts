import { type Conversacion, conEvento } from "../dominio/conversacion/conversacion.js";
import { cbuEnTexto, cbusEnTexto, type DatosParaLaSolicitud, datosFaltantes, ocultarCbus, textoDeDatos } from "../dominio/solicitud/datos.js";
import type { Dependencias } from "./dependencias.js";
import type { ResultadoDeHerramienta } from "./ejecutar-herramienta.js";

// Cuánto espera el agente el CBU y el domicilio antes de pasar el chat igual, con lo que tenga: el chat
// nunca queda con el bot sin nadie que lo siga.
export const ESPERA_DE_DATOS_MS = 2 * 60 * 60 * 1000;

// Con todo lo que juntó (o porque se venció la espera): deja lista la solicitud y el chat pasa al vendedor.
// Si el chat ya lo tomó una persona ("persona"), sólo deja lista la solicitud: el chat no se pasa a nadie.
export async function completarDatos(conversacion: Conversacion, dependencias: Dependencias, motivo: "completos" | "vencido" | "persona"): Promise<Conversacion> {
  const datos = conversacion.solicitud;
  if (!datos || conversacion.estado !== "juntando_datos") return conversacion;
  const recibo = conversacion.archivos.find((a) => a.id === datos.reciboArchivoId);
  const constancia = datos.constanciaArchivoId ? conversacion.archivos.find((a) => a.id === datos.constanciaArchivoId) : undefined;
  if (recibo) {
    await dependencias.crm.prepararSolicitud(conversacion.ficha.negociacionId, {
      recibo,
      datos: datos.recibo,
      ...(datos.cbu && { cbu: datos.cbu }),
      ...(constancia && { constancia }),
      ...(datos.domicilio && { domicilio: { ...datos.domicilio, provincia: conversacion.ficha.provincia } }),
    });
  }
  if (motivo !== "persona") await dependencias.crm.pasarParaLaOferta(conversacion.chatId);
  const evento = { at: dependencias.reloj.ahora(), tipo: "accion_crm" as const, detalle: { accion: "datos_para_la_solicitud", motivo, faltan: datosFaltantes(datos) } };
  return { ...conEvento(conversacion, evento), estado: "documentacion_cargada" };
}

// Guarda lo nuevo y, si ya no falta nada, completa. El resultado le dice al modelo qué pedir o que cierre.
export async function conDatos(conversacion: Conversacion, datos: DatosParaLaSolicitud, dependencias: Dependencias, nota: string): Promise<ResultadoDeHerramienta> {
  const actualizada: Conversacion = { ...conversacion, solicitud: datos };
  if (datosFaltantes(datos).length) return { conversacion: actualizada, resultado: { ok: true, nota, efecto: textoDeDatos(datos) } };
  return {
    conversacion: await completarDatos(actualizada, dependencias, "completos"),
    resultado: { ok: true, nota, efecto: "Ya están todos los datos: la solicitud quedó cargada y pasa a análisis. Agradecele y avisale que lo va a contactar una persona de Red Unisol, sin prometer plazos." },
  };
}

// El CBU escrito en el chat lo toma el sistema, no el modelo: un dígito mal copiado manda la plata a otra cuenta.
// En el mensaje guardado el CBU se reemplaza por una marca: no viaja al modelo en los mensajes siguientes.
export async function conCbuDelTexto(conversacion: Conversacion, texto: string, dependencias: Dependencias): Promise<Conversacion> {
  const datos = conversacion.solicitud;
  if (conversacion.estado !== "juntando_datos" || !datos || cbusEnTexto(texto).length === 0) return conversacion;
  const oculta = conUltimoMensaje(conversacion, ocultarCbus(texto));
  const cbu = cbuEnTexto(texto);
  if (!cbu || datos.cbu) return oculta;
  const evento = { at: dependencias.reloj.ahora(), tipo: "accion_crm" as const, detalle: { accion: "cbu_escrito" } };
  return (await conDatos(conEvento(oculta, evento), { ...datos, cbu }, dependencias, "")).conversacion;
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
