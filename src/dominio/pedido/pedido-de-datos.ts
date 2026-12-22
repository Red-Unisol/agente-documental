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
  const declarados = Object.fromEntries(Object.entries(nuevos).filter(([, valor]) => valor !== undefined));
  return { ...pedido, datos: provinciaDeLaCaja(segunQuienLePaga({ ...pedido.datos, ...declarados })) };
}

// Quien cobra por la Caja de Córdoba ya dijo la provincia: no se le vuelve a preguntar.
function provinciaDeLaCaja(datos: DatosDelPedido): DatosDelPedido {
  return datos.organismo === "caja_cordoba" && !datos.provincia ? { ...datos, provincia: "Cordoba" } : datos;
}

const JUBILADOS = new Set<DatosDelPedido["situacionLaboral"]>(["Jubilado", "Jubilado Nacional", "Jubilado Provincial"]);

function segunQuienLePaga(datos: DatosDelPedido): DatosDelPedido {
  if (!datos.organismo || !JUBILADOS.has(datos.situacionLaboral)) return datos;
  return { ...datos, situacionLaboral: datos.organismo === "anses" ? "Jubilado Nacional" : "Jubilado Provincial" };
}

export function faltaQuienLePaga({ situacionLaboral }: DatosDelPedido): boolean {
  return situacionLaboral === "Jubilado";
}

export function conEventoDelPedido(pedido: PedidoDeDatos, evento: EventoDeAuditoria): PedidoDeDatos {
  return { ...pedido, auditoria: [...pedido.auditoria, evento] };
}
