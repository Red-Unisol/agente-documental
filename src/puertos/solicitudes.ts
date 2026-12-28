import type { Archivo } from "../dominio/conversacion/conversacion.js";
import type { TipoDeDocumento } from "../dominio/solicitud/correccion.js";
import type { Domicilio } from "../dominio/solicitud/datos.js";

// Una solicitud devuelta por quien la analiza. El comentario es interno: no se le muestra a la persona.
export interface Revision {
  id: string;
  comentario: string;
  desde: string | null;
  vez: number;
}

export interface EstadoDeSolicitud {
  estado: string;
  revision?: Revision;
}

export interface CorreccionDeSolicitud {
  revisionId: string;
  documentos: { tipo: TipoDeDocumento; archivo: Archivo }[];
  montoRecibo?: number;
  cbu?: string;
  celular?: string;
  email?: string;
  domicilio?: Domicilio & { provincia?: string };
}

// en_proceso: hay que volver a intentar. no_corresponde: ya la siguió otra persona o está en otro estado.
export type ResultadoDeCorreccion = { resultado: "reenviada" | "en_proceso" | "no_corresponde" | "localidad_no_encontrada" } | { resultado: "no_se_pudo"; motivo: string };
export type ResultadoDeDesestimar = { resultado: "desestimada" } | { resultado: "no_se_pudo"; motivo: string };

// La localidad que escribió la persona, buscada entre las de Vimarx. `opciones`: nombres parecidos para preguntarle.
export type BusquedaDeLocalidad = { resultado: "encontrada"; localidad: { id: string; nombre: string } } | { resultado: "parecidas"; opciones: string[] } | { resultado: "ninguna" };

// La solicitud ya creada en Solicitudes Web. Una falla técnica sale como excepción y se puede repetir.
export interface GestionDeSolicitudes {
  // undefined: no hay una solicitud creada por el agente para esa negociación.
  estado(negociacionId: string): Promise<EstadoDeSolicitud | undefined>;
  corregir(negociacionId: string, correccion: CorreccionDeSolicitud): Promise<ResultadoDeCorreccion>;
  desestimar(negociacionId: string): Promise<ResultadoDeDesestimar>;
  buscarLocalidad(texto: string, provincia: string): Promise<BusquedaDeLocalidad>;
}
