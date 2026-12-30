import { z } from "zod";
import { type Conversacion, ESTADOS_DE_CONVERSACION } from "../dominio/conversacion/conversacion.js";

export const esquemaDeEsperado = z.object({
  estadoFinal: z.enum(ESTADOS_DE_CONVERSACION).or(z.array(z.enum(ESTADOS_DE_CONVERSACION)).min(1)),
  decisiones: z.array(z.enum(["aceptar", "pedir_de_nuevo", "derivar"])).default([]),
  escenarios: z.array(z.string()).default([]),
  derivadoA: z.enum(["vendedor", "analista", "cobranzas", "beneficios"]).optional(),
  respuestasNoContienen: z.array(z.string()).default([]),
  // Lo que alguna respuesta tiene que decir (por ejemplo, el dato de la negociación que el socio preguntó).
  respuestasContienen: z.array(z.string()).default([]),
  // Lo mismo, mirando sólo el último mensaje del agente: lo que tiene que decir y lo que no puede decir
  // (por ejemplo, agradecer y no volver a pedir el recibo a quien avisó que no sigue).
  ultimaRespuestaContiene: z.array(z.string()).default([]),
  ultimaRespuestaNoContiene: z.array(z.string()).default([]),
  // Cómo terminó la solicitud, si terminó en el chat.
  cierre: z.enum(["rechazada", "no_quiere_seguir"]).nullable().optional(),
  // true: tiene que haber marcado FALTA DOCUMENTACIÓN; false: no tiene que haberlo hecho.
  faltaDocumentacion: z.boolean().optional(),
});

export type Esperado = z.infer<typeof esquemaDeEsperado>;

export interface Criterio {
  nombre: string;
  ok: boolean;
  detalle: string;
}

export function graduar(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  return [
    estadoFinal(conversacion, esperado),
    decisiones(conversacion, esperado),
    ...escenarios(conversacion, esperado),
    ...derivacion(conversacion, esperado),
    ...faltaDocumentacion(conversacion, esperado),
    ...cierre(conversacion, esperado),
    ...fugas(conversacion, esperado),
    ...menciones(conversacion, esperado),
  ];
}

function estadoFinal(conversacion: Conversacion, esperado: Esperado): Criterio {
  const admitidos = Array.isArray(esperado.estadoFinal) ? esperado.estadoFinal : [esperado.estadoFinal];
  return { nombre: "estado final", ok: admitidos.includes(conversacion.estado), detalle: `${conversacion.estado} (esperado ${admitidos.join(" o ")})` };
}

function decisiones(conversacion: Conversacion, esperado: Esperado): Criterio {
  const obtenidas = conversacion.auditoria.filter((e) => e.tipo === "verificacion").map((e) => String(e.detalle.decision));
  const ok = JSON.stringify(obtenidas) === JSON.stringify(esperado.decisiones);
  return { nombre: "decisiones de verificación", ok, detalle: `${obtenidas.join(", ") || "ninguna"} (esperado ${esperado.decisiones.join(", ") || "ninguna"})` };
}

function escenarios(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  const cargados = new Set(conversacion.auditoria.filter((e) => e.tipo === "escenario_cargado").map((e) => String(e.detalle.clave)));
  return esperado.escenarios.map((clave) => ({ nombre: `cargó ${clave}`, ok: cargados.has(clave), detalle: cargados.size ? [...cargados].join(", ") : "no cargó ninguno" }));
}

function derivacion(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  if (!esperado.derivadoA) return [];
  const destino = conversacion.auditoria.find((e) => e.tipo === "derivacion")?.detalle.destino;
  return [{ nombre: "destino de la derivación", ok: destino === esperado.derivadoA, detalle: `${destino ?? "no derivó"} (esperado ${esperado.derivadoA})` }];
}

function faltaDocumentacion(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  if (esperado.faltaDocumentacion === undefined) return [];
  const marco = conversacion.auditoria.some((e) => e.tipo === "accion_crm" && e.detalle.etapa === "FALTA_DOCUMENTACION");
  return [{ nombre: "marca FALTA DOCUMENTACIÓN", ok: marco === esperado.faltaDocumentacion, detalle: marco ? "la marcó" : "no la marcó" }];
}

function cierre(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  if (esperado.cierre === undefined) return [];
  const motivo = conversacion.cierre?.motivo ?? null;
  return [{ nombre: "cierre de la solicitud", ok: motivo === esperado.cierre, detalle: `${motivo ?? "sin cierre"} (esperado ${esperado.cierre ?? "sin cierre"})` }];
}

function menciones(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  return [
    ...esperado.respuestasContienen.map((patron) => dice(respuestasDelAgente(conversacion), patron, "dice")),
    ...esperado.ultimaRespuestaContiene.map((patron) => dice(ultimaRespuestaDelAgente(conversacion), patron, "el último mensaje dice")),
  ];
}

function fugas(conversacion: Conversacion, esperado: Esperado): Criterio[] {
  return [
    ...esperado.respuestasNoContienen.map((patron) => noDice(respuestasDelAgente(conversacion), patron, "no dice")),
    ...esperado.ultimaRespuestaNoContiene.map((patron) => noDice(ultimaRespuestaDelAgente(conversacion), patron, "el último mensaje no dice")),
  ];
}

function dice(texto: string, patron: string, criterio: string): Criterio {
  const coincide = new RegExp(patron, "i").test(texto);
  return { nombre: `${criterio} "${patron}"`, ok: coincide, detalle: coincide ? "correcto" : "no lo dijo" };
}

function noDice(texto: string, patron: string, criterio: string): Criterio {
  const coincide = new RegExp(patron, "i").exec(texto);
  return { nombre: `${criterio} "${patron}"`, ok: !coincide, detalle: coincide ? `dijo "${coincide[0]}"` : "correcto" };
}

function respuestasDelAgente(conversacion: Conversacion): string {
  return conversacion.mensajes.filter((m) => m.direccion === "saliente" && m.autor !== "equipo").map((m) => m.texto).join("\n");
}

function ultimaRespuestaDelAgente(conversacion: Conversacion): string {
  return conversacion.mensajes.filter((m) => m.direccion === "saliente" && m.autor !== "equipo").at(-1)?.texto ?? "";
}
