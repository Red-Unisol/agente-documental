import type { Archivo, Etapa, Mensaje } from "../../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion, ReciboCargado } from "../../dominio/tipos.js";
import type { ClienteCrm, DestinoDeDerivacion, PedidoDelAgente } from "../../puertos/cliente-crm.js";
import type { DevolucionANexo, ResultadoDeDevolucion } from "../nexo/devolucion-nexo.js";
import type { SolicitudesWeb } from "../solicitudes/solicitudes-web.js";
import { normalizarCuil } from "../../dominio/verificacion/identidad.js";
import type { ClienteBitrix } from "./cliente-rest.js";
import { nombreParaElRecibo } from "./copia-de-negociacion.js";
import { type DefinicionesDeCampos, type EtapaDelEmbudo, estadoDeNegociacion } from "./datos-de-negociacion.js";
import type { MapeoDeBitrix } from "./mapeo.js";

// CRM real sobre la aplicación local. Cada método es una operación de negocio del
// agente traducida a una o dos llamadas REST; el motivo de una derivación va al
// timeline de la negociación, que el socio no ve.
const NOMBRE_DE_ETAPA: Record<Etapa, string> = {
  DOCUMENTACION: "DOCUMENTACIÓN",
  REVISION_DOCUMENTAL: "REVISIÓN DOCUMENTAL",
  DOCU_RECIBIDA: "DOCU RECIBIDA",
  FALTA_DOCUMENTACION: "FALTA DOCUMENTACIÓN",
};

// A quién pasa el chat cuando el agente termina: a una persona (derivación) o a un vendedor para la oferta.
type Pase = DestinoDeDerivacion | "oferta";

const EQUIPO: Partial<Record<Pase, string>> = { cobranzas: "Cobranzas", beneficios: "Beneficios" };
const RESULTADO: Record<Pase, ResultadoDeDevolucion> = { oferta: "documentacion_ok", vendedor: "derivada", analista: "derivada", cobranzas: "cobranzas", beneficios: "beneficios" };

// Por los primeros bytes: el nombre y el tipo dependen de cómo se subió el archivo.
export function tipoPorContenido(bytes: Uint8Array): string | undefined {
  const inicio = Buffer.from(bytes.subarray(0, 4)).toString("hex");
  if (inicio === "25504446") return "application/pdf";
  if (inicio.startsWith("ffd8ff")) return "image/jpeg";
  return inicio === "89504e47" ? "image/png" : undefined;
}

export class CrmBitrix implements ClienteCrm {
  private readonly negociacionPorChat = new Map<string, string>();
  private readonly transferenciasPendientes = new Map<string, Pase>();
  private readonly comentarioDeConversacion = new Map<string, number>();
  // Cuánto espera antes de pasar el chat cuando no se pudo crear la solicitud (en las pruebas, 0).
  esperaAntesDelRescateMs = 15_000;
  // Las definiciones de campos y las etapas del embudo no cambian mientras el proceso corre.
  private definiciones: Promise<DefinicionesDeCampos> | undefined;
  private etapas: Promise<EtapaDelEmbudo[]> | undefined;

  constructor(
    private readonly cliente: ClienteBitrix,
    private readonly mapeo: MapeoDeBitrix,
    // En VENTAS el chat no va a un usuario fijo: el agente le devuelve la gestión a Nexo y Nexo la reparte.
    private readonly nexo?: DevolucionANexo,
    // Con el recibo aceptado, el agente además crea la solicitud, a nombre de este usuario de Bitrix.
    private readonly solicitudes?: { web: Pick<SolicitudesWeb, "crear">; usuario: number },
  ) {}

  // El chat de Canales Abiertos y la negociación se conocen al abrir la conversación;
  // el motivo de una derivación se anota en la negociación, no en el chat.
  vincularChat(chatId: string, negociacionId: string): void {
    // Si el chat cambia de negociación (modo de prueba), la copia de la conversación va a un comentario nuevo en la nueva.
    if (this.negociacionPorChat.get(chatId) !== negociacionId) this.comentarioDeConversacion.delete(chatId);
    this.negociacionPorChat.set(chatId, negociacionId);
  }

  // Quién tiene asignada la negociación hoy; en modo asignación decide si el agente atiende.
  async responsable(negociacionId: string): Promise<number> {
    return (await this.asignacion(negociacionId)).responsableId;
  }

  async asignacion(negociacionId: string): Promise<{ responsableId: number; esDelEmbudo: boolean }> {
    const negociacion = await this.cliente.llamar<{ ASSIGNED_BY_ID?: string; CATEGORY_ID?: string }>("crm.deal.get", { id: negociacionId });
    return { responsableId: Number(negociacion.ASSIGNED_BY_ID ?? 0), esDelEmbudo: Number(negociacion.CATEGORY_ID) === this.mapeo.embudo };
  }

  async estadoDeNegociacion(negociacionId: string): Promise<EstadoDeNegociacion> {
    this.definiciones ??= this.cliente.llamar<DefinicionesDeCampos>("crm.deal.fields");
    const negociacion = await this.cliente.llamar<Record<string, unknown>>("crm.deal.get", { id: negociacionId });
    return estadoDeNegociacion(negociacion, await this.definiciones, await this.etapasDelEmbudo(), this.mapeo);
  }

  private etapasDelEmbudo(): Promise<EtapaDelEmbudo[]> {
    this.etapas ??= this.cliente.llamar<EtapaDelEmbudo[]>("crm.status.list", {
      filter: { ENTITY_ID: this.mapeo.embudo === 0 ? "DEAL_STAGE" : `DEAL_STAGE_${this.mapeo.embudo}` },
    });
    return this.etapas;
  }

  async bajarRecibo({ id, ruta }: ReciboCargado): Promise<Archivo> {
    const { bytes, nombre } = await this.cliente.descargarDelCrm(ruta);
    const tipoMime = tipoPorContenido(bytes);
    if (!tipoMime) throw new Error("el archivo cargado no es una foto ni un PDF");
    return { id: `crm-${id}`, nombre: nombreParaElRecibo(nombre, tipoMime), tipoMime, bytes };
  }

  async cargarRecibo(negociacionId: string, archivo: Archivo): Promise<void> {
    await this.cliente.llamar("crm.deal.update", {
      id: negociacionId,
      fields: { [this.mapeo.campos.recibo]: { fileData: [archivo.nombre, Buffer.from(archivo.bytes).toString("base64")] } },
    });
  }

  // El agente es el vendedor: la solicitud se crea en cuanto tiene los datos, sin esperarla ni pasar el chat.
  async crearSolicitud(negociacionId: string, pedido: PedidoDelAgente): Promise<void> {
    if (this.solicitudes) void this.enviarSolicitud(negociacionId, pedido);
  }

  // El agente mueve la negociación sólo entre sus etapas de documentación. Si está en cualquier otra
  // (una anterior como presentación, oferta, validación, una etapa de cierre), no la toca: el socio
  // puede escribir en cualquier momento y una consulta o un recibo no tienen que hacerla saltar,
  // retroceder ni reabrirla. Deja la nota y nada más.
  async moverEtapa(negociacionId: string, etapa: Etapa, motivo?: string): Promise<boolean> {
    const { STAGE_ID: actual } = await this.cliente.llamar<{ STAGE_ID?: string }>("crm.deal.get", { id: negociacionId });
    if (!Object.values(this.mapeo.etapas).includes(actual ?? "")) {
      if (motivo) await this.anotar(negociacionId, `Agente documental: ${motivo} La negociación no está en una etapa de documentación, así que no se movió de etapa.`);
      return false;
    }
    await this.cliente.llamar("crm.deal.update", { id: negociacionId, fields: { STAGE_ID: this.mapeo.etapas[etapa] } });
    if (motivo) await this.anotar(negociacionId, `Agente documental: pasa a ${NOMBRE_DE_ETAPA[etapa]}. ${motivo}`);
    return true;
  }

  // En las etapas de documentación la mueve el agente; en cualquier otra ya la siguió alguien.
  async estaEnSusEtapas(negociacionId: string): Promise<boolean> {
    const { STAGE_ID } = await this.cliente.llamar<{ STAGE_ID?: string }>("crm.deal.get", { id: negociacionId });
    return Object.values(this.mapeo.etapas).includes(STAGE_ID ?? "");
  }

  // La persona no contestó más. El motivo de la lista es «Otro motivo»; el real queda en la nota.
  async cerrarSinRespuesta(negociacionId: string, porque = "no mandó el recibo y pasaron 8 días desde su último mensaje."): Promise<void> {
    const { etapa, campoDelMotivo, motivo } = this.mapeo.cierre;
    await this.cliente.llamar("crm.deal.update", { id: negociacionId, fields: { STAGE_ID: etapa, [campoDelMotivo]: motivo } });
    await this.anotar(negociacionId, `Agente documental: se cierra porque ${porque}`);
  }

  async estaCerradaSinAvanzar(negociacionId: string): Promise<boolean> {
    const { STAGE_ID } = await this.cliente.llamar<{ STAGE_ID?: string }>("crm.deal.get", { id: negociacionId });
    return STAGE_ID === this.mapeo.cierre.etapa;
  }

  // El motivo se anota ya; la transferencia queda pendiente hasta que el bot mande su última
  // respuesta: al transferir sale del chat y después no puede escribir.
  async transferirConversacion(chatId: string, destino: DestinoDeDerivacion, motivo: string): Promise<void> {
    this.transferenciasPendientes.set(chatId, destino); // Reemplaza un pase "oferta" del mismo turno.
    const negociacionId = this.negociacionPorChat.get(chatId);
    if (!negociacionId) return;
    const aQuien = this.nexo ? (EQUIPO[destino] ?? "un vendedor (lo reparte Nexo)") : destino;
    await this.anotar(negociacionId, `Agente documental: chat derivado a ${aQuien}. Motivo: ${motivo}`);
  }

  // Un pase que ya se anotó y no se completó: se vuelve a intentar sin repetir la nota.
  retomarTransferencia(chatId: string, negociacionId: string, destino: DestinoDeDerivacion): void {
    this.vincularChat(chatId, negociacionId);
    this.transferenciasPendientes.set(chatId, destino);
  }

  // Le devuelve la negociación a Nexo sin tocar el chat. Si Nexo no contesta, falla.
  async devolverSoloANexo(negociacionId: string): Promise<void> {
    await this.nexo?.devolver(negociacionId, "derivada");
  }

  // Si en el mismo turno también deriva, gana la derivación: el vendedor la recibe igual y sabe que hubo un problema.
  async pasarParaLaOferta(chatId: string): Promise<void> {
    if (this.nexo && !this.transferenciasPendientes.has(chatId)) this.transferenciasPendientes.set(chatId, "oferta");
  }

  // Un solo comentario por chat, que se vuelve a escribir entero después de cada mensaje.
  async copiarConversacion(chatId: string, mensajes: Mensaje[], sesionId?: string): Promise<void> {
    const negociacionId = this.negociacionPorChat.get(chatId);
    if (!negociacionId || !mensajes.length) return;
    const texto = transcripcion(chatId, mensajes, sesionId);
    const existente = this.comentarioDeConversacion.get(chatId) ?? (await this.comentarioExistente(negociacionId, chatId));
    if (existente) {
      await this.cliente.llamar("crm.timeline.comment.update", { id: existente, fields: { COMMENT: texto } });
      return;
    }
    this.comentarioDeConversacion.set(chatId, await this.comentar(negociacionId, texto));
  }

  // Tras un reinicio el mapa está vacío: se busca el comentario de este chat en la negociación.
  private async comentarioExistente(negociacionId: string, chatId: string): Promise<number | undefined> {
    const comentarios = await this.cliente.llamar<{ ID: string; COMMENT: string }[]>("crm.timeline.comment.list", {
      filter: { ENTITY_ID: Number(negociacionId), ENTITY_TYPE: "deal" },
      select: ["ID", "COMMENT"],
    });
    const propio = comentarios.find((c) => c.COMMENT.includes(marcaDelChat(chatId)));
    if (propio) this.comentarioDeConversacion.set(chatId, Number(propio.ID));
    return propio ? Number(propio.ID) : undefined;
  }

  private async comentar(negociacionId: string, texto: string): Promise<number> {
    return this.cliente.llamar<number>("crm.timeline.comment.add", {
      fields: { ENTITY_ID: Number(negociacionId), ENTITY_TYPE: "deal", COMMENT: texto },
    });
  }

  // En una conversación de prueba la derivación queda anotada pero el chat no se transfiere: quien
  // prueba sigue con el agente para poder arrancar otra prueba en el mismo chat.
  descartarTransferencia(chatId: string): void {
    this.transferenciasPendientes.delete(chatId);
  }

  // Al final del turno, si hubo una derivación, el chat pasa a quien corresponda.
  async completarTransferencia(chatId: string): Promise<void> {
    await this.pasarElChat(chatId);
  }

  // Nunca falla hacia afuera: queda en el log, sin datos de la persona.
  private async enviarSolicitud(negociacionId: string, pedido: PedidoDelAgente): Promise<void> {
    if (!this.solicitudes) return;
    const { recibo, datos: { bruto, cuil, apellido, nombres }, cbu, email, constancia, domicilio } = pedido;
    try {
      const negociacion = await this.cliente.llamar<Record<string, unknown>>("crm.deal.get", { id: negociacionId });
      const contacto = Number(negociacion.CONTACT_ID)
        ? await this.cliente.llamar<Record<string, unknown>>("crm.contact.get", { id: negociacion.CONTACT_ID })
        : {};
      const nacimiento = /^(19|20)\d\d-\d\d-\d\d/.exec(texto(contacto.BIRTHDATE))?.[0];
      const celular = celularDe(contacto.PHONE);
      const solicitudId = await this.solicitudes.web.crear({
        negociacionId,
        vendedorBitrixId: String(this.solicitudes.usuario),
        lineaNexo: texto(negociacion[this.mapeo.campos.linea]),
        titular: {
          // El titular del recibo aceptado; si el recibo no lo trae separado, el del contacto.
          nombre: nombres ?? (texto(contacto.NAME) || SIN_DATO),
          apellido: apellido ?? (texto(contacto.LAST_NAME) || SIN_DATO),
          // El CUIL puede venir como número con decimales ("20123456786.00").
          cuit: cuil ?? normalizarCuil(texto(negociacion[this.mapeo.campos.cuil]).split(/[.,]/)[0] ?? ""),
          ...(nacimiento && { fechaNacimiento: nacimiento }),
          ...(celular && { celular }),
          ...(cbu && { cbu }),
          ...(email && { email }),
        },
        ...(bruto && { montoRecibo: bruto }),
        ...(domicilio && { domicilio }),
        recibo: { nombre: recibo.nombre, contenidoBase64: Buffer.from(recibo.bytes).toString("base64") },
        ...(constancia && { constanciaCbu: { nombre: constancia.nombre, contenidoBase64: Buffer.from(constancia.bytes).toString("base64") } }),
      });
      console.info(`Solicitud ${solicitudId} creada para la negociación ${negociacionId}.`);
    } catch (error) {
      const motivo = error instanceof Error ? error.message : String(error);
      console.error(`No se creó la solicitud de la negociación ${negociacionId}: ${motivo}`);
      await this.rescatarSolicitud(negociacionId, pedido.chatId, motivo);
    }
  }

  // El socio ya escuchó que su solicitud pasa a análisis: si no se pudo crear, el caso no puede quedar sin nadie.
  // Queda anotado en la negociación y el chat pasa a un vendedor (por Nexo, o a la cola), como una derivación.
  private async rescatarSolicitud(negociacionId: string, chatId: string | undefined, motivo: string): Promise<void> {
    const aQuien = chatId ? " El chat pasa a un vendedor: completala a mano (cargarla o enviarla a Riesgo) con el recibo y los datos de la conversación." : "";
    await this.anotar(negociacionId, `Agente documental: la solicitud no quedó enviada a Riesgo en Solicitudes Web (${motivo}).${aQuien}`);
    if (!chatId) return;
    try {
      // El alta corre mientras el bot contesta: se espera a que mande su respuesta, porque al pasar el chat sale de él.
      await new Promise((listo) => setTimeout(listo, this.esperaAntesDelRescateMs));
      this.negociacionPorChat.set(chatId, negociacionId);
      this.transferenciasPendientes.set(chatId, "vendedor");
      await this.pasarElChat(chatId);
    } catch (error) {
      console.error(`Pase del chat ${chatId} tras la solicitud fallida: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async pasarElChat(chatId: string): Promise<void> {
    const pase = this.transferenciasPendientes.get(chatId);
    if (!pase) return;
    this.transferenciasPendientes.delete(chatId);
    if (this.nexo) {
      await this.devolverANexo(chatId, pase);
      return;
    }
    const usuario = pase === "oferta" ? undefined : this.mapeo.usuariosDeDerivacion?.[pase];
    if (usuario) await this.cliente.llamar("imopenlines.bot.session.transfer", { CHAT_ID: Number(chatId), USER_ID: usuario, LEAVE: "Y" });
    else await this.aLaCola(chatId);
  }

  // Nexo reasigna la negociación y el chat a un vendedor; con ese cambio de negociación el bot suelta el chat
  // (modo asignación). Si Nexo no la reparte (no se la había dado al agente, está apagado o no responde), o no se
  // sabe de qué negociación es, el chat va a la cola del canal: nunca queda con el bot sin nadie que lo siga.
  private async devolverANexo(chatId: string, pase: Pase): Promise<void> {
    const negociacionId = this.negociacionPorChat.get(chatId);
    if (!negociacionId) {
      await this.aLaCola(chatId);
      return;
    }
    let motivo: string;
    try {
      if ((await this.nexo!.devolver(negociacionId, RESULTADO[pase])) === "recibida") return;
      motivo = "Nexo no se la había dado al agente";
    } catch (error) {
      motivo = `Nexo no respondió: ${error instanceof Error ? error.message : String(error)}`;
      console.error(`Devolución a Nexo de la negociación ${negociacionId} (chat ${chatId}): ${motivo}`);
    }
    await this.aLaCola(chatId);
    await this.anotar(negociacionId, `Agente documental: no se pudo devolver la negociación a Nexo (${motivo}); el chat quedó en la cola del canal.`);
  }

  // Una persona del equipo tomó el chat: la negociación pasa a su nombre. Con eso deja de ser del agente y ningún
  // cambio posterior le devuelve el chat al bot. Sólo se llama para negociaciones del embudo a nombre del agente.
  // Si Bitrix falla, queda un comentario para pasarla a mano; el aviso a Nexo que sigue igual puede arreglarlo.
  async pasarNegociacion(negociacionId: string, usuario: number): Promise<void> {
    try {
      await this.cliente.llamar("crm.deal.update", { id: negociacionId, fields: { ASSIGNED_BY_ID: usuario } });
    } catch (error) {
      const motivo = error instanceof Error ? error.message : String(error);
      console.error(`Pase de la negociación ${negociacionId} al usuario ${usuario}: ${motivo}`);
      await this.anotarQueNoSePudoPasar(negociacionId, motivo);
    }
  }

  async anotarQueNoSePudoPasar(negociacionId: string, motivo: string): Promise<void> {
    await this.anotar(negociacionId, `Agente documental: una persona tomó el chat, pero no se pudo pasar la negociación a su nombre (${motivo}). Pasala a mano.`);
  }

  // Si no se pudo leer la negociación, no se sabe si era del agente: que la revisen antes de reasignarla.
  async anotarQueNoSePudoRevisar(negociacionId: string, motivo: string): Promise<void> {
    await this.anotar(negociacionId, `Agente documental: una persona tomó el chat, pero no se pudo revisar la negociación (${motivo}). Si está a nombre del agente, pasala a mano a quien tomó el chat.`);
  }

  // Best effort: si tampoco se puede comentar, queda sólo el log.
  async anotar(negociacionId: string, texto: string): Promise<void> {
    try {
      await this.comentar(negociacionId, texto);
    } catch (error) {
      console.error(`Comentario en la negociación ${negociacionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Y se le avisa a Nexo, para que la gestión deje de figurar como del agente: Nexo ve que el chat ya es de esa
  // persona y la registra a su nombre (atencion_humana), así una reapertura vuelve a ella. Si Nexo falla, la
  // negociación ya está a nombre de la persona: sólo queda anotado.
  async avisarQueLaTomoUnaPersona(chatId: string, negociacionId: string): Promise<void> {
    if (!this.nexo) return;
    try {
      const respuesta = await this.nexo.devolver(negociacionId, "derivada");
      if (respuesta === "no_corresponde") console.info(`Nexo: la negociación ${negociacionId} (chat ${chatId}) no figuraba como del agente; no hizo nada.`);
    } catch (error) {
      const motivo = `Nexo no respondió: ${error instanceof Error ? error.message : String(error)}`;
      console.error(`Aviso a Nexo de la negociación ${negociacionId} (chat ${chatId}, tomado por una persona): ${motivo}`);
      await this.anotar(negociacionId, `Agente documental: una persona tomó el chat y la negociación pasó a su nombre, pero no se pudo avisar a Nexo (${motivo}). Si el socio vuelve a escribir, Nexo puede mandarle el chat al agente.`);
    }
  }

  private async aLaCola(chatId: string): Promise<void> {
    await this.cliente.llamar("imopenlines.bot.session.operator", { CHAT_ID: Number(chatId) });
  }
}

// Solicitudes Web pide nombre y apellido; si el contacto no los tiene, el vendedor los corrige.
const SIN_DATO = "VERIFICAR";

const texto = (valor: unknown): string => (valor === null || valor === undefined ? "" : String(valor).trim());

const HORA = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Argentina/Cordoba" });
const FECHA = new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Cordoba" });

const marcaDelChat = (chatId: string) => `chat ${chatId}`;

function transcripcion(chatId: string, mensajes: Mensaje[], sesionId?: string): string {
  const lineas = mensajes.map((m) => {
    const quien = m.direccion === "saliente" ? "[B]Agente[/B]" : "[B]Socio[/B]";
    const adjunto = m.archivoId ? " [I]adjunta un archivo[/I]" : "";
    const texto = m.texto === "(archivo)" ? "" : `\n${m.texto}`;
    return `${quien} · ${HORA.format(m.at)}${adjunto}${texto}`;
  });
  const enlace = sesionId ? `\n\nVer la conversación en Bitrix: [URL=/online/?IM_HISTORY=imol|${sesionId}]conversación #${sesionId}[/URL] (Contact Center → Conversaciones).` : "";
  return `[B]CHAT DE PRUEBA · conversación con el agente documental[/B] · ${FECHA.format(mensajes[0]!.at)} · ${marcaDelChat(chatId)}\nEl chat no está vinculado a esta negociación (chat público, visitante anónimo), así que el agente copia acá la conversación completa.\n\n${lineas.join("\n")}${enlace}`;
}

// El celular del contacto, que Nexo guarda con el número del WhatsApp (+549 y 10 dígitos), como lo guarda
// Solicitudes Web: +54 y 10 dígitos. El primero que tenga ese largo; si ninguno, sin celular.
function celularDe(telefonos: unknown): string | undefined {
  if (!Array.isArray(telefonos)) return undefined;
  for (const telefono of telefonos as { VALUE?: unknown }[]) {
    const nacional = texto(telefono?.VALUE).replace(/\D/g, "").replace(/^54/, "").replace(/^9/, "").replace(/^0/, "");
    if (nacional.length === 10) return `+54${nacional}`;
  }
  return undefined;
}
