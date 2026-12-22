// Lo que el agente junta después de aceptar el recibo para que la solicitud salga completa, como la
// cargaría un vendedor: el CBU (de la constancia o escrito) y el domicilio. Se guarda en la conversación,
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
}

export interface DatosParaLaSolicitud {
  reciboArchivoId: string;
  recibo: DatosDelRecibo;
  cbu?: string;
  // Sólo si el CBU salió de una constancia: va adjunta a la solicitud.
  constanciaArchivoId?: string;
  domicilio?: Domicilio;
  // Desde cuándo se esperan los datos (ISO), para el tope de espera.
  desde: string;
}

export type DatoFaltante = "cbu" | "domicilio";

export function datosFaltantes(datos: DatosParaLaSolicitud): DatoFaltante[] {
  return [...(datos.cbu ? [] : ["cbu" as const]), ...(datos.domicilio ? [] : ["domicilio" as const])];
}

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

// El primer CBU válido que aparezca en un texto, aunque venga con espacios o guiones entre los números.
export function cbuEnTexto(texto: string): string | undefined {
  for (const candidato of texto.match(/\d[\d\s.-]{20,40}\d/g) ?? []) {
    const digitos = candidato.replace(/\D/g, "");
    if (digitos.length === 22 && cbuEsValido(digitos)) return digitos;
  }
  return undefined;
}

// Lo que se le muestra al modelo: qué falta pedir, sin repetir el CBU.
export function textoDeDatos(datos: DatosParaLaSolicitud): string {
  const faltan = datosFaltantes(datos);
  return [
    `CBU: ${datos.cbu ? (datos.constanciaArchivoId ? "ya está (de la constancia)" : "ya está (lo escribió)") : "FALTA"}`,
    `Domicilio: ${datos.domicilio ? "ya está" : "FALTA (calle, número y localidad)"}`,
    faltan.length ? `Pedí ahora: ${faltan[0] === "cbu" ? "la constancia de CBU (o, si no la tiene a mano, que escriba los 22 números del CBU)" : "el domicilio: calle, número y localidad"}. Una cosa por vez.` : "Ya están todos los datos.",
  ].join("\n");
}
