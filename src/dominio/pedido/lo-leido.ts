import { conDatos, type DatosDelPedido, type PedidoDeDatos } from "./pedido-de-datos.js";

// Lo que se leyó de una foto o un PDF, y el CUIL dictado en un audio, no se usa hasta que la persona lo confirme: puede ser de un familiar, y con
// esos datos Nexo consulta la situación crediticia.
export interface LoLeido {
  datos: DatosDelPedido;
  // Cuántos mensajes tenía la charla al preguntarle: la confirmación tiene que llegar en uno posterior.
  preguntadoEn?: number;
  veces?: number;
  // El último turno en que se le volvió a preguntar.
  repreguntadoEn?: number;
}

const NOMBRES: Record<keyof DatosDelPedido, string> = { situacionLaboral: "de qué trabaja o qué cobra", organismo: "quién le paga", provincia: "provincia", banco: "banco donde cobra", cuil: "CUIL" };

/** Lo que dijo la persona vale más: de lo leído sólo queda lo que todavía no se sabía. */
export function loQueAgrega(pedido: PedidoDeDatos): DatosDelPedido {
  return sinSaber(pedido, pedido.leido?.datos ?? {});
}

function sinSaber(pedido: PedidoDeDatos, datos: DatosDelPedido): DatosDelPedido {
  return Object.fromEntries(Object.entries(datos).filter(([campo]) => pedido.datos[campo as keyof DatosDelPedido] === undefined));
}

export function conLoLeido(pedido: PedidoDeDatos, lecturas: DatosDelPedido[]): PedidoDeDatos {
  // Si ya se le preguntó por un CUIL y manda otro, lo está corrigiendo.
  const { datos: previos = {}, preguntadoEn, veces } = pedido.leido ?? {};
  const nuevos = lecturas.map((l) => l.cuil).filter(Boolean);
  const cuiles = new Set(preguntadoEn !== undefined && nuevos.length ? nuevos : [previos.cuil, ...nuevos].filter(Boolean));
  const { cuil: _previo, ...datos } = Object.assign({}, previos, ...lecturas) as DatosDelPedido;
  // Dos CUIL distintos: no se sabe cuál es el de quien pide.
  const [unico] = cuiles;
  const juntos: DatosDelPedido = { ...datos, ...(cuiles.size === 1 && { cuil: unico }) };
  // El archivo no agregó nada: sigue en pie lo que se le preguntó, que puede estar contestando ahora mismo.
  if (preguntadoEn !== undefined && iguales(sinSaber(pedido, juntos), sinSaber(pedido, previos))) return pedido;
  const leido = { ...pedido, leido: { datos: juntos, ...(veces && { veces: 1 }) } };
  return Object.keys(loQueAgrega(leido)).length ? leido : sinLoLeido(pedido);
}

function iguales(unos: DatosDelPedido, otros: DatosDelPedido): boolean {
  const campos = Object.keys({ ...unos, ...otros }) as (keyof DatosDelPedido)[];
  return campos.every((campo) => unos[campo] === otros[campo]);
}

/** El modelo ya conoce lo leído porque se lo contó a la persona: que lo anote él no vale como confirmación. */
export function sinLoNoConfirmado(pedido: PedidoDeDatos, anotados: DatosDelPedido, confirma: boolean | undefined): DatosDelPedido {
  const { leido, descartado, mensajes } = pedido;
  if (descartado?.en === mensajes.length) return Object.fromEntries(Object.entries(anotados).filter(([campo, valor]) => descartado.datos[campo as keyof DatosDelPedido] !== valor));
  if (!leido?.veces) return anotados;
  const enEsteTurno = leido.preguntadoEn === mensajes.length;
  // Si contestó que no, lo que se anota en esa misma llamada es lo que dijo ella: «es de mi marido, pero yo también soy docente».
  if (confirma !== undefined && leido.preguntadoEn !== undefined && !enEsteTurno) return anotados;
  return Object.fromEntries(Object.entries(anotados).filter(([campo, valor]) => {
    const visto = leido.datos[campo as keyof DatosDelPedido];
    return visto === undefined || (!enEsteTurno && visto !== valor);
  }));
}

export function confirmado(pedido: PedidoDeDatos): PedidoDeDatos {
  return sinLoLeido(conDatos(pedido, loQueAgrega(pedido)));
}

export function sinLoLeido({ leido: _leido, ...pedido }: PedidoDeDatos): PedidoDeDatos {
  return pedido;
}

/** No lo confirmó: no se usa, y en lo que queda del turno tampoco vale que el modelo lo anote. */
export function descartarLoLeido(pedido: PedidoDeDatos): PedidoDeDatos {
  const { cuil: _cuil, ...datos } = loQueAgrega(pedido);
  return { ...sinLoLeido(pedido), descartado: { datos, en: pedido.mensajes.length } };
}

/** Para que el agente se lo cuente a la persona. Del CUIL va sólo el final: alcanza para que lo reconozca. */
export function describir(datos: DatosDelPedido): Record<string, string> {
  return Object.fromEntries(Object.entries(datos).map(([campo, valor]) => [NOMBRES[campo as keyof DatosDelPedido], campo === "cuil" ? `termina en ${String(valor).slice(-3)}` : String(valor)]));
}
