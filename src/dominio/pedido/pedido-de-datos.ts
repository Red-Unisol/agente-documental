import type { Archivo, EventoDeAuditoria, Mensaje } from "../conversacion/conversacion.js";
import type { BANCOS, ORGANISMOS, PROVINCIAS, SITUACIONES_DECLARABLES, SITUACIONES_LABORALES } from "./catalogos.js";
import type { LoLeido } from "./lo-leido.js";

// El chat de alguien que escribió sin completar el formulario: todavía no hay negociación.
export type CampoDelPedido = "situacionLaboral" | "organismo" | "provincia" | "banco" | "cuil";

export interface DatosDelPedido {
  situacionLaboral?: (typeof SITUACIONES_LABORALES)[number] | (typeof SITUACIONES_DECLARABLES)[number] | undefined;
  organismo?: (typeof ORGANISMOS)[number] | undefined;
  provincia?: (typeof PROVINCIAS)[number] | undefined;
  banco?: (typeof BANCOS)[number] | undefined;
  cuil?: string | undefined;
}

export type EstadoDelPedido = "pidiendo" | "recibido" | "ajeno" | "calificado" | "no_califica" | "derivado";

export interface PedidoDeDatos {
  id: string;
  chatId: string;
  nombre?: string;
  estado: EstadoDelPedido;
  datos: DatosDelPedido;
  // Leído de una foto o un PDF, o dictado en un audio, a la espera de que la persona lo confirme.
  leido?: LoLeido;
  // Lo leído que la persona no confirmó, en el turno en que se descartó: el modelo todavía lo tiene a la vista.
  descartado?: { datos: DatosDelPedido; en: number };
  mensajes: Mensaje[];
  // Lo que mande antes de calificar (por ejemplo el recibo) se guarda para el paso siguiente.
  archivos: Archivo[];
  auditoria: EventoDeAuditoria[];
}

export function nuevoPedido(id: string, chatId: string, nombre?: string): PedidoDeDatos {
  return { id, chatId, ...(nombre && { nombre }), estado: "pidiendo", datos: {}, mensajes: [], archivos: [], auditoria: [] };
}

export function conDatos(pedido: PedidoDeDatos, nuevos: DatosDelPedido): PedidoDeDatos {
  const declarados: DatosDelPedido = Object.fromEntries(Object.entries(nuevos).filter(([, valor]) => valor !== undefined));
  return { ...pedido, datos: provinciaDeLaCaja(segunQuienLePaga({ ...sinOrganismoViejo(pedido.datos, declarados), ...declarados })) };
}

// Al retirado de una fuerza no le paga una caja: si había una anotada, quedó de antes de que lo aclarara.
function sinOrganismoViejo(previos: DatosDelPedido, declarados: DatosDelPedido): DatosDelPedido {
  const { organismo, ...resto } = previos;
  const esRetirado = (declarados.situacionLaboral ?? previos.situacionLaboral) === RETIRADO;
  return esRetirado && organismo !== "fuerzas_federales" ? resto : previos;
}

// Quien cobra por la Caja de Córdoba ya dijo la provincia: no se le vuelve a preguntar.
function provinciaDeLaCaja(datos: DatosDelPedido): DatosDelPedido {
  return datos.organismo === "caja_cordoba" && !datos.provincia ? { ...datos, provincia: "Cordoba" } : datos;
}

const RETIRADO = "Retirado de fuerzas federales";
const SITUACION_SEGUN_ORGANISMO = {
  anses: "Jubilado Nacional",
  caja_cordoba: "Jubilado Provincial",
  caja_provincial: "Jubilado Provincial",
  caja_municipal: "Jubilado Municipal",
  fuerzas_federales: RETIRADO,
} as const satisfies Record<(typeof ORGANISMOS)[number], DatosDelPedido["situacionLaboral"]>;
const JUBILADOS = new Set<DatosDelPedido["situacionLaboral"]>(["Jubilado", ...Object.values(SITUACION_SEGUN_ORGANISMO)]);

function segunQuienLePaga(datos: DatosDelPedido): DatosDelPedido {
  if (!datos.organismo || !JUBILADOS.has(datos.situacionLaboral)) return datos;
  return { ...datos, situacionLaboral: SITUACION_SEGUN_ORGANISMO[datos.organismo] };
}

export function faltaQuienLePaga({ situacionLaboral }: DatosDelPedido): boolean {
  return situacionLaboral === "Jubilado";
}

/** Nexo no tiene regla para una pensión que no pagan ANSES ni una caja provincial. */
export function pensionSinRegla({ situacionLaboral, organismo }: DatosDelPedido): boolean {
  return situacionLaboral === "Pensionado" && (organismo === "caja_municipal" || organismo === "fuerzas_federales");
}

export function conEventoDelPedido(pedido: PedidoDeDatos, evento: EventoDeAuditoria): PedidoDeDatos {
  return { ...pedido, auditoria: [...pedido.auditoria, evento] };
}
