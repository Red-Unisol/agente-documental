import { HERRAMIENTA_CARGAR_ESCENARIO, nombresDeHerramientas } from "../dominio/agente/herramientas.js";
import { armarPromptDelSistema } from "../dominio/agente/prompt.js";
import { type Archivo, type Conversacion, conArchivo, conEvento, conMensaje } from "../dominio/conversacion/conversacion.js";
import { omitirIdentificadores } from "../dominio/conversacion/datos-sensibles.js";
import type { ConfiguracionDelAgente } from "../puertos/repositorios.js";
import type { Dependencias } from "./dependencias.js";
import { conocimientoDelConvenio } from "./conocimiento-por-convenio.js";
import { conCbuDelTexto } from "./datos-de-la-solicitud.js";
import { TEXTO_CON_LA_PLANTILLA, textoDelEnlace } from "./enlace-del-prestamo.js";
import { ejecutarHerramienta } from "./ejecutar-herramienta.js";
import { estadoParaElModelo, revisarElYaCargado } from "./recibo-ya-cargado.js";
import { siNoEstanAnalizando } from "./horario-de-analisis.js";
import { textoDeCorreccion } from "../dominio/solicitud/correccion.js";
import { type DatosParaLaSolicitud, textoDeDatos } from "../dominio/solicitud/datos.js";
import { conHistorialResumidoSiHaceFalta, historialParaElModelo, sinMarcaDelEquipo } from "./historial.js";

const MAXIMO_DE_VUELTAS = 6;

export interface MensajeEntrante {
  conversacionId: string;
  texto: string;
  // Un mensaje puede traer más de un archivo (el DNI por un lado y el recibo por otro).
  archivos?: Archivo[];
  // Cuándo lo escribió, si el agente lo atiende más tarde: de ahí corren las 24 horas de WhatsApp.
  enviado?: Date;
}

export type ResultadoDeAtencion =
  | { tipo: "respondio"; texto: string; conversacion: Conversacion }
  | { tipo: "silencio"; motivo: string; conversacion: Conversacion };

export async function atenderMensaje(entrante: MensajeEntrante, dependencias: Dependencias): Promise<ResultadoDeAtencion> {
  const existente = await dependencias.conversaciones.obtener(entrante.conversacionId);
  if (!existente) throw new Error(`No existe la conversación ${entrante.conversacionId}`);
  if (existente.estado === "derivada") return { tipo: "silencio", motivo: "La conversación ya fue derivada a una persona", conversacion: existente };

  const configuracion = await dependencias.configuracion.obtener();
  const registrada = await conCbuDelTexto(registrarEntrante(existente, entrante, entrante.enviado ?? dependencias.reloj.ahora()), entrante.texto, dependencias);
  const conversacion = await conHistorialResumidoSiHaceFalta(registrada, dependencias);
  const resultado = await conversar(conversacion, configuracion, dependencias);
  await dependencias.conversaciones.guardar(resultado.conversacion);
  return resultado;
}

function registrarEntrante(conversacion: Conversacion, entrante: MensajeEntrante, at: Date): Conversacion {
  const archivos = entrante.archivos ?? [];
  const conArchivos = archivos.reduce(conArchivo, conversacion);
  const ultimo = archivos.at(-1);
  return conMensaje(conArchivos, { direccion: "entrante" as const, texto: entrante.texto, at, ...(ultimo && { archivoId: ultimo.id }) });
}

async function conversar(recibida: Conversacion, configuracion: ConfiguracionDelAgente, dependencias: Dependencias): Promise<ResultadoDeAtencion> {
  const estado = await estadoDeLaNegociacion(recibida, dependencias);
  const { conversacion: revisada, aviso } = await revisarElYaCargado(recibida, estado, configuracion, dependencias);
  // Recién aceptado: si en este mensaje escribió el CBU, también se toma.
  const inicial = aviso ? await conCbuDelTexto(revisada, recibida.mensajes.at(-1)?.texto ?? "", dependencias) : revisada;
  // Aceptado o derivado, la negociación ya cambió de etapa: se guarda antes de seguir, por si falla la respuesta.
  if (aviso && inicial.estado !== "activa") await dependencias.conversaciones.guardar(inicial);
  const sistema = armarPromptDelSistema({
    bloques: configuracion.bloques,
    escenarios: configuracion.escenarios,
    ficha: inicial.ficha,
    negociacion: estado && estadoParaElModelo(inicial, estado),
    reciboYaCargado: aviso,
    conocimiento: conocimientoDelConvenio(inicial.ficha),
    ...(inicial.solicitud && {
      datosDeLaSolicitud: situacionDeLaSolicitud(inicial, inicial.solicitud, dependencias.reloj.ahora()),
    }),
    corrigiendo: inicial.estado === "corrigiendo",
    hoy: dependencias.reloj.ahora(),
    diaDeGracia: configuracion.reglas.diaDeGracia,
  });
  const mensajes = historialParaElModelo(inicial);
  let conversacion = inicial;

  for (let vuelta = 0; vuelta < MAXIMO_DE_VUELTAS; vuelta++) {
    const primeraVuelta = vuelta === 0;
    const respuesta = await dependencias.modelo.completar({
      sistema,
      mensajes,
      herramientas: nombresDeHerramientas,
      ...(primeraVuelta && { herramientaObligatoria: HERRAMIENTA_CARGAR_ESCENARIO }),
    });
    conversacion = conEvento(conversacion, { at: dependencias.reloj.ahora(), tipo: "uso_de_modelo", detalle: { proposito: "conversacion", ...respuesta.uso } });
    if (respuesta.tipo === "texto") return responder(conversacion, respuesta.texto, dependencias.reloj.ahora());

    mensajes.push({ rol: "asistente_llama", llamadas: respuesta.llamadas, original: respuesta.original });
    for (const llamada of respuesta.llamadas) {
      const ejecucion = await ejecutarHerramienta(llamada, { conversacion, configuracion, dependencias });
      const recienDerivada = ejecucion.conversacion.estado === "derivada" && conversacion.estado !== "derivada";
      conversacion = ejecucion.conversacion;
      // El chat pasa aunque falle la respuesta: la derivación se guarda ya.
      if (recienDerivada) await dependencias.conversaciones.guardar(conversacion);
      mensajes.push({ rol: "resultado", llamadaId: llamada.id, nombre: llamada.nombre, resultado: ejecucion.resultado });
    }
  }
  return { tipo: "silencio", motivo: "El modelo no llegó a una respuesta", conversacion };
}

function situacionDeLaSolicitud(conversacion: Conversacion, solicitud: DatosParaLaSolicitud, ahora: Date): string {
  if (conversacion.estado === "derivada") return "La solicitud ya la sigue una persona de Red Unisol. Mandá un solo mensaje de cierre: que recibiste lo que mandó y que lo va a contactar una persona. No pidas nada.";
  if (conversacion.estado === "juntando_datos") return textoDeDatos(solicitud);
  if (conversacion.estado === "corrigiendo" && conversacion.correccion) return textoDeCorreccion(conversacion.correccion);
  if (conversacion.cierre?.motivo === "rechazada") return "El equipo de análisis no aprobó la solicitud y ya se le avisó por este chat. Terminó: no pidas nada (E23).";
  if (conversacion.cierre) return "El socio avisó que no quería seguir y la solicitud quedó cerrada. No pidas nada. Si ahora dice que sí la quiere, derivá al vendedor.";
  if (conversacion.enlace) return textoDelEnlace(conversacion.enlace, ahora);
  if (conversacion.plantilla) return TEXTO_CON_LA_PLANTILLA;
  return `Ya están (o se dejaron de esperar): la solicitud pasó a análisis. No pidas más datos.${siNoEstanAnalizando(ahora)}`;
}

// Si el CRM no contesta, el agente sigue atendiendo con la ficha: sólo no puede responder consultas sobre la negociación.
async function estadoDeLaNegociacion(conversacion: Conversacion, dependencias: Dependencias) {
  try {
    return await dependencias.crm.estadoDeNegociacion(conversacion.ficha.negociacionId);
  } catch {
    return undefined;
  }
}

// Si el modelo derivó y no dijo nada, el socio igual tiene que enterarse de que alguien lo va a seguir.
const DESPEDIDA_AL_DERIVAR = "Una persona de Red Unisol te va a contactar para seguir.";

function responder(conversacion: Conversacion, textoDelModelo: string, at: Date): ResultadoDeAtencion {
  const textoBase = sinMarcaDelEquipo(textoDelModelo) || (conversacion.estado === "derivada" ? DESPEDIDA_AL_DERIVAR : "");
  if (!textoBase) return { tipo: "silencio", motivo: "El modelo devolvió una respuesta vacía", conversacion };
  const { texto, omitidos } = omitirIdentificadores(textoBase);
  const auditada = omitidos.length ? conEvento(conversacion, { at, tipo: "dato_sensible_omitido", detalle: { tipos: omitidos } }) : conversacion;
  return { tipo: "respondio", texto, conversacion: conMensaje(auditada, { direccion: "saliente", texto, at }) };
}
