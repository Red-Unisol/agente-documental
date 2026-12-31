import { HERRAMIENTA_CARGAR_ESCENARIO, nombresDeHerramientas } from "../dominio/agente/herramientas.js";
import { esDePrueba } from "../dominio/conversacion/nota-de-prueba.js";
import { tieneNotaInterna } from "../dominio/agente/nota-interna.js";
import { prometeContacto } from "../dominio/agente/promesa-de-contacto.js";
import { armarPromptDelSistema } from "../dominio/agente/prompt.js";
import { type Archivo, type Conversacion, conArchivo, conEvento, conMensaje } from "../dominio/conversacion/conversacion.js";
import type { PeticionAlModelo, RespuestaDelModelo } from "../puertos/modelo-conversacional.js";
import type { ConfiguracionDelAgente } from "../puertos/repositorios.js";
import type { Dependencias } from "./dependencias.js";
import { conocimientoDelConvenio } from "./conocimiento-por-convenio.js";
import { completarDatos, conCbuDelTexto } from "./datos-de-la-solicitud.js";
import { TEXTO_CON_LA_PLANTILLA, textoDelEnlace } from "./enlace-del-prestamo.js";
import { ejecutarHerramienta } from "./ejecutar-herramienta.js";
import { estadoParaElModelo, revisarElYaCargado } from "./recibo-ya-cargado.js";
import { atiendenPersonas, HORARIO, siNoEstanAnalizando } from "./horario-de-analisis.js";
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
  const recibida = registrarEntrante(existente, entrante, entrante.enviado ?? dependencias.reloj.ahora());
  let registrada: Conversacion;
  try {
    registrada = await conCbuDelTexto(recibida, entrante.texto, dependencias);
  } catch (error) {
    console.error(`Chat ${recibida.chatId}: no se pudo guardar el CBU: ${error instanceof Error ? error.message : String(error)}`);
    const resultado = await conUnaPersona(recibida, "El agente no pudo guardar el CBU que escribió: está en el chat", configuracion, dependencias);
    await dependencias.conversaciones.guardar(resultado.conversacion);
    return resultado;
  }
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
  let yaSeCorrigio = false;
  let yaSeSacoLaNota = false;
  const derivar = async (motivo: string) => conDerivacion(conversacion, motivo, configuracion, dependencias);
  const conPersona = (motivo: string) => conUnaPersona(conversacion, motivo, configuracion, dependencias);

  for (let vuelta = 0; vuelta < MAXIMO_DE_VUELTAS; vuelta++) {
    const primeraVuelta = vuelta === 0;
    const respuesta = await consultar({
      sistema,
      mensajes,
      herramientas: nombresDeHerramientas,
      ...(primeraVuelta && { herramientaObligatoria: HERRAMIENTA_CARGAR_ESCENARIO }),
    }, conversacion, dependencias);
    if (!respuesta) return conPersona("El agente no pudo responder: falló el modelo");
    conversacion = conEvento(conversacion, { at: dependencias.reloj.ahora(), tipo: "uso_de_modelo", detalle: { proposito: "conversacion", ...respuesta.uso } });
    if (respuesta.tipo === "texto") {
      if (tieneNotaInterna(respuesta.texto)) {
        if (yaSeSacoLaNota) return conPersona("El agente no pudo responder: el mensaje traía una nota interna");
        yaSeSacoLaNota = true;
        mensajes.push({ rol: "asistente", texto: respuesta.texto }, { rol: "usuario", texto: NOTA_EN_EL_MENSAJE });
        continue;
      }
      if (conversacion.estado !== "derivada" && prometeContacto(respuesta.texto)) {
        if (!yaSeCorrigio) {
          yaSeCorrigio = true;
          mensajes.push({ rol: "asistente", texto: respuesta.texto }, { rol: "usuario", texto: PROMESA_SIN_DERIVAR });
          continue;
        }
        conversacion = await derivar("El agente le dijo que lo iba a contactar una persona");
      }
      return responder(conversacion, respuesta.texto, dependencias.reloj.ahora());
    }

    mensajes.push({ rol: "asistente_llama", llamadas: respuesta.llamadas, original: respuesta.original });
    for (const llamada of respuesta.llamadas) {
      let ejecucion: Awaited<ReturnType<typeof ejecutarHerramienta>>;
      try {
        ejecucion = await ejecutarHerramienta(llamada, { conversacion, configuracion, dependencias });
      } catch (error) {
        console.error(`Chat ${conversacion.chatId}: falló ${llamada.nombre}: ${error instanceof Error ? error.message : String(error)}`);
        return conPersona(`El agente no pudo seguir: falló ${llamada.nombre}`);
      }
      const recienDerivada = ejecucion.conversacion.estado === "derivada" && conversacion.estado !== "derivada";
      conversacion = ejecucion.conversacion;
      // El chat pasa aunque falle la respuesta: la derivación se guarda ya.
      if (recienDerivada) await dependencias.conversaciones.guardar(conversacion);
      mensajes.push({ rol: "resultado", llamadaId: llamada.id, nombre: llamada.nombre, resultado: ejecucion.resultado });
    }
  }
  return conPersona("El agente no pudo responder: no llegó a una respuesta");
}

// No la escribió el socio ni queda en el historial: sólo la ve el modelo en este turno.
const PROMESA_SIN_DERIVAR = "[Aviso del sistema, no lo escribió el socio: ese mensaje no se mandó, porque dice que lo va a contactar una persona o que pasaste su caso y no derivaste. Si corresponde que lo siga una persona, llamá a derivar y después escribile. Si podés seguir vos, escribí de nuevo el mensaje sin decir eso.]";

const NOTA_EN_EL_MENSAJE = "[Aviso del sistema, no lo escribió el socio: ese mensaje no se mandó, porque tiene una nota interna. Escribilo de nuevo sólo con lo que le decís al socio.]";

const INTENTOS = 2;

// Repite sólo la consulta al modelo: lo que ya hicieron las herramientas no se vuelve a hacer. Sin definir si no hubo caso.
async function consultar(peticion: PeticionAlModelo, { chatId, estado }: Conversacion, { modelo }: Dependencias): Promise<RespuestaDelModelo | undefined> {
  for (let intento = 1; intento <= INTENTOS; intento++) {
    try {
      const respuesta = await modelo.completar(peticion);
      // Vacía después de derivar está bien: sale la despedida.
      if (respuesta.tipo === "llamadas" || respuesta.texto.trim() || estado === "derivada") return respuesta;
      console.error(`Chat ${chatId}: el modelo devolvió una respuesta vacía (intento ${intento})`);
    } catch (error) {
      console.error(`Chat ${chatId}: falló el modelo (intento ${intento}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return undefined;
}

// El agente no pudo seguir: lo deriva y se lo avisa.
async function conUnaPersona(conversacion: Conversacion, motivo: string, configuracion: ConfiguracionDelAgente, dependencias: Dependencias): Promise<ResultadoDeAtencion> {
  const derivada = await conDerivacion(conversacion, motivo, configuracion, dependencias);
  const at = dependencias.reloj.ahora();
  return responder(derivada, despedidaAlDerivar(at), at);
}

// Si estaba juntando datos, antes crea la solicitud con lo que haya: ya derivada, no la crearía nadie.
async function conDerivacion(conversacion: Conversacion, motivo: string, configuracion: ConfiguracionDelAgente, dependencias: Dependencias): Promise<Conversacion> {
  if (conversacion.estado === "derivada") return conversacion;
  let conSolicitud = conversacion;
  try {
    conSolicitud = await completarDatos(conversacion, dependencias, "persona");
  } catch (error) {
    console.error(`Chat ${conversacion.chatId}: no se preparó la solicitud: ${error instanceof Error ? error.message : String(error)}`);
  }
  const aviso = conSolicitud === conversacion || esDePrueba(conversacion) ? "" : ". La solicitud ya se mandó a crear con los datos que había: revisala antes de cargar otra";
  const llamada = { id: "sistema", nombre: "derivar", argumentos: { motivo: `${motivo}${aviso}`, destino: "vendedor" } };
  const { conversacion: derivada } = await ejecutarHerramienta(llamada, { conversacion: conSolicitud, configuracion, dependencias });
  // El chat pasa aunque falle el envío: la derivación se guarda ya.
  await dependencias.conversaciones.guardar(derivada);
  return derivada;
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
function despedidaAlDerivar(at: Date): string {
  return `Una persona de Red Unisol te va a contactar para seguir${atiendenPersonas(at) ? "" : ` cuando retomemos la atención, ${HORARIO}`}.`;
}

function responder(conversacion: Conversacion, textoDelModelo: string, at: Date): ResultadoDeAtencion {
  const texto = sinMarcaDelEquipo(textoDelModelo) || (conversacion.estado === "derivada" ? despedidaAlDerivar(at) : "");
  if (!texto) return { tipo: "silencio", motivo: "El modelo devolvió una respuesta vacía", conversacion };
  return { tipo: "respondio", texto, conversacion: conMensaje(conversacion, { direccion: "saliente", texto, at }) };
}
