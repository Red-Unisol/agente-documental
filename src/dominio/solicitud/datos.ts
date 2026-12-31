// Lo que el agente junta después de aceptar el recibo para que la solicitud salga completa, como la
// cargaría un vendedor: el CBU (de la constancia o escrito), el domicilio y el email (Confirmar lo exige). Se guarda en la conversación,
// así sobrevive a un reinicio mientras la persona tarda en mandarlo.

export interface DatosDelRecibo {
  bruto?: number;
  // El titular según el recibo: la solicitud se hace con estos datos antes que con los de la ficha.
  cuil?: string;
  apellido?: string;
  nombres?: string;
}

export interface Domicilio {
  calle: string;
  numero?: string;
  localidad: string;
  // El ID en Vimarx, si se encontró: el préstamo se guarda con el ID, no con el nombre.
  localidadId?: string;
}

export interface DatosParaLaSolicitud {
  reciboArchivoId: string;
  recibo: DatosDelRecibo;
  cbu?: string;
  // Sólo si el CBU salió de una constancia: va adjunta a la solicitud.
  constanciaArchivoId?: string;
  domicilio?: Domicilio;
  // El que dio con una localidad que no figura: se le preguntó por las parecidas, una sola vez. Si no contesta, va así.
  domicilioAConfirmar?: Domicilio;
  email?: string;
  // Desde cuándo se esperan los datos (ISO), para el recordatorio y el tope de espera.
  desde: string;
  // Cuándo se le recordó lo que faltaba (ISO); se recuerda una sola vez.
  recordatorio?: string;
}

export type DatoFaltante = "cbu" | "domicilio" | "email";

export function datosFaltantes(datos: DatosParaLaSolicitud): DatoFaltante[] {
  return [...(datos.cbu ? [] : ["cbu" as const]), ...(datos.domicilio ? [] : ["domicilio" as const]), ...(datos.email ? [] : ["email" as const])];
}

// Un email con forma de email (algo@dominio.algo), en minúsculas y sin espacios; si no, undefined.
export function emailValido(texto: string): string | undefined {
  const email = texto.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) ? email : undefined;
}

// También lo usa la corrección de Riesgo.
export const A_CONFIRMAR = "ya lo dio; falta que confirme la localidad entre las parecidas que le preguntaste. Con lo que conteste, llamá a anotar_domicilio";

const PEDIDO: Record<DatoFaltante, string> = {
  cbu: "la constancia de CBU (o, si no la tiene a mano, que escriba los 22 números del CBU)",
  domicilio: "el domicilio: calle, número y localidad",
  email: "su email",
};

const EN_EL_RECORDATORIO: Record<DatoFaltante, string> = {
  cbu: "la constancia de tu CBU (o los 22 números del CBU)",
  domicilio: "tu domicilio: calle, número y localidad",
  email: "tu email",
};

const PESOS_BLOQUE_1 = [7, 1, 3, 9, 7, 1, 3];
const PESOS_BLOQUE_2 = [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3];

function verificador(digitos: string, pesos: number[]): number {
  const suma = pesos.reduce((total, peso, i) => total + peso * Number(digitos[i]), 0);
  return (10 - (suma % 10)) % 10;
}

// CBU o CVU de 22 dígitos con los dos dígitos verificadores correctos (el del banco y sucursal, y el de la cuenta).
export function cbuEsValido(cbu: string): boolean {
  if (!/^\d{22}$/.test(cbu)) return false;
  return verificador(cbu.slice(0, 7), PESOS_BLOQUE_1) === Number(cbu[7]) && verificador(cbu.slice(8, 21), PESOS_BLOQUE_2) === Number(cbu[21]);
}

export interface CbuEnTexto {
  texto: string;
  cbu: string;
  valido: boolean;
}

// 22 dígitos seguidos, con espacios, puntos o guiones entre ellos; no puede seguir otro dígito pegado.
const CANDIDATO_CBU = /\d(?:[\s.-]?\d){21}(?!\d)/y;

// Los números de 22 dígitos que aparecen en un texto (posibles CBU), válidos o no. Arranca en cada número,
// así un CBU seguido de otro número ("… 12345678") se encuentra igual.
export function cbusEnTexto(texto: string): CbuEnTexto[] {
  const encontrados: CbuEnTexto[] = [];
  for (let i = 0; i < texto.length; i++) {
    if (!/\d/.test(texto[i]!) || (i > 0 && /\d/.test(texto[i - 1]!))) continue;
    CANDIDATO_CBU.lastIndex = i;
    const coincidencia = CANDIDATO_CBU.exec(texto);
    if (!coincidencia) continue;
    const cbu = coincidencia[0].replace(/\D/g, "");
    encontrados.push({ texto: coincidencia[0], cbu, valido: cbuEsValido(cbu) });
    i = CANDIDATO_CBU.lastIndex - 1;
  }
  return encontrados;
}

// El CBU que hay que tomar de un texto: el único válido distinto del que ya estaba («el … está mal, es …»).
// Con dos distintos no se adivina: undefined.
export function cbuNuevoEnTexto(texto: string, guardado?: string): string | undefined {
  const nuevos = new Set(cbusEnTexto(texto).filter((c) => c.valido && c.cbu !== guardado).map((c) => c.cbu));
  return nuevos.size === 1 ? [...nuevos][0] : undefined;
}

const MARCA = / \[CBU [^\]]*\]/g;

// El texto como lo escribió, con una marca al lado de cada CBU que le dice al modelo qué pasó con ese número:
// `guardado` es el que quedó en la solicitud. Las marcas anteriores se reemplazan.
export function marcarCbus(texto: string, guardado?: string): string {
  const limpio = texto.replace(MARCA, "");
  let salida = "";
  let desde = 0;
  for (const c of cbusEnTexto(limpio)) {
    const hasta = limpio.indexOf(c.texto, desde) + c.texto.length;
    const marca = !c.valido ? "[CBU con algún número mal]" : c.cbu === guardado ? "[CBU guardado]" : "[CBU sin guardar]";
    salida += `${limpio.slice(desde, hasta)} ${marca}`;
    desde = hasta;
  }
  return salida + limpio.slice(desde);
}

// Lo que se le muestra al modelo: qué falta pedir, sin repetir el CBU.
export function textoDeDatos(datos: DatosParaLaSolicitud): string {
  const faltan = datosFaltantes(datos);
  return [
    `CBU: ${datos.cbu ? (datos.constanciaArchivoId ? "ya está (de la constancia)" : "ya está (lo escribió)") : "FALTA"}`,
    `Domicilio: ${datos.domicilio ? "ya está" : datos.domicilioAConfirmar ? A_CONFIRMAR : "FALTA (calle, número y localidad)"}`,
    `Email: ${datos.email ? "ya está" : "FALTA"}`,
    faltan[0] ? `Pedí ahora: ${PEDIDO[faltan[0]]}. Una cosa por vez.` : "Ya están todos los datos.",
  ].join("\n");
}

// El mensaje que se le manda a las 4 horas si todavía falta algo.
export function textoDeRecordatorio(nombre: string, datos: DatosParaLaSolicitud): string {
  const faltan = datosFaltantes(datos).map((dato) => (dato === "domicilio" && datos.domicilioAConfirmar ? "que nos confirmes la localidad de tu domicilio" : EN_EL_RECORDATORIO[dato]));
  const lista = faltan.length > 1 ? `${faltan.slice(0, -1).join(", ")} y ${faltan.at(-1)}` : (faltan[0] ?? "");
  return `Hola ${nombre.split(" ")[0] || ""}, tenés una solicitud en curso con Red Unisol. Para poder avanzar necesitamos ${lista}. Podés mandarlo por este chat.`.replace("Hola ,", "Hola,");
}
