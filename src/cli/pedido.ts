import { crearModelos } from "../adaptadores/modelos.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { CrmSimulado } from "../adaptadores/memoria/crm-simulado.js";
import { PrecalificadorSimulado } from "../adaptadores/memoria/precalificador-simulado.js";
import { ConfiguracionEnMemoria, ConversacionesEnMemoria, RelojDelSistema } from "../adaptadores/memoria/repositorios.js";
import { atenderMensaje } from "../aplicacion/atender-mensaje.js";
import { atenderPedido } from "../aplicacion/atender-pedido.js";
import { configuracionInicial } from "../aplicacion/configuracion-inicial.js";
import type { Dependencias } from "../aplicacion/dependencias.js";
import { leerEntorno } from "../configuracion/entorno.js";
import { nuevoPedido, type DatosDelPedido, type PedidoDeDatos } from "../dominio/pedido/pedido-de-datos.js";
import type { CausaDePase } from "../puertos/precalificador.js";
import { cargarArchivo } from "./simulacion.js";

const CARPETA_DE_CASOS = "evals/pedidos";
const CHAT = "pedido-simulado";

const esquemaDeCaso = z.object({
  nombre: z.string(),
  turnos: z.array(z.union([z.string().transform((texto) => ({ texto, archivo: undefined })), z.object({ texto: z.string(), archivo: z.string().optional() })])),
  esperado: z.object({
    estado: z.enum(["pidiendo", "recibido", "calificado", "no_califica", "derivado"]),
    // Con qué causa se pasó el chat.
    causa: z.string().optional(),
    // null: ese dato no tiene que estar anotado.
    datos: z.record(z.string(), z.string().nullable()).default({}),
    // En alguna de las respuestas.
    respuestasContienen: z.array(z.string()).default([]),
    respuestasNoContienen: z.array(z.string()).default([]),
  }),
});

// Conversa desde que la persona escribe sin datos; si califica, sigue con el pedido del recibo.
function iniciar() {
  const entorno = leerEntorno();
  const conversaciones = new ConversacionesEnMemoria();
  const dependencias: Dependencias = {
    ...crearModelos(entorno),
    crm: new CrmSimulado(),
    conversaciones,
    configuracion: new ConfiguracionEnMemoria(configuracionInicial),
    reloj: new RelojDelSistema(),
  };
  // Como Nexo: a quien no tiene recibo lo rechaza él, no va a una persona.
  const precalificador = Object.assign(new PrecalificadorSimulado(), {
    pasarAPersona: async (_id: string, _datos: DatosDelPedido, causa: CausaDePase) => (causa === "sin_recibo" || causa === "solo_asignaciones" ? ("nexo" as const) : ("persona" as const)),
  });
  let pedido: PedidoDeDatos = nuevoPedido(CHAT, CHAT);

  return {
    pedido: () => pedido,
    async enviar(texto: string, ruta?: string): Promise<string> {
      const archivos = ruta ? [await cargarArchivo(ruta)] : [];
      if (await conversaciones.obtener(CHAT)) {
        const resultado = await atenderMensaje({ conversacionId: CHAT, texto, archivos }, dependencias);
        return resultado.tipo === "respondio" ? resultado.texto : `(silencio: ${resultado.motivo})`;
      }
      const resultado = await atenderPedido(pedido, { texto, archivos }, { ...dependencias, precalificador });
      pedido = resultado.pedido;
      if (resultado.conversacion) await conversaciones.guardar(resultado.conversacion);
      return resultado.respuesta ?? "(silencio: lo sigue una persona)";
    },
  };
}

async function conversar(): Promise<void> {
  const simulacion = iniciar();
  const consola = createInterface({ input: process.stdin, output: process.stdout });
  console.log("Nexo y Bitrix son simulados: las reglas de calificación no son las reales.\nEscribí como alguien que consulta por un crédito. `/archivo <ruta>` adjunta, `/datos` muestra lo anotado, `/salir` termina.\n");
  for (;;) {
    const linea = (await consola.question("Persona: ")).trim();
    if (linea === "/salir") break;
    if (linea === "/datos") console.log(simulacion.pedido().estado, simulacion.pedido().datos);
    else if (linea.startsWith("/archivo ")) console.log(`Agente: ${await simulacion.enviar("[Mandó una imagen]", linea.slice("/archivo ".length).trim())}\n`);
    else if (linea) console.log(`Agente: ${await simulacion.enviar(linea)}\n`);
  }
  consola.close();
}

async function evaluar(): Promise<void> {
  const archivos = (await readdir(CARPETA_DE_CASOS)).filter((a) => a.endsWith(".json")).sort();
  let fallas = 0;
  for (const archivo of archivos) {
    const caso = esquemaDeCaso.parse(JSON.parse(await readFile(join(CARPETA_DE_CASOS, archivo), "utf8")));
    const simulacion = iniciar();
    const charla: string[] = [];
    for (const turno of caso.turnos) charla.push(`  Persona: ${turno.texto}${turno.archivo ? ` (${turno.archivo})` : ""}`, `  Agente: ${await simulacion.enviar(turno.texto, turno.archivo)}`);
    const { estado, datos, auditoria } = simulacion.pedido();
    const causa = auditoria.filter((e) => e.tipo === "derivacion").at(-1)?.detalle.causa;
    const respuestas = charla.filter((l) => l.startsWith("  Agente")).join("\n");
    const problemas = [
      ...(estado === caso.esperado.estado ? [] : [`estado ${estado}, se esperaba ${caso.esperado.estado}`]),
      ...(!caso.esperado.causa || causa === caso.esperado.causa ? [] : [`causa ${String(causa)}, se esperaba ${caso.esperado.causa}`]),
      ...Object.entries(caso.esperado.datos).flatMap(([campo, valor]) => ((datos as Record<string, string | undefined>)[campo] ?? null) === valor ? [] : [`${campo}: distinto de lo esperado`]),
      ...caso.esperado.respuestasContienen.filter((patron) => !new RegExp(patron, "i").test(respuestas)).map((patron) => `no dijo "${patron}"`),
      ...caso.esperado.respuestasNoContienen.filter((patron) => new RegExp(patron, "i").test(respuestas)).map((patron) => `dijo "${patron}"`),
    ];
    if (problemas.length) fallas++;
    console.log(`${problemas.length ? "FALLA" : "PASA "}  ${caso.nombre}`);
    for (const problema of problemas) console.log(`       ✗ ${problema}`);
    if (problemas.length || process.argv.includes("--ver")) console.log(charla.join("\n"));
  }
  console.log(`\n${archivos.length - fallas}/${archivos.length} pasaron`);
  process.exitCode = fallas ? 1 : 0;
}

(process.argv.includes("--evals") ? evaluar() : conversar()).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
