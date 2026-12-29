import type { CampoDelPedido, DatosDelPedido } from "../dominio/pedido/pedido-de-datos.js";
import type { Ficha } from "../dominio/tipos.js";

// Nexo es el único que sabe qué datos hacen falta y quién califica: el agente no repite esa política.
export type Precalificacion =
  | { tipo: "faltan"; campos: [CampoDelPedido, ...CampoDelPedido[]] }
  // Nexo tiene todo y sigue solo: consulta, reparte o avisa el rechazo. El agente se despide sin decir si califica.
  | { tipo: "recibida" }
  // El chat ya lo sigue Nexo o una persona: el agente no escribe.
  | { tipo: "ajeno" }
  // Nexo ya creó la negociación: la ficha es la de esa negociación.
  | { tipo: "califica"; ficha: Ficha }
  // El mensaje es el texto oficial para la persona.
  | { tipo: "no_califica"; mensaje: string }
  // Lo tiene que ver una persona (por ejemplo, va a una mutual asociada).
  | { tipo: "derivar"; motivo: string };

export const CAUSAS_DE_PASE = ["pide_persona", "cobros", "beneficios", "otra_consulta", "no_puede_dar_un_dato", "sin_recibo", "solo_asignaciones", "no_responde", "error"] as const;
export type CausaDePase = (typeof CAUSAS_DE_PASE)[number];

export interface Precalificador {
  // `pedidoId` identifica el chat: repetir la llamada no puede crear dos negociaciones.
  precalificar(pedidoId: string, datos: DatosDelPedido): Promise<Precalificacion>;
  // Devuelve quién lo sigue: «nexo» si ya sabe que no califica y lo avisa él.
  // Si está, Nexo hace el pase y se queda con los datos que se hayan juntado. Si no, lo hace el CRM.
  pasarAPersona?(pedidoId: string, datos: DatosDelPedido, causa: CausaDePase): Promise<"persona" | "nexo">;
}
