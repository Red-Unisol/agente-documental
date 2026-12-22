// El CUIL lo lee el código, no el modelo: se guarda aparte y el texto que sigue (historial y modelo) va sin números.
// Mismo criterio que Nexo (gestiones/cuil_en_texto.py): vale si hay un solo CUIL válido en el mensaje.
const PREFIJOS = new Set(["20", "23", "24", "25", "26", "27", "30", "33", "34"]);
const PESOS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
const TRAMO_DE_NUMEROS = /\d[\d\s.\-/]*\d/g;
const TRAMO_CON_COMAS = /\d[\d\s.,\-/]*\d/g;
// «30,123,456» o «30, 123456», si no es el final de otro número.
const DNI_CON_COMAS = /(?<!\d[\s.\-/]*)\d{1,2},\s*\d{3},?\s*\d{3}(?!\d)/g;
const DIGITOS_DE_UN_IDENTIFICADOR = 7;

export interface TextoSinIdentificadores {
  texto: string;
  cuil?: string;
}

export function esCuilValido(digitos: string): boolean {
  if (!/^\d{11}$/.test(digitos) || !PREFIJOS.has(digitos.slice(0, 2))) return false;
  const suma = PESOS.reduce((total, peso, i) => total + peso * Number(digitos[i]), 0);
  return (11 - (suma % 11)) % 11 === Number(digitos[10]);
}

export function separarIdentificadores(crudo: string): TextoSinIdentificadores {
  const original = crudo.replace(TRAMO_CON_COMAS, (tramo) => (separadoConComas(tramo) ? sinComas(tramo) : tramo)).replace(DNI_CON_COMAS, sinComas);
  const encontrados = new Set([...original.matchAll(TRAMO_DE_NUMEROS)].flatMap(([tramo]) => cuilesDe(tramo)));
  const unico = encontrados.size === 1 ? [...encontrados][0] : undefined;
  const texto = original.replace(TRAMO_DE_NUMEROS, (tramo) => {
    const digitos = soloDigitos(tramo);
    if (cuilesDe(tramo).length > 0) return unico ? "[CUIL recibido]" : "[más de un CUIL: no se sabe cuál es]";
    if (digitos.length === 11) return "[CUIL inválido]";
    return digitos.length >= DIGITOS_DE_UN_IDENTIFICADOR ? "[número omitido]" : tramo;
  });
  return { texto, ...(unico && { cuil: unico }) };
}

// Un número escrito con comas en el medio, como «27, 12345678, 0» o dictado cifra por cifra. Si la coma separa dos cosas
// («20-12345678-6, 54 años») o es un decimal, se deja.
function separadoConComas(tramo: string): boolean {
  const partes = tramo.split(",");
  if (partes.length < 2 || partes.some((parte) => cuilesDe(parte).length)) return false;
  const digitos = soloDigitos(tramo);
  return esCuilValido(digitos) || (partes.length === 3 && digitos.length === 11 && partes[0]?.length === 2) || (partes.length > 3 && digitos.length >= DIGITOS_DE_UN_IDENTIFICADOR);
}

function sinComas(texto: string): string {
  return texto.replaceAll(",", " ");
}

// Todo el tramo, o cada palabra si eran dos números seguidos.
function cuilesDe(tramo: string): string[] {
  return [...new Set([tramo, ...tramo.split(/\s+/)].map(soloDigitos).filter(esCuilValido))];
}

function soloDigitos(texto: string): string {
  return texto.replace(/\D/g, "");
}
