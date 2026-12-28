import type { ClienteCrm } from "../puertos/cliente-crm.js";
import type { LectorDeRecibo } from "../puertos/lector-de-recibo.js";
import type { ModeloConversacional } from "../puertos/modelo-conversacional.js";
import type { GestionDeSolicitudes } from "../puertos/solicitudes.js";
import type { Reloj, RepositorioDeConfiguracion, RepositorioDeConversaciones } from "../puertos/repositorios.js";

export interface Dependencias {
  modelo: ModeloConversacional;
  lector: LectorDeRecibo;
  // Segunda lectura con un modelo más capaz, sólo para los archivos que la primera no dejó aceptar.
  lectorDeRespaldo?: LectorDeRecibo;
  crm: ClienteCrm;
  // La solicitud ya creada (devoluciones de Riesgo y desestimar). Sin configurar, esos casos pasan a un vendedor.
  solicitudes?: GestionDeSolicitudes;
  conversaciones: RepositorioDeConversaciones;
  configuracion: RepositorioDeConfiguracion;
  reloj: Reloj;
}
