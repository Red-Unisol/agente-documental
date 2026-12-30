import { z } from "zod";
import { MESES, PEDIDOS_DE_RIESGO } from "../solicitud/correccion.js";
import { BANCOS, ORGANISMOS, PROVINCIAS, SITUACIONES_DECLARABLES } from "../pedido/catalogos.js";

export const HERRAMIENTA_CARGAR_ESCENARIO = "cargar_escenario";

export const definicionesDeHerramientas = {
  [HERRAMIENTA_CARGAR_ESCENARIO]: {
    descripcion: "Trae las instrucciones completas de un escenario del índice. Usala antes de responder una consulta que encaje en uno.",
    argumentos: z.object({ clave: z.string().describe("Clave del escenario, por ejemplo E3") }),
  },
  revisar_recibo: {
    descripcion: "Lee y verifica lo que mandó el socio y todavía no se revisó (un archivo o varios; el recibo puede venir junto con el DNI u otros documentos) y aplica el resultado: si sirve, lo carga en el sistema; si hay una discrepancia, deriva a un analista; si falta algo, te dice qué. Vos sólo comunicás el resultado.",
    argumentos: z.object({}),
  },
  anotar_domicilio: {
    descripcion: "Guarda el domicilio que dio el socio para su solicitud, una vez que ya dijo la calle, el número y la localidad (si falta alguno, pedíselo antes). Sólo cuando DATOS PARA LA SOLICITUD lo pide. Si la localidad no figura en el sistema, te da las parecidas para que le preguntes. Te devuelve qué falta todavía.",
    argumentos: z.object({
      calle: z.string().min(1).describe("Calle o barrio, como lo escribió"),
      numero: z.string().nullable().describe("Número de la casa; null si dijo que no tiene (s/n)"),
      localidad: z.string().min(1).describe("Localidad o ciudad, como la escribió"),
    }),
  },
  anotar_email: {
    descripcion: "Guarda el email que escribió el socio para su solicitud. Sólo cuando DATOS PARA LA SOLICITUD lo pide. Si no tiene forma de email, te lo dice: pedíselo de nuevo. Te devuelve qué falta todavía.",
    argumentos: z.object({ email: z.string().min(1).describe("El email, como lo escribió") }),
  },
  anotar_celular: {
    descripcion: "Guarda el celular de contacto que escribió el socio. Sólo cuando DATOS PARA LA SOLICITUD lo pide. Si no tiene 10 números con el código de área, te lo dice: pedíselo de nuevo. Te devuelve qué falta todavía.",
    argumentos: z.object({ celular: z.string().min(1).describe("El número, como lo escribió") }),
  },
  desestimar_solicitud: {
    descripcion: "Cierra la solicitud porque el socio dijo con claridad que ya no quiere el crédito. Sólo si DATOS PARA LA SOLICITUD dice que ya está en análisis, preaprobada o que el equipo pidió algo más. Que lo quiera pensar, que lo posponga, que se queje o que pregunte NO alcanza. No le escribe al socio: después mandale el cierre de E18.",
    argumentos: z.object({ motivo: z.string().describe("Lo que dijo, en pocas palabras") }),
  },
  marcar_falta_documentacion: {
    descripcion: "Marca la negociación como FALTA DOCUMENTACION sólo cuando el socio dice con sus palabras que no puede mandar el recibo ahora (lo manda otro día, no lo tiene, lo tiene otra persona). Que pregunte qué es o de dónde se baja, o que avise que lo está mandando, NO es motivo para marcarla.",
    argumentos: z.object({ motivo: z.string() }),
  },
  derivar: {
    descripcion: "Pasa la conversación a una persona de Red Unisol con el motivo. Derivar no le escribe al socio: después de llamarla mandale vos el mensaje de cierre que indique el escenario, y desde ahí no volvés a escribir en esta conversación.",
    argumentos: z.object({
      motivo: z.string(),
      destino: z.enum(["vendedor", "analista", "cobranzas", "beneficios"]).describe("cobranzas: deuda, pagos, cuotas o estado de un crédito que ya tiene. beneficios: la billetera (Faum) o el programa de beneficios. En lo demás, el que diga el escenario."),
    }),
  },
} as const;

export type NombreDeHerramienta = keyof typeof definicionesDeHerramientas;

export type ArgumentosDe<N extends NombreDeHerramienta> = z.infer<(typeof definicionesDeHerramientas)[N]["argumentos"]>;

export const nombresDeHerramientas = Object.keys(definicionesDeHerramientas) as NombreDeHerramienta[];

export function esNombreDeHerramienta(nombre: string): nombre is NombreDeHerramienta {
  return nombre in definicionesDeHerramientas;
}

// Las del pedido de datos, antes de que exista la negociación. Van aparte: el agente del recibo no las ve.
export const herramientasDelPedido = {
  anotar_datos: {
    descripcion: "Anota los datos que la persona ya dijo y devuelve cuál pedir ahora o si califica. Llamala primero en cada mensaje, aunque no haya nada nuevo para anotar.",
    argumentos: z.object({
      consultaPorSuCredito: z.boolean().optional().describe("true si en su último mensaje pregunta o reclama por un crédito que YA tiene o tuvo con Red Unisol: saldo, cuánto debe, lo que le descuentan, cuotas, cómo o dónde pagar, resúmenes, mora, o si lo informaron al Veraz por ese crédito. También si antes viene el texto del anuncio («quiero info sobre préstamos») y aunque ya haya dado datos. No va si quiere otro crédito, renovar o ampliar, aunque además pregunte cuánto le falta pagar. Tampoco si pregunta si tiene uno disponible, si sólo cuenta que ya es cliente o que le descuentan, si la deuda es con otra entidad o si no se entiende de qué crédito habla"),
      situacionLaboral: z.enum(SITUACIONES_DECLARABLES).optional(),
      organismo: z.enum(ORGANISMOS).optional().describe("Quién le paga la jubilación o pensión. Sólo si lo dijo: no lo deduzcas de la provincia ni de dónde trabajó. fuerzas_federales: IAF (retiro militar), Gendarmería, Prefectura, Policía Federal o Servicio Penitenciario Federal. caja_municipal: sólo si dijo que le paga la municipalidad o su caja"),
      provincia: z.enum(PROVINCIAS).optional(),
      banco: z.enum(BANCOS).optional().describe("Dónde cobra. «Otros» sólo si nombró un banco que no está en la lista"),
      confirmaLoLeido: z.boolean().optional().describe("Sólo si en tu mensaje anterior le preguntaste si estaba bien lo leído de su archivo o el CUIL que dictó: true si dijo que sí, false si dijo que no o que es de otra persona. Si corrigió un dato, true y anotá el corregido"),
    }),
  },
  pasar_a_persona: {
    descripcion: "Pasa el chat a una persona de Red Unisol. No le escribe a quien consulta: después mandá un solo mensaje de cierre.",
    argumentos: z.object({
      motivo: z.string(),
      causa: z.enum(["pide_persona", "cobros", "beneficios", "otra_consulta", "no_puede_dar_un_dato", "sin_recibo", "solo_asignaciones"]).optional().describe("cobros: cuotas, pagos, deuda o estado de cuenta de un crédito que ya tiene con Red Unisol; no si quiere otro crédito. beneficios: billetera, descuentos u otros beneficios para socios. sin_recibo: dijo que no trabaja ni cobra nada a su nombre, o que cobra en negro; no si le falta el recibo a mano. solo_asignaciones: lo único que cobra a su nombre es la AUH u otra asignación familiar. no_puede_dar_un_dato: no quiere o no puede dar un dato. Equivocado, sin interés o cualquier otro tema: otra_consulta"),
    }),
  },
} as const;

export type NombreDeHerramientaDelPedido = keyof typeof herramientasDelPedido;

export const nombresDeHerramientasDelPedido = Object.keys(herramientasDelPedido) as NombreDeHerramientaDelPedido[];

// Para entender qué pide Riesgo en una devolución. Va aparte: no es parte de la charla.
export const herramientaDeClasificacion = {
  clasificar_devolucion: {
    descripcion: "Registra qué pide el comentario del analista.",
    argumentos: z.object({
      resoluble: z.boolean().describe("true sólo si todo lo que pide lo puede mandar la persona por chat"),
      pedidos: z.array(z.enum(PEDIDOS_DE_RIESGO)).describe("Vacío si no es resoluble"),
      mes: z.enum(MESES).nullable().describe("El mes del recibo, sólo si lo dice; si no, null"),
    }),
  },
} as const;

export const todasLasHerramientas = { ...definicionesDeHerramientas, ...herramientasDelPedido, ...herramientaDeClasificacion };
