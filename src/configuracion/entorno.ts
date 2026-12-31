import { existsSync } from "node:fs";
import { z } from "zod";

// Si hay un .env en la carpeta desde donde se corre, se carga. Lo que ya está definido en el entorno manda.
const ARCHIVO_DE_ENTORNO = ".env";
if (existsSync(ARCHIVO_DE_ENTORNO)) process.loadEnvFile(ARCHIVO_DE_ENTORNO);

// En un .env, "VARIABLE=" deja la variable definida y vacía: vale lo mismo que no ponerla.
function vacioEsAusente<T extends z.ZodType>(esquemaDelValor: T) {
  return z.preprocess((valor) => (valor === "" ? undefined : valor), esquemaDelValor);
}

const ESFUERZOS = ["low", "medium", "high", "xhigh", "max"] as const;

const esquema = z.object({
  // Con qué proveedor conversa y lee el agente. Cambiarlo, como cambiar de modelo, pide una corrida de evals.
  AGENTE_PROVEEDOR: vacioEsAusente(z.enum(["openai", "anthropic"]).default("anthropic")),
  OPENAI_API_KEY: vacioEsAusente(z.string().min(1).optional()),
  // Elegidos con los evals (evals/corridas): misma tasa de acierto que gpt-4.1 a una fracción del costo.
  OPENAI_MODELO_CONVERSACION: z.string().default("gpt-6-luna"),
  OPENAI_MODELO_LECTURA: z.string().default("gpt-6-luna"),
  // Relee los archivos que la primera lectura no dejó aceptar (fotos de baja calidad, sobre todo). Vacío = sin segunda lectura.
  OPENAI_MODELO_LECTURA_RESPALDO: z.string().default("gpt-6.1-terra"),
  // Sin clave, el SDK de Anthropic usa el perfil de `ant auth login` si lo hay.
  ANTHROPIC_API_KEY: vacioEsAusente(z.string().min(1).optional()),
  ANTHROPIC_MODELO_CONVERSACION: vacioEsAusente(z.string().default("claude-opus-5-5")),
  ANTHROPIC_MODELO_LECTURA: vacioEsAusente(z.string().default("claude-opus-5-5")),
  ANTHROPIC_MODELO_LECTURA_RESPALDO: vacioEsAusente(z.string().optional()),
  // Cuánto razona el modelo antes de responder: más esfuerzo, más tiempo y más tokens.
  ANTHROPIC_ESFUERZO_CONVERSACION: vacioEsAusente(z.enum(ESFUERZOS).default("low")),
  ANTHROPIC_ESFUERZO_LECTURA: vacioEsAusente(z.enum(ESFUERZOS).default("medium")),
}).refine((entorno) => entorno.AGENTE_PROVEEDOR !== "openai" || entorno.OPENAI_API_KEY, { path: ["OPENAI_API_KEY"], message: "Hace falta con AGENTE_PROVEEDOR=openai" });

export type Entorno = z.infer<typeof esquema>;

// Sólo hace falta para correr el bot contra Bitrix; la simulación y los evals no lo piden.
const esquemaBitrix = z.object({
  BITRIX24_TOKENS_ARCHIVO: z.string().min(1),
  BITRIX24_URL_PUBLICA: z.string().url(),
  BITRIX24_APP_CLIENT_ID: vacioEsAusente(z.string().optional()),
  BITRIX24_APP_CLIENT_SECRET: vacioEsAusente(z.string().optional()),
  BITRIX24_USUARIO_PRUEBA: z.coerce.number().int().positive(),
  BITRIX24_NEGOCIACION_PRUEBA: vacioEsAusente(z.string().optional()),
  BITRIX24_PUERTO_EVENTOS: z.coerce.number().int().default(3000),
  // Carpeta donde se guardan las conversaciones (un JSON por chat). Fuera del repo en producción.
  AGENTE_DATOS_CARPETA: z.string().default("datos/conversaciones"),
  // canal: atiende todo chat de la línea. asignacion: sólo si la negociación está asignada a BITRIX24_USUARIO_AGENTE.
  AGENTE_MODO: z.enum(["canal", "asignacion"]).default("canal"),
  BITRIX24_USUARIO_AGENTE: vacioEsAusente(z.coerce.number().int().positive().optional()),
  // Teléfonos habilitados (etapa 2), "tel[:negociación],tel[:negociación]". Vacío = sin restricción.
  AGENTE_LISTA_BLANCA: vacioEsAusente(z.string().optional()),
  // Modo de prueba con negociaciones reales: quien manda en el chat el enlace de una negociación y esta clave
  // hace que el agente la copie al embudo de prueba y siga ahí. Vacío = apagado (así va en producción).
  AGENTE_CLAVE_DE_PRUEBAS: vacioEsAusente(z.string().min(8).optional()),
  // Diagnóstico: archivo donde se anexa cada evento crudo que manda Bitrix (sin tokens).
  AGENTE_VOLCAR_EVENTOS: vacioEsAusente(z.string().optional()),
  // prueba: embudo 19, deriva al usuario de prueba. ventas: embudo 1, le devuelve la gestión a Nexo para que la reparta.
  AGENTE_EMBUDO: vacioEsAusente(z.enum(["prueba", "ventas"]).default("prueba")),
  // Ruta de Nexo para devolver la gestión (apps/nexo/reparto/views.py) y su token (el mismo que en Nexo).
  NEXO_URL_DEVOLUCIONES: vacioEsAusente(z.string().url().optional()),
  NEXO_AGENTE_VENDEDOR_TOKEN: vacioEsAusente(z.string().min(16).optional()),
  // Los mismos receptores de la cola que NEXO_BITRIX_RECEPTORES de Nexo, "57,132191": si uno toma un chat del bot,
  // no se le avisa a Nexo (ver BotDeBitrix.dejarleElCaso).
  NEXO_RECEPTORES: vacioEsAusente(z.string().regex(/^\d+(,\d+)*$/, "Usuarios separados por coma").optional()),
  // Solicitudes Web, para crear la solicitud cuando el agente acepta el recibo. Sin una de las dos, apagado.
  SOLICITUDES_WEB_URL: vacioEsAusente(z.string().url().optional()),
  SOLICITUDES_WEB_TOKEN: vacioEsAusente(z.string().min(16).optional()),
}).superRefine((entorno, contexto) => {
  const falta = (variable: string, mensaje: string) => contexto.addIssue({ code: "custom", path: [variable], message: mensaje });
  if (Boolean(entorno.NEXO_URL_DEVOLUCIONES) !== Boolean(entorno.NEXO_AGENTE_VENDEDOR_TOKEN)) falta("NEXO_AGENTE_VENDEDOR_TOKEN", "Van juntas con NEXO_URL_DEVOLUCIONES");
  if (entorno.AGENTE_EMBUDO !== "ventas") {
    // Nexo sólo reparte negociaciones de VENTAS: en el embudo de prueba las derivaciones van al usuario de prueba.
    if (entorno.NEXO_URL_DEVOLUCIONES) falta("NEXO_URL_DEVOLUCIONES", "Sólo con AGENTE_EMBUDO=ventas");
    return;
  }
  // En VENTAS sólo atiende lo que Nexo le asignó, y lo devuelve a Nexo: sin usuarios fijos ni copias de prueba.
  if (!entorno.NEXO_URL_DEVOLUCIONES) falta("NEXO_URL_DEVOLUCIONES", "Hace falta con AGENTE_EMBUDO=ventas");
  if (entorno.AGENTE_MODO !== "asignacion") falta("AGENTE_MODO", "Con AGENTE_EMBUDO=ventas va asignacion");
  if (!entorno.BITRIX24_USUARIO_AGENTE) falta("BITRIX24_USUARIO_AGENTE", "Hace falta con AGENTE_EMBUDO=ventas");
  if (entorno.AGENTE_CLAVE_DE_PRUEBAS) falta("AGENTE_CLAVE_DE_PRUEBAS", "Las copias de prueba van al embudo 19: no con AGENTE_EMBUDO=ventas");
});

// Sólo hace falta para el servidor que le contesta a Nexo (cli/pedidos.ts).
const esquemaDePedidos = z.object({
  NEXO_URL_PEDIDOS: z.string().url(),
  // El mismo en los dos sentidos: con él llama Nexo y con él se le contesta.
  NEXO_AGENTE_TOKEN: z.string().min(16),
  PEDIDOS_PUERTO: z.coerce.number().int().default(3001),
});

export type EntornoDePedidos = z.infer<typeof esquemaDePedidos>;

export function leerEntornoDePedidos(fuente: NodeJS.ProcessEnv = process.env): EntornoDePedidos {
  return validar(esquemaDePedidos, fuente);
}

export type EntornoBitrix = z.infer<typeof esquemaBitrix>;

export function leerEntorno(fuente: NodeJS.ProcessEnv = process.env): Entorno {
  return validar(esquema, fuente);
}

export function leerEntornoBitrix(fuente: NodeJS.ProcessEnv = process.env): EntornoBitrix {
  return validar(esquemaBitrix, fuente);
}

function validar<T>(esquemaDeEntorno: z.ZodType<T>, fuente: NodeJS.ProcessEnv): T {
  const resultado = esquemaDeEntorno.safeParse(fuente);
  if (!resultado.success) {
    const faltantes = resultado.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Faltan o son inválidas estas variables de entorno: ${faltantes}`);
  }
  return resultado.data;
}

export interface ModelosElegidos {
  conversacion: string;
  lectura: string;
  lecturaDeRespaldo?: string;
}

/** Qué modelos usa el agente según el entorno. */
export function modelosElegidos(entorno: Entorno): ModelosElegidos {
  const respaldo = entorno.AGENTE_PROVEEDOR === "anthropic" ? entorno.ANTHROPIC_MODELO_LECTURA_RESPALDO : entorno.OPENAI_MODELO_LECTURA_RESPALDO;
  return entorno.AGENTE_PROVEEDOR === "anthropic"
    ? { conversacion: entorno.ANTHROPIC_MODELO_CONVERSACION, lectura: entorno.ANTHROPIC_MODELO_LECTURA, ...(respaldo && { lecturaDeRespaldo: respaldo }) }
    : { conversacion: entorno.OPENAI_MODELO_CONVERSACION, lectura: entorno.OPENAI_MODELO_LECTURA, ...(respaldo && { lecturaDeRespaldo: respaldo }) };
}
