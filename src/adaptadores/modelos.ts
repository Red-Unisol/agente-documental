import type { Entorno } from "../configuracion/entorno.js";
import { modelosElegidos } from "../configuracion/entorno.js";
import type { LectorDeDatos } from "../puertos/lector-de-datos.js";
import type { LectorDeRecibo } from "../puertos/lector-de-recibo.js";
import type { ModeloConversacional } from "../puertos/modelo-conversacional.js";
import { crearClienteAnthropic } from "./anthropic/cliente.js";
import { LectorDeDatosAnthropic } from "./anthropic/lector-de-datos.js";
import { LectorDeReciboAnthropic } from "./anthropic/lector-de-recibo.js";
import { ModeloConversacionalAnthropic } from "./anthropic/modelo-conversacional.js";

export interface Modelos {
  modelo: ModeloConversacional;
  lector: LectorDeRecibo;
  lectorDeRespaldo?: LectorDeRecibo;
  // El del pedido de datos: qué trabaja, quién le paga y el CUIL, no si el recibo sirve.
  lectorDeDatos: LectorDeDatos;
}

/** El único lugar que arma los adaptadores del modelo: el resto del agente sólo conoce los puertos. */
export function crearModelos(entorno: Entorno): Modelos {
  const elegidos = modelosElegidos(entorno);
  const cliente = crearClienteAnthropic(entorno.ANTHROPIC_API_KEY);
  const lector = (modelo: string) => new LectorDeReciboAnthropic(cliente, modelo, entorno.ANTHROPIC_ESFUERZO_LECTURA);
  return {
    modelo: new ModeloConversacionalAnthropic(cliente, elegidos.conversacion, entorno.ANTHROPIC_ESFUERZO_CONVERSACION),
    lector: lector(elegidos.lectura),
    lectorDeDatos: new LectorDeDatosAnthropic(cliente, elegidos.lectura, entorno.ANTHROPIC_ESFUERZO_LECTURA),
    ...(elegidos.lecturaDeRespaldo && { lectorDeRespaldo: lector(elegidos.lecturaDeRespaldo) }),
  };
}
