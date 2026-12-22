// Servidor del pedido de datos: le contesta a Nexo qué decirle a quien escribió sin completar el formulario.
// Va en un contenedor aparte del bot de Bitrix (bitrix.ts): no comparten estado ni se afectan.
import { crearModelos } from "../adaptadores/modelos.js";
import { RelojDelSistema } from "../adaptadores/memoria/repositorios.js";
import { PrecalificadorNexo } from "../adaptadores/nexo/precalificador-nexo.js";
import { crearServidorDePedidos } from "../adaptadores/nexo/servidor-de-pedidos.js";
import { leerEntorno, leerEntornoDePedidos } from "../configuracion/entorno.js";

const entorno = leerEntornoDePedidos();
const { modelo, lectorDeDatos } = crearModelos(leerEntorno());

crearServidorDePedidos(
  {
    modelo,
    lectorDeDatos,
    precalificador: new PrecalificadorNexo(entorno.NEXO_URL_PEDIDOS, entorno.NEXO_AGENTE_TOKEN),
    // El pase lo hace Nexo. Si no lo recibió, el turno falla y Nexo se ocupa.
    crm: { transferirConversacion: async () => Promise.reject(new Error("Nexo no recibió el pase a una persona")) },
    reloj: new RelojDelSistema(),
  },
  { token: entorno.NEXO_AGENTE_TOKEN },
).listen(entorno.PEDIDOS_PUERTO, () => console.log(`Pedido de datos escuchando en :${entorno.PEDIDOS_PUERTO}`));
