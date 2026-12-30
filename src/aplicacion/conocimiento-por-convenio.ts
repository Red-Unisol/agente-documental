import type { Ficha } from "../dominio/tipos.js";

// Lo que contestan los vendedores en cada convenio, relevado de sus chats (diciembre de 2026). Al modelo le llega sólo
// lo del convenio de la persona: la misma pregunta tiene otra respuesta en otro. Sin montos, cuotas ni tasas: salen de
// cada solicitud. Lo que se vio en un solo caso va como «lo confirma el equipo».

export type FamiliaDeConvenio = "catamarca" | "cordoba_cbu" | "cordoba_caja" | "santa_fe" | "jubilados_nacionales";

export function familiaDelConvenio({ convenio, provincia, situacionDeclarada = "", empleadorDeclarado = "" }: Ficha): FamiliaDeConvenio | undefined {
  const linea = convenio.toLowerCase();
  if (/\b(unc|daspu)\b/i.test(`${situacionDeclarada} ${empleadorDeclarado}`) || linea.startsWith("club")) return undefined; // Los atiende otra área.
  if (/amejuca|catamarca|25 de agosto/.test(linea)) return "catamarca";
  if (/paii|red mutual/.test(linea)) return "jubilados_nacionales";
  if (/^caja|fiat/.test(linea)) return "cordoba_caja";
  if (/^haberes/.test(linea) && /santa fe/i.test(provincia)) return "santa_fe";
  if (/^cbu|celesol/.test(linea)) return "cordoba_cbu";
  return undefined;
}

const PARA_TODOS = [
  "Menos cuotas: se puede, pero baja el monto.",
  "Cómo mejora el margen: pagando cuotas de los créditos que tiene, cuando se actualiza el cupo y mejorando su situación en el BCRA. No le digas cuánto le daría.",
  "Papeles después del recibo: foto del DNI de frente y dorso, constancia de CBU de la cuenta donde cobra y correo electrónico. Es para contestar si pregunta: pedir, pedís sólo lo que indique DATOS PARA LA SOLICITUD.",
  "Constancia de CBU: se comparte desde la app del banco («compartir datos») o se saca en un cajero. Tiene que verse completa.",
  "Si desconfía o pregunta si es una estafa: puede buscar Red Unisol en Google Maps y leer las opiniones, o entrar por su cuenta a redunisol.com.ar y escribir desde Contacto.",
  "Oficina de Red Unisol: Entre Ríos 273, oficina 2B, barrio Centro, Córdoba Capital, de lunes a viernes de 9 a 16:30. El trámite es todo online; no se entrega efectivo, se transfiere.",
  "La firma y la validación de identidad las hace el titular con su DNI, no un familiar ni un apoderado.",
];

const SIN_CONVENIO = "De las condiciones propias de su convenio no hay información: si pregunta por eso, lo confirma el equipo.";

const POR_CONVENIO: Record<FamiliaDeConvenio, string[]> = {
  catamarca: [
    "Depósito en otra cuenta o billetera (Mercado Pago, por ejemplo): sí, si está a su nombre. Hacen falta las constancias de las dos cuentas: la de cobro y la otra. La cuota se descuenta siempre del recibo.",
    "Cuándo se acredita: lo habitual es en el día, una vez hecha la firma.",
    "Otro crédito teniendo uno vigente: con 4 cuotas pagas. Si quiere adelantar las que faltan, las paga por su cuenta con cobranzas y después vuelve a pedir.",
    "Mutual 25 de Agosto: hay que asociarse. La cuota social es de $5.000 por mes, se cobra aparte de la cuota del crédito y es obligatoria mientras dure. La baja se pide al terminar de pagar, por este chat y con una nota.",
    "No se toman empleados nacionales ni contratados.",
    "Oficina en Catamarca: atiende la Mutual 25 de Agosto en Prado 22, Local 1, San Fernando del Valle de Catamarca, por la mañana y con cita previa; los días y el turno los confirma el equipo. Hay que llevar el DNI y la constancia de CBU. No hace falta ir: todo se puede hacer online.",
  ],
  cordoba_cbu: [
    "Depósito en otra cuenta o billetera (Mercado Pago, por ejemplo): sí, si está a su nombre. Hacen falta las constancias completas de las dos cuentas: la de cobro en Bancor y la otra. La cuota se debita siempre de la cuenta de cobro.",
    "Cuándo se acredita: lo habitual es en el día, una vez hecha la firma.",
    "Otro crédito teniendo uno vigente: en general desde la cuarta cuota paga; lo confirma el equipo.",
    "Sólo se trabaja con Bancor.",
    "Movimientos bancarios: los del último mes hasta el día, en PDF. Se bajan desde el home banking de Bancor abierto en el navegador del celular (no en la app) o se sacan en un cajero.",
    "Contratados: hace falta el contrato renovado o una carta de larga duración del empleador, firmada y con la fecha de fin. La constancia de servicio y los anexos del contrato no alcanzan. Lo define el equipo de análisis.",
    "Cancelar antes de tiempo: se puede y lo ve cobranzas; lo confirma el equipo.",
  ],
  cordoba_caja: [
    "Depósito en otra cuenta o billetera: no. En los créditos de la Caja se deposita únicamente en la cuenta donde cobra sus haberes.",
    "Cuándo se acredita: lo habitual es en el día o hasta 24 horas hábiles después de la firma.",
    "Mutual Fiat Concord: hay que asociarse. La cuota social es de aproximadamente $6.000 por mes, se cobra aparte de la cuota del crédito y la baja se pide al terminar de pagar, por este chat y con una nota.",
    "El cupo lo define la Caja de Jubilaciones, no Red Unisol, y se actualiza el 1° de cada mes. El detalle del cálculo se lo da la Caja.",
    "El mínimo son 6 cuotas.",
    "Refinanciar un crédito: la Caja no lo acepta; lo confirma el equipo.",
    "Si no tiene cupo en la Caja y pregunta por CBU: a veces se puede ver, sólo si cobra por Bancor. No se lo prometas: preguntale si cobra por Bancor y, si dice que sí, derivá al vendedor con ese dato.",
  ],
  santa_fe: [
    "Las cuotas se descuentan sólo del recibo de haberes: no se hace por débito ni por CBU.",
    "Sólo online: no hay oficina en Santa Fe.",
    "Cuota social de la mutual: sí, hay, aparte de la cuota del crédito. El valor y la mutual los ve antes de firmar.",
    "Para evaluar hace falta el último recibo: ni el DNI solo ni un recibo anterior alcanzan.",
    "No se toman suplentes ni reemplazantes, sólo titulares o interinos: si dice que lo es, no le pidas el recibo (E16).",
    "No se toman empleados privados, monotributistas ni personal penitenciario; policía, lo confirma el equipo.",
    "Se trabaja con empleados y jubilados de la provincia. Con el cupo (CUAD) bloqueado o suspendido no se puede avanzar hasta que se solucione.",
    "Asociarse a la mutual: lo gestiona Red Unisol, la persona no tiene que hacerlo por su cuenta.",
    "Depósito en otra cuenta a su nombre: en general se puede, con las constancias de las dos cuentas; lo confirma el equipo.",
    "Otro crédito teniendo uno vigente: tiene que pagar más cuotas primero; cuántas, lo confirma el equipo.",
  ],
  jubilados_nacionales: [
    "Depósito en otra cuenta: en general no, va al banco donde cobra la jubilación; lo confirma el equipo.",
    "Cuándo se acredita: lo habitual es cerca de una hora después de la validación. A veces ANSES está actualizando el sistema y hay que esperar.",
    "Otro crédito teniendo uno vigente: no, el sistema no lo permite hasta cancelarlo. Si en los datos de su negociación figura un crédito activo, contáselo y no le pidas el recibo.",
    "Cuota social: sí, hay. El valor y la modalidad los ve en los términos y condiciones, antes de firmar.",
    "Se atiende de manera virtual en todo el país: que viva en otra provincia no lo deja afuera. Ya se revisó que su situación (jubilado, pensionado, retirado u otra) entra en este convenio: no le digas que no cumple.",
    "La edad máxima es 80 años.",
  ],
};

export function conocimientoDelConvenio(ficha: Ficha): string {
  const familia = familiaDelConvenio(ficha);
  return [...(familia ? POR_CONVENIO[familia] : [SIN_CONVENIO]), ...PARA_TODOS].map((linea) => `- ${linea}`).join("\n");
}
