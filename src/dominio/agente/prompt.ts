import type { DatoDeNegociacion, EstadoDeNegociacion, Ficha } from "../tipos.js";
import { nombreDePeriodo, periodosAdmitidos } from "../verificacion/periodo.js";
import { type Escenario, indiceDeEscenarios } from "./escenarios.js";
import { HERRAMIENTA_CARGAR_ESCENARIO } from "./herramientas.js";

export interface BloquesDelPrompt {
  rol: string;
  objetivo: string;
  limites: string;
  respuesta: string;
}

interface Entrada {
  bloques: BloquesDelPrompt;
  escenarios: Escenario[];
  ficha: Ficha;
  // Cómo está la negociación en el CRM en este momento. Sin definir si no se pudo leer: el agente sigue sólo con la ficha.
  negociacion?: EstadoDeNegociacion | undefined;
  hoy: Date;
  diaDeGracia: number;
  // Qué falta para la solicitud, después de aceptar el recibo.
  datosDeLaSolicitud?: string | undefined;
  // Lo que se le puede contestar sobre su convenio. Sólo el suyo.
  conocimiento?: string | undefined;
  // Cómo salió la revisión del recibo que ya estaba cargado. Sólo en el turno en que se revisa.
  reciboYaCargado?: string | undefined;
  // Riesgo pidió algo más: lo que se pide, recibo incluido, sale sólo de esos datos.
  corrigiendo?: boolean;
}

export function armarPromptDelSistema(entrada: Entrada): string {
  return [
    seccion("ROL", entrada.bloques.rol),
    seccion("OBJETIVO", entrada.bloques.objetivo),
    seccion("QUÉ NO HACÉS", entrada.bloques.limites),
    seccion("FORMA DE RESPONDER", entrada.bloques.respuesta),
    seccion("FICHA DEL SOCIO", textoDeFicha(entrada)),
    ...(entrada.negociacion?.datos.length ? [seccion("DATOS DE SU NEGOCIACIÓN (lo que figura hoy en el sistema; es lo único que sabés de su solicitud)", textoDeDatos(entrada.negociacion.datos))] : []),
    ...(entrada.datosDeLaSolicitud ? [seccion("DATOS PARA LA SOLICITUD (después del recibo; lo único que se pide)", entrada.datosDeLaSolicitud)] : []),
    ...(entrada.conocimiento ? [seccion("LO QUE SABÉS DE SU CONVENIO (para contestar si pregunta; no lo cuentes todo junto ni lo mezcles con otros convenios)", entrada.conocimiento)] : []),
    ...(entrada.reciboYaCargado ? [seccion("EL RECIBO QUE YA HABÍA DEJADO CARGADO (vale más que lo que diga un escenario)", entrada.reciboYaCargado)] : []),
    seccion("ESCENARIOS", textoDeIndice(entrada.escenarios)),
  ].join("\n\n");
}

function seccion(titulo: string, cuerpo: string): string {
  return `${titulo}:\n${cuerpo}`;
}

function textoDeFicha({ ficha, hoy, diaDeGracia, negociacion, corrigiendo }: Entrada): string {
  const admitidos = periodosAdmitidos(hoy, diaDeGracia).map(nombreDePeriodo).join(" o ");
  return [
    `Nombre: ${ficha.nombre}`,
    `Provincia: ${ficha.provincia}`,
    `Convenio: ${ficha.convenio}`,
    `Situación declarada: ${ficha.situacionDeclarada ?? (ficha.sectorDeclarado === "publico" ? "empleo público" : "empleo privado")}${ficha.empleadorDeclarado ? `, en ${ficha.empleadorDeclarado}` : ""}`,
    esJubilado(ficha) ? "Es jubilado/a o pensionado/a: hablá de «recibo de haberes», no de «recibo de sueldo» ni de «empleador» ni de «trabajás en»." : "Es personal activo.",
    corrigiendo ? "Recibo: pedilo sólo si DATOS PARA LA SOLICITUD lo pide, y del mes que diga ahí." : negociacion?.hayQuePedirElRecibo === false
      ? `Recibo: si en este chat una persona del equipo le dijo que el que mandó no sirve o le pidió otro mes, y después no mandó ninguno, su solicitud está frenada por eso: decile qué recibo falta y pedíselo, sin decirle que no tiene que hacer nada. Si no pasó eso, hoy NO hay que pedírselo (ya está cargado o su solicitud está en una etapa posterior a la documentación; esto es para vos, no se lo expliques). No lo pidas ni en el saludo ni al cerrar un mensaje, aunque un escenario lo indique: saludá y respondé lo que pregunta. Sólo si pregunta qué sigue, o si no pregunta nada, decile que su solicitud sigue con el equipo de Red Unisol. Si manda un recibo por su cuenta, revisalo igual; el que sirve es el de ${admitidos}.`
      : `Recibo que necesitamos: el de ${admitidos}`,
    "El DNI y el CUIL los verifica el sistema, no vos: nunca los pidas ni los repitas. El CBU sólo se pide cuando DATOS PARA LA SOLICITUD lo marca como faltante, y nunca lo repetís.",
  ].join("\n");
}

function textoDeDatos(datos: DatoDeNegociacion[]): string {
  return datos.map((dato) => `${dato.etiqueta}: ${dato.valor}`).join("\n");
}

export function esJubilado(ficha: Ficha): boolean {
  return /jubilad|pensionad|haberes pasivos|caja de jubilaciones|anses/i.test(`${ficha.situacionDeclarada ?? ""} ${ficha.empleadorDeclarado ?? ""}`);
}

function textoDeIndice(escenarios: Escenario[]): string {
  return [
    "Es un índice: las instrucciones completas no están acá.",
    `En cada turno, primero elegí el escenario que mejor encaja y cargalo con ${HERRAMIENTA_CARGAR_ESCENARIO}; recién después respondé siguiendo sus instrucciones. Podés cargar más de uno si hace falta. Sólo si ninguno encaja respondé con las reglas generales.`,
    indiceDeEscenarios(escenarios),
  ].join("\n");
}
