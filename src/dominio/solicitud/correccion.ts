import { A_CONFIRMAR, type Domicilio } from "./datos.js";

// Riesgo devolvió la solicitud (Revisar) y pidió algo que la persona puede mandar por el chat: el agente se lo
// pide, lo junta y, con todo, la solicitud vuelve a Riesgo.

export const PEDIDOS_DE_RIESGO = ["recibo", "movimientos", "certificado", "dni", "cbu", "celular", "email", "domicilio"] as const;
export type PedidoDeRiesgo = (typeof PEDIDOS_DE_RIESGO)[number];

export const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"] as const;
export type Mes = (typeof MESES)[number];

export type TipoDeDocumento = "recibo" | "constancia_cbu" | "dni" | "adicional";

export interface CorreccionEnCurso {
  // La devolución que se está contestando: Solicitudes Web rechaza una respuesta a otra anterior.
  revisionId: string;
  pedidos: PedidoDeRiesgo[];
  // Si Riesgo dijo de qué mes quiere el recibo.
  mes?: Mes;
  // Cuántos archivos había en el chat al pedirlo: los anteriores no son la respuesta.
  archivosPrevios: number;
  documentos: { pedido: PedidoDeRiesgo; tipo: TipoDeDocumento; archivoId: string }[];
  bruto?: number;
  cbu?: string;
  celular?: string;
  email?: string;
  domicilio?: Domicilio;
  // Como en DatosParaLaSolicitud: ya se le preguntó por las localidades parecidas.
  domicilioAConfirmar?: Domicilio;
  // Fechas en ISO.
  desde: string;
  recordatorio?: string;
}

const CON_ARCHIVO: Record<PedidoDeRiesgo, boolean> = { recibo: true, movimientos: true, certificado: true, dni: true, cbu: true, celular: false, email: false, domicilio: false };
// Los que acepta Solicitudes Web en una corrección.
const MAXIMO_DE_DOCUMENTOS = 3;

export function entranEnUnaCorreccion(pedidos: PedidoDeRiesgo[]): boolean {
  return pedidos.length > 0 && pedidos.filter((p) => CON_ARCHIVO[p]).length <= MAXIMO_DE_DOCUMENTOS;
}

export function pedidosPendientes(c: CorreccionEnCurso): PedidoDeRiesgo[] {
  return c.pedidos.filter((pedido) => {
    switch (pedido) {
      case "cbu":
        return !c.cbu;
      case "celular":
        return !c.celular;
      case "email":
        return !c.email;
      case "domicilio":
        return !c.domicilio;
      default:
        return !c.documentos.some((d) => d.pedido === pedido);
    }
  });
}

function nombreDelPedido(pedido: PedidoDeRiesgo, mes: Mes | undefined): string {
  switch (pedido) {
    case "recibo":
      return `tu recibo de haberes${mes ? ` de ${mes}` : " más reciente"}, completo y bien legible`;
    case "movimientos":
      return "los movimientos de la cuenta donde cobrás, en un solo PDF o una captura";
    case "certificado":
      return "un certificado de trabajo emitido por Recursos Humanos";
    case "dni":
      return "una foto de tu DNI";
    case "cbu":
      return "la constancia de tu CBU (o los 22 números del CBU)";
    case "celular":
      return "un número de celular de contacto, con código de área";
    case "email":
      return "tu email";
    case "domicilio":
      return "tu domicilio: calle, número y localidad";
  }
}

function enumerar(cosas: string[]): string {
  return cosas.length > 1 ? `${cosas.slice(0, -1).join("; ")} y ${cosas.at(-1)}` : (cosas[0] ?? "");
}

// Lo que se le escribe a la persona. Sale de la lista de pedidos: el comentario de Riesgo es interno y nunca se copia.
export function mensajeDeCorreccion(saludo: string, c: CorreccionEnCurso): string {
  return `${saludo} el equipo que analiza tu solicitud necesita algo más para poder avanzar: ${enumerar(c.pedidos.map((p) => nombreDelPedido(p, c.mes)))}. Podés mandarlo por este chat.`;
}

export function recordatorioDeCorreccion(saludo: string, c: CorreccionEnCurso): string {
  return `${saludo} para poder avanzar con tu solicitud todavía necesitamos ${enumerar(pedidosPendientes(c).map((p) => nombreDelPedido(p, c.mes)))}. Podés mandarlo por este chat.`;
}

// Lo que ve el modelo.
export function textoDeCorreccion(c: CorreccionEnCurso): string {
  const [siguiente, ...resto] = pedidosPendientes(c);
  if (!siguiente) return "El equipo de análisis pidió algo más y ya está todo; el sistema lo está cargando. No pidas más datos.";
  return [
    "El equipo de análisis pidió algo más para esta solicitud y ya se le avisó por este chat.",
    `Pedí ahora: ${nombreDelPedido(siguiente, c.mes)}. Una cosa por vez.`,
    ...(siguiente === "domicilio" && c.domicilioAConfirmar ? [`Domicilio: ${A_CONFIRMAR}.`] : []),
    ...(resto.length ? [`Después falta: ${resto.map((p) => nombreDelPedido(p, c.mes)).join("; ")}.`] : []),
  ].join("\n");
}

// Como lo guarda Solicitudes Web: +54 y 10 dígitos, sin 0 ni 15 ni el 9 de los celulares.
export function celularValido(texto: string): string | undefined {
  const digitos = texto.replace(/\D/g, "").replace(/^0+/, "").replace(/^54/, "").replace(/^9(?=\d{10}$)/, "").replace(/^0/, "");
  const sin15 = digitos.length === 12 ? digitos.replace(/^(\d{2,4})15(?=\d{6,8}$)/, "$1") : digitos;
  return /^[1-9]\d{9}$/.test(sin15) ? `+54${sin15}` : undefined;
}
