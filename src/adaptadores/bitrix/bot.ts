import type { DestinoDeDerivacion } from "../../puertos/cliente-crm.js";
import { atenderMensaje, type ResultadoDeAtencion } from "../../aplicacion/atender-mensaje.js";
import type { Dependencias } from "../../aplicacion/dependencias.js";
import { type Archivo, type Conversacion, conEvento, conMensaje, nuevaConversacion } from "../../dominio/conversacion/conversacion.js";
import { esDePrueba, notaDeConversacionDerivada, notaDeLoQueTiene, notaDelTurno } from "../../dominio/conversacion/nota-de-prueba.js";
import type { EstadoDeNegociacion } from "../../dominio/tipos.js";
import { type ChatsTomados, ChatsTomadosEnMemoria } from "../archivos/chats-tomados.js";
import type { ClienteBitrix } from "./cliente-rest.js";
import { AVISO_DE_PEDIDO_RECHAZADO, type CopiaDeNegociacion, type ReciboDeLaCopia, pareceUnPedidoDePrueba, pedidoDePrueba, pedidoDePruebaRechazado } from "./copia-de-negociacion.js";
import type { CrmBitrix } from "./crm-bitrix.js";
import type { FichasDesdeBitrix } from "./fichas-bitrix.js";
import type { SesionesDeBitrix } from "./sesiones-bitrix.js";
import { type Anidado, hoja, rama } from "./formulario.js";
import { type Decision, type ListaBlanca, type ModoDeAtencion, decidirAtencion, entradaDeListaBlanca, origenDelChat } from "./politica-de-atencion.js";
import type { DevolucionANexo } from "../nexo/devolucion-nexo.js";
import type { SolicitudesWeb } from "../solicitudes/solicitudes-web.js";
import { tokensDesdeEvento } from "./tokens.js";
import { completarDatos, conRecordatorio, datosVencidos, tocaRecordatorio } from "../../aplicacion/datos-de-la-solicitud.js";
import { clasificarRevision, conAvisoDeRechazo, conCorreccion, conCorreccionPedida, conRecordatorioDeCorreccion, esperaARiesgo, NOTA_DE_RECHAZO_SIN_AVISAR, pasarAVendedor, pasoDeCorreccion } from "../../aplicacion/correccion-de-riesgo.js";
import { conEnlace, conPlantilla, conRecordatorioDelEnlace, loUltimoFueLaPlantilla, pasoDelEnlace, puedeEscribirle, respuestaALaPlantilla, sinPlantilla, ventanaAbierta } from "../../aplicacion/enlace-del-prestamo.js";
import { cerradaSinRespuesta, conPaseAbandonado, paseVencido, quedoSinNadie, sinMarcas, tocaCerrarla, yaNoSeInsiste } from "../../aplicacion/cierre-sin-respuesta.js";
import { estadoParaElModelo, faltaElRecibo } from "../../aplicacion/recibo-ya-cargado.js";
import { conRecordatorioDelRecibo, pasoDelRecibo } from "../../aplicacion/recordatorio-del-recibo.js";
import { pedidosPendientes } from "../../dominio/solicitud/correccion.js";
import { textoDeRecordatorio } from "../../dominio/solicitud/datos.js";

export interface OpcionesDelBot {
  botId: number;
  // Mientras el chat de prueba no venga atado a una negociación, se usa esta.
  negociacionDePrueba: string | undefined;
  // canal: atiende todo chat que le llegue. asignacion: sólo si la negociación está asignada al usuario del agente.
  modo?: ModoDeAtencion | undefined;
  usuarioAgente?: number | undefined;
  listaBlanca?: ListaBlanca | undefined;
  // Con esta clave, quien prueba puede pedir en el chat que el agente copie una negociación real al
  // embudo de prueba y siga la charla ahí. Sin clave, el modo está apagado.
  claveDePruebas?: string | undefined;
  // Receptores de la cola de VENTAS en Nexo (NEXO_BITRIX_RECEPTORES). Si uno de ellos toma el chat, no se le avisa a
  // Nexo: Nexo no los trata como dueños y repartiría el chat a un vendedor.
  receptoresDeNexo?: number[] | undefined;
}

interface Colaboradores {
  cliente: ClienteBitrix;
  crm: CrmBitrix;
  fichas: FichasDesdeBitrix;
  sesiones: SesionesDeBitrix;
  copias: CopiaDeNegociacion;
  dependencias: Dependencias;
  // Con qué negociación tiene cada chat. Sin esto se recuerda sólo hasta el próximo reinicio.
  chatsTomados?: ChatsTomados | undefined;
  // Solicitudes Web, para saber si Riesgo preaprobó y pedir el enlace. Sin esto no se sigue el préstamo.
  prestamos?: Pick<SolicitudesWeb, "estaPreaprobada" | "pedirEnlace"> | undefined;
  // Manda la plantilla cuando WhatsApp ya no deja escribir. Sin esto, se espera a que la persona vuelva a escribir.
  nexo?: Pick<DevolucionANexo, "pedirRetorno"> | undefined;
}

const AVISO_DEL_RECIBO: Record<ReciboDeLaCopia["estado"], string> = {
  copiado: "La original tiene el recibo cargado y lo copié.",
  "sin recibo": "La original no tiene recibo cargado.",
  "no se pudo copiar": "La original tiene el recibo cargado, pero no lo pude copiar: la copia figura sin recibo.",
};

const TIPOS_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", pdf: "application/pdf" };
const REINTENTOS_DE_ENVIO = 4;
// Lo que un vendedor escribe en el chat sólo para el equipo: no le llegó a la persona.
const NOTA_INTERNA = "HiddenMessage";
// WhatsApp deja contestar dentro de las 24 horas del último mensaje de la persona.
const VENTANA_PARA_CONTESTAR_MS = 24 * 60 * 60 * 1000;
const ESPERA_ENTRE_REINTENTOS_MS = 1500;

// Recibe los eventos de la aplicación local y los traduce a la conversación del agente.
// No decide nada: lo que hace el agente lo decide atenderMensaje; esto sólo entra y sale.
type Dialogo = { dialog_id?: string; entity_id?: string; entity_data_1?: string; owner?: string | number };

export class BotDeBitrix {
  // Los mensajes de un mismo chat se atienden de a uno: si el socio manda texto y archivo
  // seguidos, el segundo tiene que ver la conversación ya actualizada por el primero.
  private readonly colaPorChat = new Map<string, Promise<unknown>>();
  // Negociaciones en las que el bot entró o atendió desde que arrancó. Un cambio de una negociación ajena que
  // no es del agente se descarta sin consultar sus chats: en VENTAS cambian muchas. Tras un reinicio el conjunto
  // empieza vacío; si al agente le sacan una negociación antes del siguiente mensaje, ese mensaje cede el chat.
  private readonly negociacionesDelBot = new Set<string>();
  // Por chat, el último mensaje de la persona que el agente contestó al tomar el chat (contestarSiEspera). Si la
  // persona escribió justo mientras el bot entraba, el evento de ese mensaje llega después y se descarta: ya se contestó.
  private readonly contestadoAlTomar = new Map<string, number>();
  // Por chat, la negociación por la que el bot entró. Bitrix puede tener el chat atado al contacto y no a la
  // negociación (quien ya era contacto y vuelve): el mensaje no dice de qué negociación es, y sin esto se cedería.
  private readonly chatsTomados: ChatsTomados;

  constructor(
    private readonly opciones: OpcionesDelBot,
    private readonly colaboradores: Colaboradores,
  ) {
    this.chatsTomados = colaboradores.chatsTomados ?? new ChatsTomadosEnMemoria();
  }

  // Devuelve una línea corta de lo que hizo, para el registro del servidor.
  async atenderEvento(evento: Anidado): Promise<string> {
    if (hoja(evento, "AUTH_ID")) return this.guardarTokensDeApertura(evento);
    switch (hoja(evento, "event").toUpperCase()) {
      case "ONAPPINSTALL":
        await this.guardarTokens(rama(evento, "auth"));
        return "tokens de instalación guardados";
      case "ONIMBOTMESSAGEADD": {
        const parametros = rama(evento, "data", "PARAMS");
        const usuario = rama(evento, "data", "USER");
        return this.enOrden(hoja(parametros, "CHAT_ID"), async () => this.yaContestado(parametros, usuario)
          ? "mensaje ya contestado al tomar el chat"
          : this.atenderMensajeDelChat(parametros, usuario, credencialDelEvento(rama(evento, "auth"))));
      }
      case "ONCRMDEALUPDATE": {
        const negociacionId = hoja(rama(evento, "data", "FIELDS"), "ID");
        return this.enOrden(`negociacion:${negociacionId}`, () => this.atenderCambioDeNegociacion(negociacionId));
      }
      default:
        return "";
    }
  }

  // Un mensaje de la persona con id menor o igual al que se contestó al tomar el chat ya está respondido. Si trae un
  // archivo se atiende igual: en el historial no se puede abrir, y descartarlo sería perder el recibo.
  private yaContestado(parametros: Anidado, usuario: Anidado): boolean {
    const chatId = hoja(parametros, "CHAT_ID");
    const hasta = this.contestadoAlTomar.get(chatId);
    const id = Number(hoja(parametros, "MESSAGE_ID"));
    if (hasta === undefined || hoja(usuario, "IS_CONNECTOR") !== "Y" || !id) return false;
    if (id > hasta) this.contestadoAlTomar.delete(chatId);
    return id <= hasta && Object.keys(rama(parametros, "FILES")).length === 0;
  }

  // Las que esperan el recibo: se lo recuerda a las 4 horas y antes de que WhatsApp deje de aceptar mensajes.
  // Sólo si la negociación sigue a nombre del agente y todavía hay que pedirlo.
  async seguirRecibos(): Promise<string[]> {
    const { dependencias, crm } = this.colaboradores;
    const ahora = () => dependencias.reloj.ahora();
    const recordados: string[] = [];
    const candidatas = (await dependencias.conversaciones.listar()).filter((c) => pasoDelRecibo(c, ahora()));
    for (const { id } of candidatas) {
      try {
        await this.enOrden(id, async () => {
          const conversacion = await dependencias.conversaciones.obtener(id);
          const paso = conversacion && pasoDelRecibo(conversacion, ahora());
          if (!conversacion || !paso) return;
          const { negociacionId } = conversacion.ficha;
          const { responsableId, esDelEmbudo } = await crm.asignacion(negociacionId);
          if (!esDelEmbudo || responsableId !== this.opciones.usuarioAgente) return;
          if (!faltaElRecibo(conversacion, await dependencias.crm.estadoDeNegociacion(negociacionId))) return;
          const { reglas } = await dependencias.configuracion.obtener();
          await this.guardarYMandar(conversacion, conRecordatorioDelRecibo(conversacion, paso, reglas.diaDeGracia, ahora()));
          recordados.push(conversacion.chatId);
        });
      } catch (error) {
        console.error(`Recordatorio del recibo del chat ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return recordados;
  }

  // Las que en 8 días no contestaron el pedido del recibo: cierra la negociación y termina la atención, sin escribirle.
  // Sólo si sigue a nombre del agente y esperando el recibo: si alguien la movió o ya está cerrada, no la toca.
  // Queda marcada desde antes de tocar Bitrix hasta que el bot sale del chat: si algo falla en el medio, la revisión
  // siguiente retoma lo que faltó.
  async cerrarSinRespuesta(): Promise<string[]> {
    const { dependencias, crm } = this.colaboradores;
    const { conversaciones, reloj } = dependencias;
    const cerradas: string[] = [];
    const candidatas = (await conversaciones.listar()).filter((c) => tocaCerrarla(c, reloj.ahora()));
    for (const { id } of candidatas) {
      try {
        await this.enOrden(id, async () => {
          const conversacion = await conversaciones.obtener(id);
          if (!conversacion || !tocaCerrarla(conversacion, reloj.ahora())) return;
          const { chatId, cierreEnCurso, paseEnCurso, ficha: { negociacionId } } = conversacion;
          const desmarcar = async () => { if (cierreEnCurso || paseEnCurso) await conversaciones.guardar(sinMarcas(conversacion)); };
          const { responsableId, esDelEmbudo } = await crm.asignacion(negociacionId);
          if (!esDelEmbudo || responsableId !== this.opciones.usuarioAgente) return await desmarcar();
          // Si el agente ya está en ese chat por otra negociación, sólo se cierra ésta: el chat no se toca.
          const conOtra = (await this.otraDelAgente(chatId, negociacionId)) !== undefined;
          if (paseEnCurso) return await this.pasarLaQueEscribio(conversacion, conOtra);
          if (!cierreEnCurso || !(await crm.estaCerradaSinAvanzar(negociacionId))) {
            if (!faltaElRecibo(conversacion, await dependencias.crm.estadoDeNegociacion(negociacionId))) return await desmarcar();
            // La conversación guardada puede no tener su último mensaje (falló ese turno o se perdió el evento).
            if (!conOtra && (await this.ultimoMensaje(chatId))?.deLaPersona) {
              return await this.pasarLaQueEscribio(conversacion);
            }
            if (yaNoSeInsiste(conversacion, reloj.ahora())) {
              await desmarcar();
              await dependencias.crm.anotar(negociacionId, "Agente documental: no mandó el recibo ni volvió a escribir, y Bitrix no dejó cerrar la negociación. Hay que cerrarla a mano.");
              return;
            }
            await conversaciones.guardar({ ...conversacion, cierreEnCurso: reloj.ahora().toISOString() });
            await crm.cerrarSinRespuesta(negociacionId);
          }
          if (!conOtra) {
            // Pudo escribir mientras se cerraba.
            if ((await this.ultimoMensaje(chatId))?.deLaPersona) await this.aLaColaTrasElCierre(chatId, negociacionId);
            else await this.colaboradores.sesiones.terminarSesion(chatId);
            await this.olvidarChat(chatId);
          }
          await conversaciones.guardar(cerradaSinRespuesta(conversacion, reloj.ahora()));
          this.negociacionesDelBot.delete(negociacionId);
          cerradas.push(chatId);
        });
      } catch (error) {
        console.error(`Cierre sin respuesta del chat ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return cerradas;
  }

  // Escribió y el agente no le llegó a contestar. Queda marcada desde antes de mover la etapa hasta que el pase se
  // completa: con la etapa ya movida, la revisión siguiente no tendría otra forma de saber que falta pasarla.
  private async pasarLaQueEscribio(inicial: Conversacion, conOtra = false, motivo?: string): Promise<void> {
    const { crm, sesiones, dependencias } = this.colaboradores;
    const { conversaciones, reloj } = dependencias;
    const { chatId, ficha: { negociacionId } } = inicial;
    const desde = inicial.paseEnCurso?.desde ?? reloj.ahora().toISOString();
    const porque = motivo ?? inicial.paseEnCurso?.porque ?? "La persona escribió y el agente no le llegó a contestar: seguí desde su último mensaje.";
    if (conOtra) {
      crm.descartarTransferencia(chatId);
      await conversaciones.guardar(conPaseAbandonado(inicial, reloj.ahora()));
      await dependencias.crm.anotar(negociacionId, "Agente documental: la persona sigue en el mismo chat por otra negociación, así que ésta no se pasó a un vendedor.");
      return;
    }
    if (paseVencido(inicial, reloj.ahora())) {
      crm.descartarTransferencia(chatId);
      await conversaciones.guardar(conPaseAbandonado(inicial, reloj.ahora()));
      await dependencias.crm.anotar(negociacionId, "Agente documental: no se pudo pasar el chat a un vendedor. Hay que pasarlo a mano.");
      return;
    }
    let conversacion = inicial;
    if (inicial.paseEnCurso?.anotado) {
      // Con el bot ya afuera del chat no se lo manda a la cola: puede tenerlo una persona. Pero no se sabe si Nexo se
      // enteró, así que se le devuelve igual; si no contesta, sigue pendiente.
      if (await sesiones.elBotEsta(chatId)) crm.retomarTransferencia(chatId, negociacionId, (inicial.paseEnCurso.destino ?? "vendedor") as DestinoDeDerivacion);
      else {
        crm.descartarTransferencia(chatId);
        await crm.devolverSoloANexo(negociacionId);
      }
    } else {
      if (!inicial.paseEnCurso) await conversaciones.guardar({ ...sinMarcas(inicial), estado: "activa", paseEnCurso: { desde, porque } });
      crm.vincularChat(chatId, negociacionId);
      const derivada = await pasarAVendedor(sinMarcas(inicial), dependencias, porque);
      conversacion = { ...derivada, estado: "activa", paseEnCurso: { desde, anotado: true } };
      await conversaciones.guardar(conversacion);
    }
    await crm.completarTransferencia(chatId);
    await conversaciones.guardar({ ...sinMarcas(conversacion), estado: "derivada" });
  }

  // Volvió a escribir y su negociación se cerró por falta de respuesta: la atiende una persona. Si todavía no se llegó a
  // cerrar en Bitrix, se deja de cerrar y el agente le contesta como siempre.
  private async volvioTrasElCierre(conversacion: Conversacion): Promise<boolean> {
    const { crm, dependencias } = this.colaboradores;
    const { chatId, ficha: { negociacionId } } = conversacion;
    if (conversacion.cierreEnCurso) {
      if (!(await crm.estaCerradaSinAvanzar(negociacionId))) {
        await dependencias.conversaciones.guardar(sinMarcas(conversacion));
        return false;
      }
    } else if (conversacion.paseEnCurso) await this.pasarLaQueEscribio(conversacion); // Vencido: lo abandona.
    else if (!quedoSinNadie(conversacion)) return false;
    await this.aLaColaTrasElCierre(chatId, negociacionId);
    await this.olvidarChat(chatId);
    if (conversacion.cierreEnCurso) await dependencias.conversaciones.guardar(cerradaSinRespuesta(conversacion, dependencias.reloj.ahora()));
    return true;
  }

  private async aLaColaTrasElCierre(chatId: string, negociacionId: string): Promise<void> {
    const { sesiones, dependencias } = this.colaboradores;
    if (!(await sesiones.elBotEsta(chatId))) return;
    await sesiones.soltarChat(chatId);
    await dependencias.crm.anotar(negociacionId, "Agente documental: la persona volvió a escribir y el agente ya no la seguía. El chat pasó a la cola.");
  }

  // Solicitudes Web avisó que Riesgo decidió: se sigue esa negociación en el momento, sin esperar la revisión.
  async atenderDecision(negociacionId: string): Promise<string> {
    const { enviados, plantillas, aVendedor: preaprobadas } = await this.seguirPreaprobadas(negociacionId);
    const { pedidas, rechazadas, aVendedor } = await this.seguirDevoluciones(negociacionId);
    if (enviados.length) return "enlace del préstamo enviado";
    if (plantillas.length) return "preaprobada fuera de las 24 horas: plantilla pedida a Nexo";
    if (preaprobadas.length) return "preaprobada pasada a un vendedor";
    if (pedidas.length) return "pedido de Riesgo enviado al socio";
    if (aVendedor.length) return "devolución pasada a un vendedor";
    return rechazadas.length ? "rechazo avisado" : "nada para mandar ahora";
  }

  // Los chats que esperan el CBU o el domicilio: a las 4 horas (en horario) se le recuerda lo que falta, una vez;
  // a las 24 horas la solicitud se crea con lo que haya. El agente es el vendedor: el chat no pasa a nadie.
  // Lo llama un temporizador desde el arranque. Devuelve qué hizo con cada chat.
  async seguirDatosPendientes(): Promise<{ recordados: string[]; vencidos: string[] }> {
    const { dependencias, crm } = this.colaboradores;
    const ahora = () => dependencias.reloj.ahora();
    const hecho = { recordados: [] as string[], vencidos: [] as string[] };
    const candidatas = (await dependencias.conversaciones.listar()).filter((c) => datosVencidos(c, ahora()) || tocaRecordatorio(c, ahora()));
    for (const { id } of candidatas) {
      try {
        await this.enOrden(id, async () => {
          const conversacion = await dependencias.conversaciones.obtener(id);
          if (!conversacion) return;
          if (datosVencidos(conversacion, ahora())) {
            crm.vincularChat(conversacion.chatId, conversacion.ficha.negociacionId);
            await dependencias.conversaciones.guardar(await completarDatos(conversacion, dependencias, "vencido"));
            hecho.vencidos.push(conversacion.chatId);
          } else if (tocaRecordatorio(conversacion, ahora()) && conversacion.solicitud) {
            // Se guarda antes de mandarlo: si después fallara el guardado, el recordatorio se repetiría cada 10 minutos.
            const texto = textoDeRecordatorio(conversacion.ficha.nombre, conversacion.solicitud);
            await dependencias.conversaciones.guardar(conRecordatorio(conversacion, texto, ahora()));
            await this.responder(`chat${conversacion.chatId}`, texto);
            hecho.recordados.push(conversacion.chatId);
          }
        });
      } catch (error) {
        console.error(`Seguimiento de datos del chat ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return hecho;
  }

  // Las solicitudes que creó el agente y Riesgo preaprobó: manda el enlace para elegir monto y cuotas y, a las 4
  // horas, lo recuerda una vez. Si pasaron las 24 horas de WhatsApp, le pide a Nexo la plantilla, a los 3 días la repite
  // y a los 8 la cierra, como cualquier vendedor con su caso. Pasa a otro sólo si no lo puede resolver. Sólo si la
  // negociación sigue a nombre del agente: si la tiene un vendedor, sigue él.
  async seguirPreaprobadas(soloDe?: string): Promise<{ enviados: string[]; recordados: string[]; plantillas: string[]; cerradas: string[]; aVendedor: string[] }> {
    const { dependencias, prestamos, crm, nexo } = this.colaboradores;
    const ahora = () => dependencias.reloj.ahora();
    const hecho = { enviados: [] as string[], recordados: [] as string[], plantillas: [] as string[], cerradas: [] as string[], aVendedor: [] as string[] };
    if (!prestamos) return hecho;
    const candidatas = (await dependencias.conversaciones.listar()).filter((c) => (!soloDe || c.ficha.negociacionId === soloDe) && pasoDelEnlace(c, ahora()));
    for (const { id } of candidatas) {
      try {
        await this.enOrden(id, async () => {
          const conversacion = await dependencias.conversaciones.obtener(id);
          const paso = conversacion && pasoDelEnlace(conversacion, ahora());
          if (!conversacion || !paso || (paso === "pedir_plantilla" && !nexo)) return;
          const { negociacionId } = conversacion.ficha;
          // Un cierre a medias se termina aunque ya no esté preaprobada.
          if (!conversacion.cierreEnCurso && !(await prestamos.estaPreaprobada(negociacionId))) return;
          const { responsableId, esDelEmbudo } = await crm.asignacion(negociacionId);
          if (!esDelEmbudo || responsableId !== this.opciones.usuarioAgente) {
            if (conversacion.cierreEnCurso) await dependencias.conversaciones.guardar(sinMarcas(conversacion));
            return;
          }
          if (paso === "cerrar") {
            const hizo = await this.cerrarPreaprobada(conversacion);
            hecho[hizo].push(conversacion.chatId);
            return;
          }
          if (paso === "esperar") {
            await this.contestarLoQueNoVio(conversacion.chatId, negociacionId);
            return;
          }
          if (paso === "pedir_plantilla" || paso === "sin_confirmar") {
            if (await crm.estaCerradaSinAvanzar(negociacionId)) return; // La cerró una persona: no se le escribe.
            const pedida = paso === "pedir_plantilla" ? await nexo!.pedirRetorno(negociacionId) : "no_se_pudo";
            if (pedida === "ventana_abierta") {
              // Escribió y el bot no lo vio, o faltan minutos para las 24 horas y lo resuelve la revisión siguiente.
              await this.contestarLoQueNoVio(conversacion.chatId, negociacionId);
              return;
            }
            if (pedida === "pedida" || pedida === "enviada") {
              const actualizada = conPlantilla(conversacion, ahora(), pedida === "enviada");
              if (actualizada !== conversacion) await dependencias.conversaciones.guardar(actualizada);
              if (!conversacion.plantilla?.sinConfirmar) hecho.plantillas.push(conversacion.chatId);
              return;
            }
            await this.preaprobadaAVendedor(conversacion, "Pasaron más de 24 horas de su último mensaje y Nexo no le pudo mandar la plantilla: hay que llamarla por teléfono.");
            hecho.aVendedor.push(conversacion.chatId);
            return;
          }
          const enlace = paso === "enviar" ? await prestamos.pedirEnlace(negociacionId) : undefined;
          const mensaje = paso === "enviar" ? enlace && conEnlace(conversacion, enlace, ahora()) : conRecordatorioDelEnlace(conversacion, ahora());
          if (!mensaje) return;
          await this.guardarYMandar(conversacion, mensaje);
          (paso === "enviar" ? hecho.enviados : hecho.recordados).push(conversacion.chatId);
        });
      } catch (error) {
        console.error(`Seguimiento del préstamo del chat ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return hecho;
  }

  // Si el pase falla, queda marcado y lo retoma cerrarSinRespuesta, con tope de un día.
  private async preaprobadaAVendedor(conversacion: Conversacion, motivo: string): Promise<void> {
    await this.pasarLaQueEscribio(sinPlantilla(conversacion), false, `Riesgo PREAPROBÓ la solicitud y la persona todavía no lo sabe. ${motivo}`);
  }

  // No contestó ninguna de las dos plantillas. Queda marcada desde antes de tocar Bitrix hasta que el bot sale del chat:
  // si algo falla en el medio, la revisión siguiente retoma lo que faltó; si la persona escribe, va a la cola.
  private async cerrarPreaprobada(conversacion: Conversacion): Promise<"cerradas" | "aVendedor"> {
    const { dependencias, crm, sesiones } = this.colaboradores;
    const { chatId, ficha: { negociacionId } } = conversacion;
    // Si el agente ya está en ese chat por otra negociación, sólo se cierra ésta: el chat no se toca.
    const conOtra = (await this.otraDelAgente(chatId, negociacionId)) !== undefined;
    const { cierreEnCurso } = conversacion;
    const yaCerrada = await crm.estaCerradaSinAvanzar(negociacionId);
    if (!conOtra && !yaCerrada && (await this.ultimoMensaje(chatId))?.deLaPersona) {
      await this.preaprobadaAVendedor(sinMarcas(conversacion), "Escribió y el agente no le llegó a contestar: seguí desde su último mensaje.");
      return "aVendedor";
    }
    // Si Bitrix no la dejó cerrar en un día, se abandona con una nota.
    const noSePudo = !yaCerrada && cierreEnCurso !== undefined && dependencias.reloj.ahora().getTime() - new Date(cierreEnCurso).getTime() >= VENTANA_PARA_CONTESTAR_MS;
    if (!cierreEnCurso) await dependencias.conversaciones.guardar({ ...conversacion, cierreEnCurso: dependencias.reloj.ahora().toISOString() });
    if (noSePudo) {
      await dependencias.crm.anotar(negociacionId, "Agente documental: Riesgo la preaprobó, la persona no contestó las dos plantillas de WhatsApp y Bitrix no dejó cerrar la negociación. Hay que cerrarla a mano.");
    } else if (!yaCerrada && (await crm.estaEnSusEtapas(negociacionId))) {
      await crm.cerrarSinRespuesta(negociacionId, "Riesgo la preaprobó y la persona no contestó las dos plantillas de WhatsApp en 8 días. No se la llamó por teléfono. En Solicitudes Web la solicitud sigue preaprobada.");
    } else if (!yaCerrada && !cierreEnCurso) {
      await dependencias.crm.anotar(negociacionId, "Agente documental: Riesgo la preaprobó y la persona no contestó las dos plantillas de WhatsApp en 8 días. El agente deja de seguirla; no la cerró porque ya no está en una etapa de documentación.");
    }
    if (!conOtra) {
      // Pudo escribir mientras se cerraba.
      if ((await this.ultimoMensaje(chatId))?.deLaPersona) await this.aLaColaTrasElCierre(chatId, negociacionId);
      else await sesiones.terminarSesion(chatId);
      await this.olvidarChat(chatId);
    }
    await dependencias.conversaciones.guardar(cerradaSinRespuesta(sinPlantilla(conversacion), dependencias.reloj.ahora()));
    this.negociacionesDelBot.delete(negociacionId);
    return "cerradas";
  }

  // Contestó la plantilla con un sí o un no: el enlace sale en el momento. Con un no también, porque la plantilla no
  // dice que está preaprobada; si después repite que no quiere, la cierra el modelo (E18). undefined: lo atiende el
  // modelo, como cualquier mensaje.
  private async contestoLaPlantilla(previa: Conversacion, texto: string, at: Date): Promise<string | undefined> {
    const { dependencias, prestamos } = this.colaboradores;
    const respuesta = respuestaALaPlantilla(texto);
    if (!loUltimoFueLaPlantilla(previa) || previa.estado !== "documentacion_cargada" || previa.cierre || !prestamos || !respuesta) return undefined;
    const { negociacionId } = previa.ficha;
    const ahora = dependencias.reloj.ahora();
    const recibida = conMensaje(previa, { direccion: "entrante", texto, at });
    try {
      if (!(await prestamos.estaPreaprobada(negociacionId))) {
        await dependencias.conversaciones.guardar(sinPlantilla(previa));
        return undefined;
      }
      const enlace = await prestamos.pedirEnlace(negociacionId);
      if (!enlace) return undefined;
      await this.guardarYMandar(previa, conEnlace(recibida, enlace, ahora, respuesta === "no"));
      return `contestó que ${respuesta} a la plantilla: enlace del préstamo enviado`;
    } catch (error) {
      console.error(`Respuesta a la plantilla del chat ${previa.chatId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  // Lo que decidió Riesgo y no es una preaprobación. Revisar: si lo puede mandar la persona, se lo pide; si no, o si es
  // la segunda devolución, pasa a un vendedor con el comentario. Rechazada: le avisa, sin el motivo. También sigue los
  // pedidos en curso: recordatorio a las 4 horas, vendedor a las 24. Sólo si la negociación sigue a nombre del agente.
  async seguirDevoluciones(soloDe?: string): Promise<{ pedidas: string[]; rechazadas: string[]; aVendedor: string[]; recordadas: string[] }> {
    const { dependencias, crm } = this.colaboradores;
    const { solicitudes, conversaciones } = dependencias;
    const ahora = () => dependencias.reloj.ahora();
    const hecho = { pedidas: [] as string[], rechazadas: [] as string[], aVendedor: [] as string[], recordadas: [] as string[] };
    if (!solicitudes) return hecho;
    const candidatas = (await conversaciones.listar()).filter((c) => (!soloDe || c.ficha.negociacionId === soloDe) && (esperaARiesgo(c, ahora()) || pasoDeCorreccion(c, ahora())));
    for (const { id } of candidatas) {
      try {
        await this.enOrden(id, async () => {
          const conversacion = await conversaciones.obtener(id);
          if (!conversacion) return;
          const { chatId, ficha: { negociacionId } } = conversacion;
          const paso = pasoDeCorreccion(conversacion, ahora());
          if (!paso && !esperaARiesgo(conversacion, ahora())) return;
          const actual = await solicitudes.estado(negociacionId);
          const revision = actual?.estado === "Revisar" ? actual.revision : undefined;
          if (!paso && !revision && actual?.estado !== "Rechazada") return;
          const { responsableId, esDelEmbudo } = await crm.asignacion(negociacionId);
          if (!esDelEmbudo || responsableId !== this.opciones.usuarioAgente) return;
          crm.vincularChat(chatId, negociacionId);
          const aVendedor = async (motivo: string) => {
            const derivada = await pasarAVendedor(conversacion, dependencias, motivo);
            await crm.completarTransferencia(chatId);
            await conversaciones.guardar(derivada);
            hecho.aVendedor.push(chatId);
          };

          if (paso) {
            // Una persona ya la movió en Solicitudes Web: no se le pide más nada.
            if (revision?.id !== conversacion.correccion?.revisionId) {
              const { correccion: _vieja, ...resto } = conversacion;
              await conversaciones.guardar({ ...resto, estado: "documentacion_cargada" });
              return;
            }
            if (paso === "vencida") return await aVendedor(`Riesgo pidió: «${revision?.comentario ?? ""}». Se lo pedimos y en 24 horas no quedó completo.`);
            if (paso === "enviar" && conversacion.correccion) {
              const { conversacion: enviada } = await conCorreccion(conversacion, conversacion.correccion, dependencias, "");
              if (enviada.estado === "derivada") {
                await crm.completarTransferencia(chatId);
                hecho.aVendedor.push(chatId);
              }
              // No encontró la localidad: hay que volver a pedir el domicilio, y la persona ya no está escribiendo.
              const pedido = enviada.correccion && pedidosPendientes(enviada.correccion).length > 0 && puedeEscribirle(enviada, ahora()) ? conRecordatorioDeCorreccion(enviada, ahora()) : undefined;
              if (pedido) await this.guardarYMandar(conversacion, pedido);
              else await conversaciones.guardar(enviada);
              return;
            }
            const recordatorio = conRecordatorioDeCorreccion(conversacion, ahora());
            if (!recordatorio) return;
            await this.guardarYMandar(conversacion, recordatorio);
            hecho.recordadas.push(chatId);
            return;
          }

          if (!revision) {
            if (!ventanaAbierta(conversacion, ahora()) && !conversacion.rechazoAnotado) {
              await conversaciones.guardar({ ...conversacion, rechazoAnotado: ahora().toISOString() });
              await dependencias.crm.anotar(negociacionId, NOTA_DE_RECHAZO_SIN_AVISAR);
            }
            if (!puedeEscribirle(conversacion, ahora())) return;
            await this.guardarYMandar(conversacion, conAvisoDeRechazo(conversacion, ahora()));
            hecho.rechazadas.push(chatId);
            return;
          }
          const pidio = `Riesgo la devolvió a Revisar: «${revision.comentario}».`;
          if (revision.desde !== "RevisionRiesgo") return await aVendedor(`${pidio} Venía de ${revision.desde ?? "otro estado"}.`);
          if (revision.vez >= 2) return await aVendedor(`${pidio} Es la devolución número ${revision.vez}.`);
          if (!ventanaAbierta(conversacion, ahora())) return await aVendedor(`${pidio} Pasaron más de 24 horas del último mensaje del socio y el agente no le puede escribir.`);
          if (!puedeEscribirle(conversacion, ahora())) return;
          const pedido = await clasificarRevision(revision.comentario, dependencias);
          if (!pedido) return await aVendedor(pidio);
          await this.guardarYMandar(conversacion, conCorreccionPedida(conversacion, revision.id, pedido, ahora()));
          hecho.pedidas.push(chatId);
        });
      } catch (error) {
        console.error(`Seguimiento de la devolución del chat ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return hecho;
  }

  // Se guarda antes de mandarlo, para no repetirlo si fallara el guardado; si falla el envío, se deshace y la
  // revisión siguiente lo vuelve a intentar.
  private async guardarYMandar(anterior: Conversacion, mensaje: { conversacion: Conversacion; texto: string }): Promise<void> {
    const { conversaciones } = this.colaboradores.dependencias;
    await conversaciones.guardar(mensaje.conversacion);
    try {
      await this.responder(`chat${anterior.chatId}`, mensaje.texto);
    } catch (error) {
      await conversaciones.guardar(anterior);
      throw error;
    }
  }

  private enOrden<T>(chatId: string, tarea: () => Promise<T>): Promise<T> {
    const anterior = this.colaPorChat.get(chatId) ?? Promise.resolve();
    const propia = anterior.then(tarea, tarea);
    this.colaPorChat.set(chatId, propia.catch(() => undefined));
    return propia;
  }

  private async atenderMensajeDelChat(parametros: Anidado, usuario: Anidado, credencial?: CredencialDelEvento): Promise<string> {
    const chatId = hoja(parametros, "CHAT_ID");
    const dialogo = hoja(parametros, "DIALOG_ID");
    if (!chatId || !dialogo) return "mensaje sin chat";

    if (hoja(usuario, "IS_CONNECTOR") === "N" && hoja(usuario, "IS_BOT") !== "Y") {
      // Escribió una persona de Red Unisol en el chat (no el socio, que entra por un conector): el agente se lo deja y se va.
      const persona = Number(hoja(parametros, "FROM_USER_ID")) || undefined;
      // Si falla el disco, el chat se cede igual.
      const negociacionId = await this.negociacionDe(chatId, hoja(parametros, "CHAT_ENTITY_DATA_1")).catch((error: unknown) => {
        console.error(`No se pudo saber la negociación del chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      });
      // Un número de la lista blanca con negociación propia viene atado a una negociación real que no se toca.
      const deListaBlanca = this.negociacionDeListaBlanca(origenDelChat(hoja(parametros, "CHAT_ENTITY_ID")).telefono) !== undefined;
      const conElCaso = this.opciones.modo === "asignacion" && persona !== undefined && persona !== this.opciones.usuarioAgente && !deListaBlanca && negociacionId;
      // La conversación se termina antes de ceder el chat: así ningún cambio de la negociación que llegue en el medio
      // (esos eventos se encolan por negociación, no por chat) se lo devuelve al bot.
      if (!conElCaso) {
        await this.cederChat(chatId, persona);
        return "una persona escribió en el chat: el agente se retira";
      }
      const tocarElCaso = await this.terminarConversacion(chatId, negociacionId, persona);
      this.negociacionesDelBot.delete(negociacionId);
      await this.olvidarChat(chatId);
      await this.cederChat(chatId, persona);
      if (tocarElCaso) await this.dejarleElCaso(chatId, negociacionId, persona);
      return "una persona escribió en el chat: el agente se retira";
    }
    const vinculo = vinculoDelChat(hoja(parametros, "CHAT_ENTITY_DATA_1"));
    const atada = await this.negociacionDe(chatId, hoja(parametros, "CHAT_ENTITY_DATA_1"));
    const origen = origenDelChat(hoja(parametros, "CHAT_ENTITY_ID"));
    // La negociación de prueba de la lista blanca manda sobre la que Bitrix ató al chat: un número de
    // prueba puede venir atado a una negociación real, y esa no se toca.
    const negociacionId = this.negociacionDeListaBlanca(origen.telefono) ?? atada ?? this.opciones.negociacionDePrueba;
    const decision = await this.decidir(origen, negociacionId);
    if (!decision.atender) {
      await this.cederChat(chatId, decision.cederA);
      return `cedido a una persona: ${decision.motivo}`;
    }
    const pedido = pedidoDePrueba(hoja(parametros, "MESSAGE"), this.opciones.claveDePruebas);
    if (pedido) return this.probarConNegociacion(chatId, dialogo, pedido.negociacionId);
    const rechazo = pedidoDePruebaRechazado(hoja(parametros, "MESSAGE"), this.opciones.claveDePruebas);
    if (rechazo) {
      await this.responder(dialogo, AVISO_DE_PEDIDO_RECHAZADO);
      return `modo de prueba: pedido rechazado (${rechazo})`;
    }
    // Sólo la negociación atada al chat (o por la que el bot entró) sirve para ver si el socio volvió con otra: la de la lista
    // blanca o la de prueba configurada no la reemplazan.
    const delChat = negociacionId === atada ? atada : undefined;
    const previa = await this.asegurarConversacion(chatId, negociacionId, delChat, hoja(parametros, "MESSAGE_ID"));
    const dePrueba = esDePrueba(previa);
    if (previa.paseEnCurso && !paseVencido(previa, this.colaboradores.dependencias.reloj.ahora())) {
      await this.pasarLaQueEscribio(previa);
      return "tenía pendiente el pase a un vendedor: se completó";
    }
    if (!dePrueba && (await this.volvioTrasElCierre(previa))) return "volvió y ya no la seguía nadie: el chat pasa a la cola";
    if (!dePrueba && !Object.keys(rama(parametros, "FILES")).length) {
      // Si tenía un cierre a medio hacer, volvioTrasElCierre ya lo desmarcó en disco.
      const enviado = hoja(parametros, "ENVIADO");
      const hecho = await this.contestoLaPlantilla(sinMarcas(previa), hoja(parametros, "MESSAGE"), enviado ? new Date(enviado) : this.colaboradores.dependencias.reloj.ahora());
      if (hecho) return hecho;
    }
    const loQueVio = dePrueba ? await this.estadoParaLaNota(previa.ficha.negociacionId) : undefined;
    const adjuntos = await this.archivosDelMensaje(rama(parametros, "FILES"), credencial);
    const texto = hoja(parametros, "MESSAGE") || adjuntos.marca || "";
    // Sólo lo trae el mensaje que ya estaba cuando el agente tomó el chat.
    const enviado = hoja(parametros, "ENVIADO");
    let resultado: ResultadoDeAtencion;
    try {
      resultado = await atenderMensaje({ conversacionId: chatId, texto, ...(enviado && { enviado: new Date(enviado) }), ...(adjuntos.archivos.length > 0 && { archivos: adjuntos.archivos }) }, this.colaboradores.dependencias);
      if (resultado.tipo === "respondio") await this.responder(dialogo, resultado.texto);
      if (dePrueba) await this.anotarLaPrueba(dialogo, previa, resultado.conversacion, loQueVio && estadoParaElModelo(resultado.conversacion, loQueVio));
    } finally {
      // Aunque falle la respuesta o el envío, una derivación pendiente tiene que completarse: si no, el chat queda con el bot.
      if (dePrueba) this.colaboradores.crm.descartarTransferencia(chatId);
      else await this.completarElPase(chatId);
    }
    // Un chat atado a la negociación ya se ve en su línea de tiempo. Si no lo está (chat público de
    // prueba, visitante anónimo), el agente copia la conversación ahí para que quien mire la negociación la tenga.
    if (!atada) await this.colaboradores.crm.copiarConversacion(chatId, resultado.conversacion.mensajes, vinculo.sesionId);
    return resultado.tipo === "respondio" ? `respondió (${resultado.texto.length} caracteres)` : `silencio: ${resultado.motivo}`;
  }

  // Si el pase falla (Bitrix y Nexo caídos), queda marcado: lo retoman el próximo mensaje o la revisión periódica.
  private async completarElPase(chatId: string): Promise<void> {
    const { crm, dependencias: { conversaciones, reloj } } = this.colaboradores;
    try {
      await crm.completarTransferencia(chatId);
    } catch (error) {
      const guardada = await conversaciones.obtener(chatId);
      const destino = guardada?.auditoria.filter((e) => e.tipo === "derivacion").at(-1)?.detalle.destino as string | undefined;
      if (guardada?.estado === "derivada") await conversaciones.guardar({ ...guardada, estado: "activa", paseEnCurso: { desde: reloj.ahora().toISOString(), anotado: true, ...(destino && { destino }) } });
      throw error;
    }
  }

  // Modo de prueba: el chat deja la negociación que tenía y sigue sobre una copia de la que le pasaron,
  // con la conversación anterior cargada como historial. El pedido no entra a la conversación ni llega al modelo.
  private async probarConNegociacion(chatId: string, dialogo: string, negociacionId: string): Promise<string> {
    let copia: Awaited<ReturnType<CopiaDeNegociacion["copiar"]>>;
    try {
      copia = await this.colaboradores.copias.copiar(negociacionId);
    } catch (error) {
      await this.responder(dialogo, `Modo de prueba: no pude leer la negociación ${negociacionId}. Revisá el enlace y probá de nuevo.`);
      return `modo de prueba: no se pudo copiar la negociación ${negociacionId} (${error instanceof Error ? error.message : String(error)})`;
    }
    const ficha = await this.colaboradores.fichas.deNegociacion(copia.negociacionId);
    this.vincular(chatId, copia.negociacionId);
    const marca = { at: this.colaboradores.dependencias.reloj.ahora(), tipo: "modo_de_prueba" as const, detalle: { negociacionOriginal: negociacionId, negociacionDePrueba: copia.negociacionId } };
    const conversacion = conEvento(copia.mensajes.reduce(conMensaje, nuevaConversacion(chatId, chatId, ficha)), marca);
    await this.colaboradores.dependencias.conversaciones.guardar(conversacion);
    const origen = copia.esCopia ? `Copié la negociación ${negociacionId} en la negociación de prueba ${copia.negociacionId}; la original no se modificó.` : `La negociación ${negociacionId} ya es de prueba: sigo sobre esa.`;
    const historial = copia.mensajes.length ? `Traje los últimos ${copia.mensajes.length} mensajes de su conversación.` : "No encontré una conversación anterior: arranca sin historial.";
    const comoSeguir = "Desde el próximo mensaje, escribí como si fueras el socio. Después de cada respuesta va una nota con lo que hizo el agente. Para empezar de cero o probar otra negociación, mandá de nuevo un enlace con la clave.";
    const recibo = copia.recibo ? ` ${AVISO_DEL_RECIBO[copia.recibo.estado]}` : "";
    await this.responder(dialogo, `Modo de prueba. ${origen} Etapa: ${copia.etapa}.${recibo} ${historial} ${comoSeguir}`);
    await this.responder(dialogo, notaDeLoQueTiene(ficha, await this.estadoParaLaNota(copia.negociacionId)));
    const reciboEnElRegistro = copia.recibo ? `, recibo: ${copia.recibo.estado}${copia.recibo.estado === "no se pudo copiar" ? ` (${copia.recibo.detalle})` : ""}` : "";
    return `modo de prueba: negociación ${negociacionId} → ${copia.negociacionId} (${copia.mensajes.length} mensajes anteriores${reciboEnElRegistro})`;
  }

  // La nota de prueba va en un mensaje aparte y no entra a la conversación: el modelo no la ve. Si no
  // se puede mandar, la prueba sigue igual.
  private async anotarLaPrueba(dialogo: string, previa: Conversacion, actual: Conversacion, loQueVio: EstadoDeNegociacion | undefined): Promise<void> {
    const yaEstabaDerivada = previa.estado === "derivada";
    const nota = yaEstabaDerivada ? notaDeConversacionDerivada() : notaDelTurno(loQueVio, actual.auditoria.slice(previa.auditoria.length), actual);
    try {
      await this.responder(dialogo, nota);
    } catch (error) {
      console.log(`  no se pudo mandar la nota de prueba: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async estadoParaLaNota(negociacionId: string): Promise<EstadoDeNegociacion | undefined> {
    try {
      return await this.colaboradores.crm.estadoDeNegociacion(negociacionId);
    } catch {
      return undefined;
    }
  }

  // Disparador por asignación: si la negociación pasa al usuario del agente, el bot entra a sus chats
  // abiertos; si deja de ser suya, los suelta y quedan con el nuevo responsable.
  async atenderCambioDeNegociacion(negociacionId: string): Promise<string> {
    const agente = this.opciones.usuarioAgente;
    if (this.opciones.modo !== "asignacion" || !agente || !negociacionId) return "";
    const { responsableId, esDelEmbudo } = await this.colaboradores.crm.asignacion(negociacionId);
    if (!esDelEmbudo) return "";
    if (responsableId !== agente && !this.negociacionesDelBot.has(negociacionId)) return "";
    const chats = await this.colaboradores.sesiones.chatsDeNegociacion(negociacionId);
    if (!chats.length) return `negociación ${negociacionId}: sin chats abiertos`;
    if (responsableId !== agente) {
      let sueltos = 0;
      for (const chatId of chats) {
        // En la cola del chat: otra negociación de la persona puede estar tomándolo a la vez.
        await this.enOrden(chatId, async () => {
          if (await this.otraDelAgente(chatId, negociacionId)) return;
          await this.colaboradores.sesiones.soltarChat(chatId, responsableId || undefined);
          await this.olvidarChat(chatId);
          sueltos++;
        });
      }
      this.negociacionesDelBot.delete(negociacionId);
      return `negociación ${negociacionId} asignada a ${responsableId}: el agente suelta ${sueltos} chat(s)`;
    }
    if (this.opciones.listaBlanca && ![...this.opciones.listaBlanca.telefonos.values()].includes(negociacionId)) {
      return `negociación ${negociacionId} asignada al agente pero fuera de la lista blanca: no se toma`;
    }
    // Un chat que el agente ya terminó con esta negociación (recibo aceptado o derivada) no se retoma: si Nexo no
    // la repartió, el chat quedó en la cola y la negociación sigue a nombre del agente; cualquier edición
    // posterior le sacaría el chat al operador. La conversación está guardada en disco: vale tras un reinicio.
    const pendientes: string[] = [];
    for (const chatId of chats) if (!(await this.yaTerminado(chatId, negociacionId))) pendientes.push(chatId);
    if (!pendientes.length) return `negociación ${negociacionId} asignada al agente: ya la terminó, no retoma sus chats`;
    this.negociacionesDelBot.add(negociacionId);
    const hechos = await Promise.all(pendientes.map((chatId) => this.enOrden(chatId, () => this.tomarYContestar(chatId, negociacionId, agente))));
    return `negociación ${negociacionId} asignada al agente: ${hechos.join(", ")}`;
  }

  // Va entero en la cola del chat, para que no se intercale un mensaje ni otra negociación de la misma persona. Mientras
  // esperaba su turno, alguien del equipo pudo quedarse con el chat: se vuelve a mirar antes de tomarlo.
  private async tomarYContestar(chatId: string, negociacionId: string, agente: number): Promise<string> {
    const { responsableId } = await this.colaboradores.crm.asignacion(negociacionId);
    if (responsableId !== agente || (await this.yaTerminado(chatId, negociacionId))) return `${chatId} ya no es del agente`;
    // Entre dos negociaciones del agente manda la más nueva.
    const otra = await this.otraDelAgente(chatId, negociacionId);
    if (otra && Number(otra) > Number(negociacionId)) return `${chatId} sigue con la negociación ${otra}`;
    await this.chatsTomados.guardar(chatId, negociacionId);
    const hecho = await this.colaboradores.sesiones.tomarChat(chatId, agente);
    return `${chatId} ${hecho}, ${await this.contestarSiEspera(chatId, negociacionId, hecho === "ya estaba")}`;
  }

  // Recién tomado el chat: si la persona ya escribió y nadie le contestó, el agente le contesta como si acabara de
  // escribir. Pasa cuando Nexo reparte con el chat ya abierto: la persona tocó el botón del recordatorio, o escribió,
  // antes de que el chat pasara al agente, y ese mensaje no le llegó al bot. Si no escribió, espera como siempre.
  // También si el bot ya estaba adentro pero sin conversación: entró y se cortó antes de contestar.
  // Nunca falla hacia afuera: el chat ya quedó tomado.
  private async contestarSiEspera(chatId: string, negociacionId: string, yaEstaba: boolean): Promise<string> {
    try {
      const guardada = await this.colaboradores.dependencias.conversaciones.obtener(chatId);
      if (guardada && sigueVigente(guardada, negociacionId)) return "ya tenía conversación";
      const pendiente = await this.mensajePendiente(chatId);
      if (!pendiente) return "espera que la persona escriba";
      // Con el bot adentro, el archivo llega con el evento de ese mensaje: ahí se lee.
      if (yaEstaba && pendiente.conArchivo) return "espera el evento del archivo";
      return await this.contestarPendiente(chatId, pendiente, await this.dialogo(chatId));
    } catch (error) {
      console.error(`No se pudo contestar al tomar el chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
      return "no se pudo contestar al tomarlo";
    }
  }

  private dialogo(chatId: string): Promise<Dialogo> {
    return this.colaboradores.cliente.llamar<Dialogo>("imopenlines.dialog.get", { CHAT_ID: Number(chatId) });
  }

  private async contestarPendiente(chatId: string, pendiente: { id: string; texto: string; enviado: string }, dialogo: Dialogo): Promise<string> {
    const parametros = {
      CHAT_ID: chatId,
      DIALOG_ID: dialogo.dialog_id || `chat${chatId}`,
      CHAT_ENTITY_ID: dialogo.entity_id ?? "",
      CHAT_ENTITY_DATA_1: dialogo.entity_data_1 ?? "",
      MESSAGE: pendiente.texto,
      MESSAGE_ID: pendiente.id,
      ENVIADO: pendiente.enviado,
    };
    this.contestadoAlTomar.set(chatId, Number(pendiente.id));
    return `contesta lo que escribió antes: ${await this.atenderMensajeDelChat(parametros, { IS_CONNECTOR: "Y" })}`;
  }

  // Mientras se espera que conteste la plantilla. Si Bitrix cerró el chat, al contestar se abre otra sesión y Nexo se la
  // devuelve al usuario del agente, pero con el bot afuera: no le llega el mensaje. Entra y contesta como si acabara de
  // escribir. Si el chat lo tiene otra persona, o sigue en la cola, no lo toca.
  private async contestarLoQueNoVio(chatId: string, negociacionId: string): Promise<void> {
    const agente = this.opciones.usuarioAgente;
    const pendiente = await this.mensajePendiente(chatId);
    if (!pendiente || !agente || (await this.otraDelAgente(chatId, negociacionId))) return;
    const dialogo = await this.dialogo(chatId);
    if (!(await this.colaboradores.sesiones.elBotEsta(chatId))) {
      if (Number(dialogo.owner) !== agente) return;
      await this.chatsTomados.guardar(chatId, negociacionId);
      await this.colaboradores.sesiones.tomarChat(chatId, agente);
    }
    console.log(`Chat ${chatId}: ${await this.contestarPendiente(chatId, pendiente, dialogo)}`);
  }

  // El último mensaje del chat que no es de Bitrix. Los de la persona entran por un conector.
  private async ultimoMensaje(chatId: string) {
    const historial = await this.colaboradores.cliente.llamar<{
      message?: Record<string, { id: string | number; senderid: string | number; date: string; text?: string; params?: { FILE_ID?: unknown[]; fileId?: unknown[] } }>;
      users?: Record<string, { connector?: boolean; bot?: boolean }>;
    }>("imopenlines.session.history.get", { CHAT_ID: Number(chatId) });
    const mensaje = Object.values(historial.message ?? {})
      .filter((m) => String(m.senderid) !== "0")
      .sort((a, b) => Number(a.id) - Number(b.id))
      .at(-1);
    return mensaje && { mensaje, deLaPersona: historial.users?.[String(mensaje.senderid)]?.connector === true };
  }

  // Lo último del chat, si lo mandó la persona dentro de la ventana de WhatsApp. Si lo último es del bot o de alguien
  // de Red Unisol, no hay nada que contestar.
  private async mensajePendiente(chatId: string): Promise<{ id: string; texto: string; conArchivo: boolean; enviado: string } | undefined> {
    const hallado = await this.ultimoMensaje(chatId);
    if (!hallado?.deLaPersona) return undefined;
    const ultimo = hallado.mensaje;
    // Con una fecha que no se entiende, la edad da NaN y no entra: ante la duda, espera.
    const edad = this.colaboradores.dependencias.reloj.ahora().getTime() - Date.parse(ultimo.date);
    if (!(edad <= VENTANA_PARA_CONTESTAR_MS)) return undefined;
    const conArchivo = Boolean((ultimo.params?.FILE_ID ?? ultimo.params?.fileId)?.length);
    const texto = ultimo.text?.trim() || (conArchivo ? "(mandó un archivo antes de que el agente entrara al chat; si hace falta, pedilo de nuevo)" : "");
    return texto ? { id: String(ultimo.id), texto, conArchivo, enviado: ultimo.date } : undefined;
  }

  // La negociación del chat: la que le ató Bitrix. En modo asignación, si el chat no trae ninguna, aquella con la que el
  // agente lo tiene; también si la que trae se cerró sin avanzar y el agente ya está en el chat por otra. De quién es la negociación lo controla después decidir, como con cualquier otra.
  private async negociacionDe(chatId: string, datosDeEntidad: string): Promise<string | undefined> {
    const atada = vinculoDelChat(datosDeEntidad).negociacionId;
    if (this.opciones.modo !== "asignacion") return atada;
    if (!atada) return this.negociacionConLaQueEsta(chatId);
    const otra = await this.otraDelAgente(chatId, atada);
    return otra && (await this.colaboradores.crm.estaCerradaSinAvanzar(atada)) ? otra : atada;
  }

  // Si falla el disco, el chat se cede o se suelta igual.
  private async olvidarChat(chatId: string): Promise<void> {
    try {
      await this.chatsTomados.borrar(chatId);
    } catch (error) {
      console.error(`No se pudo olvidar el chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Aquella por la que el bot entró o, si no quedó anotada, la de la conversación guardada.
  private async negociacionConLaQueEsta(chatId: string): Promise<string | undefined> {
    const tomada = await this.chatsTomados.obtener(chatId);
    if (tomada) return tomada;
    const guardada = await this.colaboradores.dependencias.conversaciones.obtener(chatId);
    return guardada && !esDePrueba(guardada) ? guardada.ficha.negociacionId : undefined;
  }

  // Bitrix puede devolver el mismo chat para varias negociaciones de la persona. Si el agente lo tiene con otra que
  // sigue a su nombre, devuelve esa: un cambio en una negociación no le saca ni le cambia el chat a la otra. Una que ya
  // derivó no cuenta: ahí el agente no contesta más.
  private async otraDelAgente(chatId: string, negociacionId: string): Promise<string | undefined> {
    const actual = await this.negociacionConLaQueEsta(chatId);
    if (!actual || actual === negociacionId) return undefined;
    const guardada = await this.colaboradores.dependencias.conversaciones.obtener(chatId);
    if (guardada?.ficha.negociacionId === actual && guardada.estado === "derivada") return undefined;
    const { responsableId, esDelEmbudo } = await this.colaboradores.crm.asignacion(actual);
    return esDelEmbudo && responsableId === this.opciones.usuarioAgente ? actual : undefined;
  }

  private negociacionDeListaBlanca(telefono: string | undefined): string | undefined {
    if (!telefono || !this.opciones.listaBlanca) return undefined;
    return entradaDeListaBlanca(this.opciones.listaBlanca, telefono)?.negociacionId;
  }

  private async decidir(origen: { telefono?: string | undefined; linea?: string | undefined }, negociacionId: string | undefined): Promise<Decision> {
    const modo = this.opciones.modo ?? "canal";
    const negociacion = negociacionId ? { id: negociacionId, ...(await this.colaboradores.crm.asignacion(negociacionId)) } : undefined;
    return decidirAtencion({ modo, listaBlanca: this.opciones.listaBlanca, telefono: origen.telefono, linea: origen.linea, negociacion, usuarioAgente: this.opciones.usuarioAgente });
  }

  // Se corre del chat sin escribirle nada al socio: a una persona concreta si la hay, si no a la cola de la línea.
  private async cederChat(chatId: string, aUsuario?: number): Promise<void> {
    if (aUsuario) {
      await this.colaboradores.cliente.llamar("imopenlines.bot.session.transfer", { CHAT_ID: Number(chatId), USER_ID: aUsuario, LEAVE: "Y" });
      return;
    }
    await this.colaboradores.cliente.llamar("imopenlines.bot.session.operator", { CHAT_ID: Number(chatId) });
  }

  // Modo asignación, antes de ceder el chat: la conversación guardada, si es de esa negociación y estaba activa, queda
  // terminada, así yaTerminado impide que un cambio de la negociación le devuelva el chat al bot aunque lo que sigue
  // falle o llegue tarde. Se termina aunque la negociación no sea del agente: la persona tomó el chat y el bot se fue;
  // si después la negociación vuelve al agente, ese chat no se retoma. Devuelve false en una conversación de prueba,
  // que apunta a una copia: la negociación real no se toca.
  // Si falla el disco, el chat se cede igual y no se toca la negociación: sin la conversación no se sabe si es de prueba.
  private async terminarConversacion(chatId: string, negociacionId: string, persona: number): Promise<boolean> {
    const conversaciones = this.colaboradores.dependencias.conversaciones;
    try {
      const guardada = await conversaciones.obtener(chatId);
      if (guardada && esDePrueba(guardada)) return false;
      if (guardada && guardada.ficha.negociacionId === negociacionId && (guardada.estado === "activa" || guardada.estado === "juntando_datos" || guardada.estado === "corrigiendo")) {
        // Si esperaba el CBU o el domicilio, la solicitud se crea igual con lo que haya: el recibo ya se aceptó.
        const base = guardada.estado === "juntando_datos" ? await this.solicitudConLoQueHaya(guardada) : guardada;
        const evento = { at: this.colaboradores.dependencias.reloj.ahora(), tipo: "derivacion" as const, detalle: { destino: "persona", usuario: persona, motivo: "una persona escribió en el chat" } };
        await conversaciones.guardar({ ...conEvento(sinMarcas(base), evento), estado: "derivada" });
      }
      return true;
    } catch (error) {
      console.error(`No se pudo terminar la conversación del chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  // Después de ceder el chat, la persona se queda con el caso. Si la negociación es del embudo y está a nombre del
  // agente (no se escribe en negociaciones ajenas), pasa a nombre de la persona: así el bot tampoco la retoma sin
  // conversación guardada. Y Nexo se entera, salvo que sea un receptor de la cola: a ese Nexo no lo respeta y le
  // pasaría el chat a un vendedor.
  private async dejarleElCaso(chatId: string, negociacionId: string, persona: number): Promise<void> {
    try {
      const { responsableId, esDelEmbudo } = await this.colaboradores.crm.asignacion(negociacionId);
      if (!esDelEmbudo || responsableId !== this.opciones.usuarioAgente) return;
      await this.colaboradores.crm.pasarNegociacion(negociacionId, persona);
      if (!this.opciones.receptoresDeNexo?.includes(persona)) await this.colaboradores.crm.avisarQueLaTomoUnaPersona(chatId, negociacionId);
    } catch (error) {
      // Sólo puede fallar la lectura (el pase y el aviso a Nexo ya se cuidan solos): no se sabe si la negociación es
      // del agente. El chat ya es de la persona y la conversación, si la había, quedó terminada; sin conversación, un
      // cambio posterior podría retomar el chat, así que queda anotado para revisarla.
      const motivo = error instanceof Error ? error.message : String(error);
      console.error(`No se pudo dejar la negociación ${negociacionId} (chat ${chatId}) a nombre de ${persona}: ${motivo}`);
      await this.colaboradores.crm.anotarQueNoSePudoRevisar(negociacionId, motivo);
    }
  }

  // Nunca impide terminar la conversación: si falla, queda en el log.
  private async solicitudConLoQueHaya(conversacion: Conversacion): Promise<Conversacion> {
    try {
      return await completarDatos(conversacion, this.colaboradores.dependencias, "persona");
    } catch (error) {
      console.error(`No se preparó la solicitud del chat ${conversacion.chatId}: ${error instanceof Error ? error.message : String(error)}`);
      return conversacion;
    }
  }

  private async yaTerminado(chatId: string, negociacionId: string): Promise<boolean> {
    const conversacion = await this.colaboradores.dependencias.conversaciones.obtener(chatId);
    return conversacion?.ficha.negociacionId === negociacionId
      && (conversacion.estado === "derivada" || conversacion.estado === "documentacion_cargada" || conversacion.cierreEnCurso !== undefined || conversacion.paseEnCurso !== undefined);
  }

  private vincular(chatId: string, negociacionId: string): void {
    this.negociacionesDelBot.add(negociacionId);
    this.colaboradores.crm.vincularChat(chatId, negociacionId);
  }

  private async asegurarConversacion(chatId: string, negociacionId: string | undefined, negociacionDelChat: string | undefined, mensajeActualId: string): Promise<Conversacion> {
    const guardada = await this.colaboradores.dependencias.conversaciones.obtener(chatId);
    // Un socio que vuelve por el mismo chat con otra negociación arranca una conversación nueva: la guardada es
    // de la anterior (quizás derivada o con el recibo aceptado) y no tiene que tocarla.
    if (guardada && sigueVigente(guardada, negociacionDelChat)) {
      this.vincular(chatId, guardada.ficha.negociacionId);
      return guardada;
    }
    if (!negociacionId) throw new Error(`El chat ${chatId} no está atado a una negociación y no hay negociación de prueba configurada`);
    const ficha = await this.colaboradores.fichas.deNegociacion(negociacionId);
    this.vincular(chatId, negociacionId);
    const conversacion = await this.conHistorialDeBitrix(nuevaConversacion(chatId, chatId, ficha), mensajeActualId);
    await this.colaboradores.dependencias.conversaciones.guardar(conversacion);
    return conversacion;
  }

  // Si no hay nada guardado pero el chat ya tiene mensajes en Bitrix (el agente se reinició y perdió
  // sus datos), se reconstruye el historial desde ahí para no arrancar de cero con el socio.
  private async conHistorialDeBitrix(conversacion: Conversacion, mensajeActualId: string): Promise<Conversacion> {
    let historial: { message?: Record<string, { id: string; senderid: string; date: string; text?: string; params?: { fileId?: unknown[]; FILE_ID?: unknown[]; componentId?: string } }>; users?: Record<string, { connector?: boolean; bot?: boolean }> };
    try {
      historial = await this.colaboradores.cliente.llamar("imopenlines.session.history.get", { CHAT_ID: Number(conversacion.chatId) });
    } catch {
      return conversacion;
    }
    // Los pedidos de prueba (traen la clave) y el aviso de uno rechazado no son parte de la charla con el socio.
    const esDelModoDePrueba = (texto: string) => pareceUnPedidoDePrueba(texto) || texto.trim() === AVISO_DE_PEDIDO_RECHAZADO;
    const previos = Object.values(historial.message ?? {})
      .filter((m) => m.senderid !== "0" && (!mensajeActualId || Number(m.id) < Number(mensajeActualId)) && m.params?.componentId !== NOTA_INTERNA && !esDelModoDePrueba(m.text ?? ""))
      .sort((a, b) => Number(a.id) - Number(b.id));
    return previos.reduce((acumulada, m) => {
      // La persona entra por un conector. Lo que escribió un vendedor es de Red Unisol, no de ella: hay reglas que dependen de quién lo dijo.
      const usuario = historial.users?.[m.senderid];
      const esDelAgente = Number(m.senderid) === this.opciones.botId;
      const delSocio = Object.keys(historial.users ?? {}).length ? usuario?.connector === true : !esDelAgente;
      const marca = (m.params?.FILE_ID ?? m.params?.fileId)?.length ? "(archivo mandado antes de que el agente se reiniciara; si hace falta, pedilo de nuevo)" : "";
      const texto = [m.text?.trim(), marca].filter(Boolean).join(" ");
      if (!texto) return acumulada;
      const at = new Date(m.date);
      if (delSocio) return conMensaje(acumulada, { direccion: "entrante", texto, at });
      return conMensaje(acumulada, { direccion: "saliente", ...(!esDelAgente && !usuario?.bot && { autor: "equipo" as const }), texto, at });
    }, conversacion);
  }

  // Un mensaje puede traer varios archivos. Si alguno no es foto ni PDF, o no se pudo bajar, el
  // mensaje igual entra a la conversación con una marca: el agente le pide al socio que lo mande
  // de nuevo, en vez de quedarse callado.
  private async archivosDelMensaje(adjuntos: Anidado, credencial?: CredencialDelEvento): Promise<{ archivos: Archivo[]; marca?: string }> {
    const archivos: Archivo[] = [];
    let marca: string | undefined;
    for (const adjunto of Object.values(adjuntos).filter((a): a is Anidado => typeof a === "object")) {
      const resultado = await this.bajarArchivo(adjunto, credencial);
      if (resultado.archivo) archivos.push(resultado.archivo);
      marca = resultado.archivo ? (marca ?? resultado.marca) : resultado.marca;
    }
    return { archivos, ...(marca && { marca }) };
  }

  private async bajarArchivo(adjunto: Anidado, credencial?: CredencialDelEvento): Promise<{ archivo?: Archivo; marca: string }> {
    const nombre = hoja(adjunto, "name") || "archivo";
    const extension = nombre.split(".").pop()?.toLowerCase() ?? "";
    const tipoMime = TIPOS_MIME[extension];
    if (!tipoMime) return { marca: `(mandó un archivo que no es foto ni PDF: ${extension || "tipo desconocido"})` };
    const id = hoja(adjunto, "id");
    try {
      const bytes = await this.colaboradores.cliente.descargarArchivo(this.opciones.botId, id, credencial);
      return { archivo: { id, nombre, tipoMime, bytes }, marca: "(archivo)" };
    } catch (error) {
      console.log(`  no se pudo bajar el archivo ${id}: ${error instanceof Error ? error.message : String(error)}`);
      return { marca: "(mandó un archivo que no se pudo abrir)" };
    }
  }

  // Si la respuesta llega antes de que Bitrix termine de abrir la sesión del chat, el envío
  // vuelve "CANCELED"; con un par de reintentos cortos entra.
  private async responder(dialogo: string, texto: string, intento = 1): Promise<void> {
    try {
      await this.colaboradores.cliente.llamar("imbot.message.add", { BOT_ID: this.opciones.botId, DIALOG_ID: dialogo, MESSAGE: texto });
    } catch (error) {
      if (intento >= REINTENTOS_DE_ENVIO || !/CANCELED/.test(String(error))) throw error;
      await new Promise((resolver) => setTimeout(resolver, ESPERA_ENTRE_REINTENTOS_MS * intento));
      await this.responder(dialogo, texto, intento + 1);
    }
  }

  // Sólo la instalación trae tokens del administrador que instaló. Los eventos del chat también
  // traen tokens, pero en nombre del autor del mensaje (el visitante), que no puede tocar el CRM.
  private async guardarTokens(auth: Anidado): Promise<void> {
    const dominio = hoja(auth, "domain");
    const accessToken = hoja(auth, "access_token");
    const refreshToken = hoja(auth, "refresh_token");
    if (!dominio || !accessToken || !refreshToken) return;
    await this.colaboradores.cliente.actualizarTokens(tokensDesdeEvento(dominio, { access_token: accessToken, refresh_token: refreshToken, expires_in: hoja(auth, "expires_in") || 3600 }));
  }

  // Cuando alguien abre la aplicación desde el menú, Bitrix manda tokens en nombre de esa
  // persona. Se guardan sólo si es administrador: así se recuperan sin reinstalar.
  private async guardarTokensDeApertura(peticion: Anidado): Promise<string> {
    const dominio = hoja(peticion, "DOMAIN");
    const accessToken = hoja(peticion, "AUTH_ID");
    const refreshToken = hoja(peticion, "REFRESH_ID");
    if (!dominio || !accessToken || !refreshToken) return "apertura sin tokens";
    const perfil = await this.colaboradores.cliente.consultarComo<{ ADMIN?: boolean }>(dominio, accessToken, "profile");
    if (perfil.ADMIN !== true) return "apertura de un usuario que no es administrador: tokens ignorados";
    await this.colaboradores.cliente.actualizarTokens(tokensDesdeEvento(dominio, { access_token: accessToken, refresh_token: refreshToken, expires_in: hoja(peticion, "AUTH_EXPIRES") || 3600 }));
    return "tokens de administrador guardados";
  }
}

// CHAT_ENTITY_DATA_1 de Canales Abiertos: "Y|DEAL|123|N|N|456|..." (crm activo, tipo, id, _, _, sesión).
// La conversación guardada de un chat sigue valiendo salvo que Bitrix haya atado el chat a otra negociación. Las de
// prueba apuntan a una copia de la negociación y no a la del chat: siguen valiendo.
export function sigueVigente(guardada: Conversacion, negociacionDelChat: string | undefined): boolean {
  return !negociacionDelChat || negociacionDelChat === guardada.ficha.negociacionId || esDePrueba(guardada);
}

export function vinculoDelChat(datosDeEntidad: string): { negociacionId?: string; sesionId?: string } {
  const [crm, tipo, id, , , sesion] = datosDeEntidad.split("|");
  return { ...(crm === "Y" && tipo === "DEAL" && id && { negociacionId: id }), ...(sesion && sesion !== "0" && { sesionId: sesion }) };
}

export function negociacionDelChat(datosDeEntidad: string): string | undefined {
  return vinculoDelChat(datosDeEntidad).negociacionId;
}

export async function registrarBot(cliente: ClienteBitrix, urlDeEventos: string): Promise<number> {
  const botId = await cliente.llamar<number>("imbot.register", {
    CODE: "agente_documental",
    TYPE: "O",
    OPENLINE: "Y",
    EVENT_MESSAGE_ADD: urlDeEventos,
    EVENT_WELCOME_MESSAGE: urlDeEventos,
    EVENT_BOT_DELETE: urlDeEventos,
    PROPERTIES: { NAME: "Agente documental", COLOR: "AZURE", WORK_POSITION: "Recibo de sueldo · Red Unisol" },
  });
  return Number(botId);
}

type CredencialDelEvento = { dominio: string; accessToken: string };

// Token del autor del mensaje, tal como viene en el evento. Sirve para leer lo que él mismo
// subió al chat; no se guarda ni se usa para nada más.
function credencialDelEvento(auth: Anidado): CredencialDelEvento | undefined {
  const dominio = hoja(auth, "domain");
  const accessToken = hoja(auth, "access_token");
  return dominio && accessToken ? { dominio, accessToken } : undefined;
}
