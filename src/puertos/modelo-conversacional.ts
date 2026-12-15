import type { NombreDeHerramienta, NombreDeHerramientaDelPedido } from "../dominio/agente/herramientas.js";
import type { UsoDelModelo } from "../dominio/costos/uso.js";

export interface LlamadaAHerramienta {
  id: string;
  nombre: string;
  argumentos: unknown;
}

export type MensajeParaElModelo =
  | { rol: "usuario"; texto: string }
  | { rol: "asistente"; texto: string }
  // original: la respuesta tal como la devolvió el proveedor; el adaptador que la necesita la reenvía sin tocar.
  | { rol: "asistente_llama"; llamadas: LlamadaAHerramienta[]; original?: unknown }
  | { rol: "resultado"; llamadaId: string; nombre: string; resultado: unknown };

export type EleccionDelModelo = { tipo: "texto"; texto: string } | { tipo: "llamadas"; llamadas: LlamadaAHerramienta[]; original?: unknown };

export type RespuestaDelModelo = EleccionDelModelo & { uso: UsoDelModelo };

export interface PeticionAlModelo {
  sistema: string;
  mensajes: MensajeParaElModelo[];
  herramientas: (NombreDeHerramienta | NombreDeHerramientaDelPedido)[];
  herramientaObligatoria?: NombreDeHerramienta | NombreDeHerramientaDelPedido;
}

export interface ModeloConversacional {
  completar(peticion: PeticionAlModelo): Promise<RespuestaDelModelo>;
}
