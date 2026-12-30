import type { Archivo, Etapa } from "../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion, ReciboCargado } from "../dominio/tipos.js";

// cobranzas: deuda, pagos y estado de un crédito. beneficios: billetera y programa de beneficios. Nexo sabe quién atiende cada tema.
export type DestinoDeDerivacion = "vendedor" | "analista" | "cobranzas" | "beneficios";

// Lo leído del recibo aceptado que sirve para la solicitud.
import type { DatosDelRecibo, Domicilio } from "../dominio/solicitud/datos.js";
export type { DatosDelRecibo };

// Todo lo que juntó el agente para la solicitud: el recibo aceptado y lo que pidió después.
export interface PedidoDelAgente {
  recibo: Archivo;
  datos: DatosDelRecibo;
  cbu?: string;
  email?: string;
  constancia?: Archivo;
  domicilio?: Domicilio & { provincia?: string };
  // El chat del agente: si el alta falla, pasa a un vendedor para que alguien siga el caso. Sin él (una
  // persona ya tomó el chat) sólo queda anotado en la negociación.
  chatId?: string;
}

export interface ClienteCrm {
  cargarRecibo(negociacionId: string, archivo: Archivo, datos?: DatosDelRecibo): Promise<void>;
  // Baja el recibo que la negociación ya tiene cargado. Falla si no es una foto ni un PDF.
  bajarRecibo(recibo: ReciboCargado): Promise<Archivo>;
  // El motivo, si se pasa, queda registrado en la negociación para quien la mire después.
  // Devuelve false cuando la negociación está fuera de las etapas de documentación y por eso no se movió.
  moverEtapa(negociacionId: string, etapa: Etapa, motivo?: string): Promise<boolean>;
  transferirConversacion(chatId: string, destino: DestinoDeDerivacion, motivo: string): Promise<void>;
  // El recibo quedó cargado: donde reparte Nexo (VENTAS), la gestión vuelve a un vendedor para la oferta.
  // Donde no (embudo de prueba), no hace nada: el chat sigue con el agente.
  pasarParaLaOferta(chatId: string): Promise<void>;
  // Crea la solicitud con todo lo que juntó el agente, sin esperarla: nunca falla hacia afuera. Si no se puede
  // crear, queda anotado en la negociación y el chat pasa a un vendedor.
  crearSolicitud(negociacionId: string, pedido: PedidoDelAgente): Promise<void>;
  // Deja un comentario interno en la negociación. Nunca falla hacia afuera.
  anotar(negociacionId: string, texto: string): Promise<void>;
  // Lo que la negociación tiene cargado hoy y el socio puede saber (etapa, línea, créditos activos, oferta...)
  // y si corresponde pedirle el recibo. Se lee en cada mensaje: si alguien cambia la negociación en el CRM,
  // el agente lo ve en el siguiente.
  estadoDeNegociacion(negociacionId: string): Promise<EstadoDeNegociacion>;
}
