import type { CampoDelPedido, DatosDelPedido } from "../dominio/pedido/pedido-de-datos.js";
import type { Ficha } from "../dominio/tipos.js";

// Nexo es el único que sabe qué datos hacen falta y quién califica: el agente no repite esa política.
export type Precalificacion =
  | { tipo: "faltan"; campos: [CampoDelPedido, ...CampoDelPedido[]] }
  // Nexo ya creó la negociación: la ficha es la de esa negociación.
  | { tipo: "califica"; ficha: Ficha }
  // El mensaje es el texto oficial para la persona.
  | { tipo: "no_califica"; mensaje: string }
  // Lo tiene que ver una persona (por ejemplo, va a una mutual asociada).
  | { tipo: "derivar"; motivo: string };

export interface Precalificador {
  // `pedidoId` identifica el chat: repetir la llamada no puede crear dos negociaciones.
  precalificar(pedidoId: string, datos: DatosDelPedido): Promise<Precalificacion>;
}
