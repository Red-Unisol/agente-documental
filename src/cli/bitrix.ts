// Puesta en marcha del agente dentro de Bitrix (embudo de prueba o VENTAS, según AGENTE_EMBUDO):
//   tsx src/cli/bitrix.ts registrar-bot              registra el chatbot de Canales Abiertos
//   tsx src/cli/bitrix.ts crear-negociacion-prueba   crea una negociación ficticia en el embudo 19
//   tsx src/cli/bitrix.ts crear-canal-prueba         crea un Canal Abierto de prueba atendido por el bot
//   tsx src/cli/bitrix.ts actualizar-url             apunta los eventos del bot a BITRIX24_URL_PUBLICA (mudanza de servidor)
//   tsx src/cli/bitrix.ts vincular-eventos           suscribe el cambio de negociación (disparador por asignación)
//   tsx src/cli/bitrix.ts tomar-chat <chatId>        mete el bot en un chat ya abierto (a mano)
//   tsx src/cli/bitrix.ts copiar-negociacion <id>    copia una negociación al embudo de prueba (la original no se toca)
//   tsx src/cli/bitrix.ts servir                     escucha los eventos y atiende los chats
import { join } from "node:path";
import { crearModelos } from "../adaptadores/modelos.js";
import { BotDeBitrix, registrarBot } from "../adaptadores/bitrix/bot.js";
import { ClienteBitrix } from "../adaptadores/bitrix/cliente-rest.js";
import { CopiaDeNegociacion } from "../adaptadores/bitrix/copia-de-negociacion.js";
import { CrmBitrix } from "../adaptadores/bitrix/crm-bitrix.js";
import { FichasDesdeBitrix } from "../adaptadores/bitrix/fichas-bitrix.js";
import { mapeoDeVentas, mapeoDelEmbudoDePrueba } from "../adaptadores/bitrix/mapeo.js";
import { leerListaBlanca } from "../adaptadores/bitrix/politica-de-atencion.js";
import { SesionesDeBitrix } from "../adaptadores/bitrix/sesiones-bitrix.js";
import { crearServidorDeEventos } from "../adaptadores/bitrix/servidor-eventos.js";
import { TokensEnArchivo } from "../adaptadores/bitrix/tokens.js";
import { DevolucionANexo } from "../adaptadores/nexo/devolucion-nexo.js";
import { claveDeAvisos } from "../adaptadores/solicitudes/avisos.js";
import { SolicitudesWeb } from "../adaptadores/solicitudes/solicitudes-web.js";
import { ChatsTomadosEnArchivos } from "../adaptadores/archivos/chats-tomados.js";
import { ConversacionesEnArchivos } from "../adaptadores/archivos/conversaciones-en-archivos.js";
import { ConfiguracionEnMemoria, RelojDelSistema } from "../adaptadores/memoria/repositorios.js";
import { configuracionInicial } from "../aplicacion/configuracion-inicial.js";
import type { Dependencias } from "../aplicacion/dependencias.js";
import { leerEntorno, leerEntornoBitrix, modelosElegidos } from "../configuracion/entorno.js";

const RUTA_DE_EVENTOS = "/bitrix/eventos";

const entornoBitrix = leerEntornoBitrix();
const tokens = new TokensEnArchivo(entornoBitrix.BITRIX24_TOKENS_ARCHIVO);
const credenciales =
  entornoBitrix.BITRIX24_APP_CLIENT_ID && entornoBitrix.BITRIX24_APP_CLIENT_SECRET
    ? { clientId: entornoBitrix.BITRIX24_APP_CLIENT_ID, clientSecret: entornoBitrix.BITRIX24_APP_CLIENT_SECRET }
    : undefined;
const cliente = new ClienteBitrix(tokens, credenciales);
// Las negociaciones y copias de prueba van siempre al embudo 19; el agente atiende el de AGENTE_EMBUDO.
const mapeoDePrueba = mapeoDelEmbudoDePrueba(entornoBitrix.BITRIX24_USUARIO_PRUEBA);
const mapeo = entornoBitrix.AGENTE_EMBUDO === "ventas" ? mapeoDeVentas() : mapeoDePrueba;
const nexo = entornoBitrix.NEXO_URL_DEVOLUCIONES && entornoBitrix.NEXO_AGENTE_VENDEDOR_TOKEN
  ? new DevolucionANexo(entornoBitrix.NEXO_URL_DEVOLUCIONES, entornoBitrix.NEXO_AGENTE_VENDEDOR_TOKEN)
  : undefined;
// Sólo en VENTAS: las negociaciones del embudo de prueba no son solicitudes.
const solicitudes = nexo && entornoBitrix.SOLICITUDES_WEB_URL && entornoBitrix.SOLICITUDES_WEB_TOKEN && entornoBitrix.BITRIX24_USUARIO_AGENTE
  ? { web: new SolicitudesWeb(entornoBitrix.SOLICITUDES_WEB_URL, entornoBitrix.SOLICITUDES_WEB_TOKEN), usuario: entornoBitrix.BITRIX24_USUARIO_AGENTE }
  : undefined;
const urlDeEventos = new URL(RUTA_DE_EVENTOS, entornoBitrix.BITRIX24_URL_PUBLICA).toString();

const comandos: Record<string, () => Promise<void>> = {
  async "registrar-bot"() {
    const botId = await registrarBot(cliente, urlDeEventos);
    await tokens.guardar({ ...(await tokens.leer()), botId });
    console.log(`Bot registrado con id ${botId}; eventos en ${urlDeEventos}`);
  },

  async "crear-negociacion-prueba"() {
    const campos = await cliente.llamar<Record<string, { items?: { ID: string; VALUE: string }[] }>>("crm.deal.fields");
    const idDeOpcion = (campo: string, patron: RegExp) => campos[campo]?.items?.find((item) => patron.test(item.VALUE))?.ID;
    const contactoId = await cliente.llamar<number>("crm.contact.add", { fields: { NAME: "Mariana", LAST_NAME: "Prueba Pulso (ficticia)", SOURCE_ID: "OTHER" } });
    const negociacionId = await cliente.llamar<number>("crm.deal.add", {
      fields: {
        TITLE: "PRUEBA PULSO · Mariana (ficticia)",
        CATEGORY_ID: mapeoDePrueba.embudo,
        STAGE_ID: mapeoDePrueba.etapas.DOCUMENTACION,
        CONTACT_ID: contactoId,
        [mapeoDePrueba.campos.dni]: "12345678",
        [mapeoDePrueba.campos.provincia]: idDeOpcion(mapeoDePrueba.campos.provincia, /catamarca/i),
        [mapeoDePrueba.campos.convenio]: idDeOpcion(mapeoDePrueba.campos.convenio, /linea propia/i),
        [mapeoDePrueba.campos.situacionLaboral]: idDeOpcion(mapeoDePrueba.campos.situacionLaboral, /^empleado publico provincial$/i),
        [mapeoDePrueba.campos.empleador]: "Ministerio de Educación de Catamarca",
      },
    });
    console.log(`Negociación de prueba ${negociacionId} (contacto ${contactoId}) en el embudo ${mapeoDePrueba.embudo}. Poné BITRIX24_NEGOCIACION_PRUEBA=${negociacionId}`);
  },

  async "crear-canal-prueba"() {
    const { botId } = await tokens.leer();
    if (!botId) throw new Error("Primero registrá el bot (registrar-bot)");
    const lineaId = await cliente.llamar<number>("imopenlines.config.add", {
      PARAMS: {
        LINE_NAME: "PRUEBA PULSO · Agente documental",
        ACTIVE: "Y",
        CRM: "Y",
        CRM_CREATE: "none",
        CRM_FORWARD: "N",
        QUEUE_TYPE: "all",
        QUEUE: [entornoBitrix.BITRIX24_USUARIO_PRUEBA],
        WELCOME_MESSAGE: "N",
        WELCOME_BOT_ENABLE: "Y",
        WELCOME_BOT_ID: botId,
        WELCOME_BOT_JOIN: "always",
        WELCOME_BOT_TIME: 0,
        WELCOME_BOT_LEFT: "queue",
      },
    });
    console.log(`Canal Abierto de prueba ${lineaId} con el bot ${botId}. Activá "Chat en vivo" para ese canal en el Contact Center y compartí el enlace público.`);
  },

  // Mudanza de servidor: apunta los eventos del bot (y el de cambio de negociación, si estaba suscripto) a
  // BITRIX24_URL_PUBLICA. Antes hay que cambiar la URL de la aplicación local en Bitrix: sólo acepta su mismo dominio.
  async "actualizar-url"() {
    const { botId } = await tokens.leer();
    if (!botId) throw new Error("Primero registrá el bot (registrar-bot)");
    await cliente.llamar("imbot.update", { BOT_ID: botId, FIELDS: { EVENT_MESSAGE_ADD: urlDeEventos, EVENT_WELCOME_MESSAGE: urlDeEventos, EVENT_BOT_DELETE: urlDeEventos } });
    console.log(`Bot ${botId}: eventos en ${urlDeEventos}`);
    const vinculados = await cliente.llamar<{ event: string; handler: string }[]>("event.get");
    const anteriores = vinculados.filter((e) => e.event.toUpperCase() === "ONCRMDEALUPDATE" && e.handler !== urlDeEventos && e.handler.endsWith(RUTA_DE_EVENTOS));
    for (const anterior of anteriores) await cliente.llamar("event.unbind", { event: "ONCRMDEALUPDATE", handler: anterior.handler });
    if (anteriores.length) {
      await cliente.llamar("event.bind", { event: "ONCRMDEALUPDATE", handler: urlDeEventos });
      console.log(`ONCRMDEALUPDATE → ${urlDeEventos}`);
    }
  },

  // El bot ya recibe sus propios eventos al registrarse; el cambio de negociación hay que pedirlo aparte.
  async "vincular-eventos"() {
    const vinculados = await cliente.llamar<{ event: string; handler: string }[]>("event.get");
    if (vinculados.some((e) => e.event.toUpperCase() === "ONCRMDEALUPDATE" && e.handler === urlDeEventos)) {
      console.log("ONCRMDEALUPDATE ya estaba vinculado");
      return;
    }
    await cliente.llamar("event.bind", { event: "ONCRMDEALUPDATE", handler: urlDeEventos });
    console.log(`ONCRMDEALUPDATE → ${urlDeEventos}`);
  },

  async "tomar-chat"() {
    const chatId = process.argv[3];
    if (!chatId) throw new Error("Falta el id del chat");
    if (!entornoBitrix.BITRIX24_USUARIO_AGENTE) throw new Error("Falta BITRIX24_USUARIO_AGENTE");
    const { botId } = await tokens.leer();
    if (!botId) throw new Error("Primero registrá el bot (registrar-bot)");
    console.log(await new SesionesDeBitrix(cliente, botId).tomarChat(chatId, entornoBitrix.BITRIX24_USUARIO_AGENTE));
  },

  async "copiar-negociacion"() {
    const negociacionId = /(\d+)\/?$/.exec(process.argv[3] ?? "")?.[1];
    if (!negociacionId) throw new Error("Falta el id o el enlace de la negociación");
    const copia = await copias.copiar(negociacionId);
    console.log(copia.esCopia ? `Negociación ${negociacionId} copiada en ${copia.negociacionId}` : `La negociación ${negociacionId} ya es del embudo de prueba`);
    console.log(`Etapa: ${copia.etapa} · mensajes de la conversación anterior: ${copia.mensajes.length}`);
    if (copia.recibo) console.log(`Recibo de la original: ${copia.recibo.estado}${copia.recibo.estado === "no se pudo copiar" ? ` (${copia.recibo.detalle})` : ""}`);
  },

  async servir() {
    const { botId } = await tokens.leer();
    if (!botId) throw new Error("Primero registrá el bot (registrar-bot)");
    // Sin clave arrancaría igual y derivaría todos los chats.
    const entorno = leerEntorno();
    if (entorno.AGENTE_PROVEEDOR === "anthropic" && !entorno.ANTHROPIC_API_KEY) throw new Error("Falta ANTHROPIC_API_KEY");
    console.log(`Modelo: ${modelosElegidos(entorno).conversacion}`);
    const listaBlanca = leerListaBlanca(entornoBitrix.AGENTE_LISTA_BLANCA);
    console.log(`Modo ${entornoBitrix.AGENTE_MODO}${entornoBitrix.BITRIX24_USUARIO_AGENTE ? ` · usuario del agente ${entornoBitrix.BITRIX24_USUARIO_AGENTE}` : ""}${listaBlanca ? ` · lista blanca de ${listaBlanca.telefonos.size} teléfono(s)` : " · sin lista blanca"}`);
    console.log(`Embudo ${mapeo.embudo} (${entornoBitrix.AGENTE_EMBUDO})${nexo ? " · devuelve la gestión a Nexo al terminar" : " · deriva a usuarios fijos"}`);
    console.log(`Crea la solicitud con los datos que junta (el agente es el vendedor): ${solicitudes ? entornoBitrix.SOLICITUDES_WEB_URL : "apagado"}`);
    console.log(`Modo de prueba con negociaciones reales: ${entornoBitrix.AGENTE_CLAVE_DE_PRUEBAS ? "encendido" : "apagado"} (AGENTE_CLAVE_DE_PRUEBAS)`);
    const bot = new BotDeBitrix(
      {
        botId,
        negociacionDePrueba: entornoBitrix.BITRIX24_NEGOCIACION_PRUEBA,
        modo: entornoBitrix.AGENTE_MODO,
        usuarioAgente: entornoBitrix.BITRIX24_USUARIO_AGENTE,
        listaBlanca,
        claveDePruebas: entornoBitrix.AGENTE_CLAVE_DE_PRUEBAS,
        receptoresDeNexo: entornoBitrix.NEXO_RECEPTORES?.split(",").map(Number),
      },
      { cliente, crm, fichas: new FichasDesdeBitrix(cliente, mapeo), sesiones: new SesionesDeBitrix(cliente, botId), copias, chatsTomados: new ChatsTomadosEnArchivos(join(entornoBitrix.AGENTE_DATOS_CARPETA, "tomados")), dependencias: { ...armarDependencias(crm), ...(solicitudes && { solicitudes: solicitudes.web }) }, prestamos: solicitudes?.web, nexo },
    );
    // Cada 10 minutos, los chats que esperan el CBU o el domicilio: recordatorio a las 4 horas y solicitud a las 24.
    setInterval(() => {
      bot.seguirDatosPendientes().then(
        ({ recordados, vencidos }) => (recordados.length || vencidos.length) && console.info(`Datos pendientes: ${recordados.length} recordatorio(s), ${vencidos.length} solicitud(es) creadas con lo que había.`),
        (error) => console.error(`Datos pendientes: ${error instanceof Error ? error.message : String(error)}`),
      );
      // Las que todavía no mandaron el recibo.
      bot.seguirRecibos().then(
        (recordados) => recordados.length && console.info(`Recibos pendientes: ${recordados.length} recordatorio(s).`),
        (error) => console.error(`Recibos pendientes: ${error instanceof Error ? error.message : String(error)}`),
      );
      // Las que en 8 días no volvieron a escribir.
      bot.cerrarSinRespuesta().then(
        (cerradas) => cerradas.length && console.info(`Sin respuesta en 8 días: ${cerradas.length} negociación(es) cerrada(s).`),
        (error) => console.error(`Sin respuesta en 8 días: ${error instanceof Error ? error.message : String(error)}`),
      );
      // Y las que Riesgo preaprobó: el enlace para elegir monto y cuotas, y su recordatorio.
      bot.seguirPreaprobadas().then(
        ({ enviados, recordados, plantillas, cerradas, aVendedor }) => (enviados.length || recordados.length || plantillas.length || cerradas.length || aVendedor.length)
          && console.info(`Préstamos preaprobados: ${enviados.length} enlace(s), ${recordados.length} recordatorio(s), ${plantillas.length} plantilla(s) pedida(s) a Nexo, ${cerradas.length} cerrada(s) sin respuesta, ${aVendedor.length} a un vendedor.`),
        (error) => console.error(`Préstamos preaprobados: ${error instanceof Error ? error.message : String(error)}`),
      );
      // Las que Riesgo devolvió o rechazó.
      bot.seguirDevoluciones().then(
        ({ pedidas, rechazadas, aVendedor, recordadas }) => (pedidas.length || rechazadas.length || aVendedor.length || recordadas.length)
          && console.info(`Devoluciones de Riesgo: ${pedidas.length} pedida(s) al socio, ${recordadas.length} recordatorio(s), ${aVendedor.length} a un vendedor, ${rechazadas.length} rechazo(s) avisado(s).`),
        (error) => console.error(`Devoluciones de Riesgo: ${error instanceof Error ? error.message : String(error)}`),
      );
    }, 10 * 60 * 1000);
    crearServidorDeEventos(bot, { volcarEventosEn: entornoBitrix.AGENTE_VOLCAR_EVENTOS, claveDeAvisos: solicitudes && entornoBitrix.SOLICITUDES_WEB_TOKEN && claveDeAvisos(entornoBitrix.SOLICITUDES_WEB_TOKEN) }).listen(entornoBitrix.BITRIX24_PUERTO_EVENTOS, () => console.log(`Agente escuchando eventos de Bitrix en :${entornoBitrix.BITRIX24_PUERTO_EVENTOS}${RUTA_DE_EVENTOS}`));
  },
};

const crm = new CrmBitrix(cliente, mapeo, nexo, solicitudes);
// La copia queda a nombre del usuario del agente (o del de prueba), nunca del vendedor de la negociación original.
const copias = new CopiaDeNegociacion(cliente, mapeoDePrueba, entornoBitrix.BITRIX24_USUARIO_AGENTE ?? entornoBitrix.BITRIX24_USUARIO_PRUEBA);

function armarDependencias(crmReal: CrmBitrix): Dependencias {
  const entorno = leerEntorno();
  return {
    ...crearModelos(entorno),
    crm: crmReal,
    conversaciones: new ConversacionesEnArchivos(entornoBitrix.AGENTE_DATOS_CARPETA),
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: new RelojDelSistema(),
  };
}

const comando = comandos[process.argv[2] ?? ""];
if (!comando) {
  console.error(`Comandos: ${Object.keys(comandos).join(", ")}`);
  process.exit(1);
}
comando().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
