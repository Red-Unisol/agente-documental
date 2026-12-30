import type { Archivo, Etapa } from "../../dominio/conversacion/conversacion.js";
import type { EstadoDeNegociacion, ReciboCargado } from "../../dominio/tipos.js";
import type { ClienteCrm, DatosDelRecibo, DestinoDeDerivacion, PedidoDelAgente } from "../../puertos/cliente-crm.js";

export type AccionSimulada =
  | { tipo: "recibo_cargado"; negociacionId: string; archivo: string }
  | { tipo: "etapa"; negociacionId: string; etapa: Etapa }
  | { tipo: "transferencia"; chatId: string; destino: DestinoDeDerivacion; motivo: string }
  | { tipo: "nota"; negociacionId: string; texto: string }
  | { tipo: "para_la_oferta"; chatId: string }
  | { tipo: "solicitud_creada"; negociacionId: string; recibo: string; cbu: boolean; email: boolean; constancia: boolean; domicilio: boolean };

export class CrmSimulado implements ClienteCrm {
  readonly acciones: AccionSimulada[] = [];

  // Lo que "tiene" la negociación en el CRM simulado; los evals lo cargan para probar las consultas del socio.
  constructor(private readonly estado: EstadoDeNegociacion = { hayQuePedirElRecibo: true, datos: [] }) {}

  async estadoDeNegociacion(): Promise<EstadoDeNegociacion> {
    return this.estado;
  }

  async bajarRecibo({ id }: ReciboCargado): Promise<Archivo> {
    return { id: `crm-${id}`, nombre: "recibo-del-formulario.pdf", tipoMime: "application/pdf", bytes: new Uint8Array() };
  }

  async cargarRecibo(negociacionId: string, archivo: Archivo, datos: DatosDelRecibo = {}): Promise<void> {
    this.acciones.push({ tipo: "recibo_cargado", negociacionId, archivo: archivo.nombre, ...datos });
  }

  async moverEtapa(negociacionId: string, etapa: Etapa): Promise<boolean> {
    this.acciones.push({ tipo: "etapa", negociacionId, etapa });
    return true;
  }

  async transferirConversacion(chatId: string, destino: DestinoDeDerivacion, motivo: string): Promise<void> {
    this.acciones.push({ tipo: "transferencia", chatId, destino, motivo });
  }

  async anotar(negociacionId: string, texto: string): Promise<void> {
    this.acciones.push({ tipo: "nota", negociacionId, texto });
  }

  async pasarParaLaOferta(chatId: string): Promise<void> {
    this.acciones.push({ tipo: "para_la_oferta", chatId });
  }

  async crearSolicitud(negociacionId: string, pedido: PedidoDelAgente): Promise<void> {
    this.acciones.push({ tipo: "solicitud_creada", negociacionId, recibo: pedido.recibo.nombre, cbu: Boolean(pedido.cbu), email: Boolean(pedido.email), constancia: Boolean(pedido.constancia), domicilio: Boolean(pedido.domicilio) });
  }
}
