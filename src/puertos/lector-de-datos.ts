import type { Archivo } from "../dominio/conversacion/conversacion.js";
import type { UsoDelModelo } from "../dominio/costos/uso.js";
import type { DatosDelPedido } from "../dominio/pedido/pedido-de-datos.js";

/** Saca de una foto o un PDF los datos que pide Nexo. Sin ninguno, el archivo no sirvió o no se pudo leer. */
export interface LectorDeDatos {
  leer(archivo: Archivo): Promise<{ datos: DatosDelPedido; uso: UsoDelModelo }>;
}
