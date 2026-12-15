import { herramientasDelPedido, nombresDeHerramientasDelPedido } from "../dominio/agente/herramientas.js";
import { type Archivo, type Conversacion, nuevaConversacion } from "../dominio/conversacion/conversacion.js";
import { omitirIdentificadores } from "../dominio/conversacion/datos-sensibles.js";
import { separarIdentificadores } from "../dominio/pedido/identificadores.js";
import { conDatos, conEventoDelPedido, type PedidoDeDatos } from "../dominio/pedido/pedido-de-datos.js";
import type { ClienteCrm } from "../puertos/cliente-crm.js";
import type { LlamadaAHerramienta, MensajeParaElModelo, ModeloConversacional } from "../puertos/modelo-conversacional.js";
import type { Precalificacion, Precalificador } from "../puertos/precalificador.js";
import type { Reloj } from "../puertos/repositorios.js";
import { armarPromptDelPedido, PREGUNTAS } from "./prompt-del-pedido.js";

const MAXIMO_DE_VUELTAS = 4;
const MENSAJES_QUE_VE_EL_MODELO = 60;
const DESPEDIDA = "Una persona de Red Unisol te va a contactar para seguir.";

export interface DependenciasDelPedido {
  modelo: ModeloConversacional;
  precalificador: Precalificador;
  crm: Pick<ClienteCrm, "transferirConversacion">;
  reloj: Reloj;
}

export interface ResultadoDelPedido {
  pedido: PedidoDeDatos;
  // Sin definir cuando el chat ya lo lleva una persona.
  respuesta?: string;
  // Cuando calificó: la conversación con la que sigue el pedido del recibo (atenderMensaje).
  conversacion?: Conversacion;
}

interface Ejecucion {
  pedido: PedidoDeDatos;
  resultado: unknown;
  conversacion?: Conversacion;
}

export async function atenderPedido(previo: PedidoDeDatos, entrante: { texto: string; archivos?: Archivo[] }, dependencias: DependenciasDelPedido): Promise<ResultadoDelPedido> {
  if (previo.estado === "derivado") return { pedido: previo };
  let pedido = registrarEntrante(previo, entrante, dependencias.reloj.ahora());
  let conversacion: Conversacion | undefined;
  const mensajes = historial(pedido);

  for (let vuelta = 0; vuelta < MAXIMO_DE_VUELTAS; vuelta++) {
    const respuesta = await dependencias.modelo.completar({
      sistema: armarPromptDelPedido(pedido),
      mensajes,
      herramientas: nombresDeHerramientasDelPedido,
      // Así lo que dijo queda anotado antes de que el modelo le responda.
      ...(vuelta === 0 && { herramientaObligatoria: "anotar_datos" as const }),
    });
    pedido = auditar(pedido, dependencias, "uso_de_modelo", { proposito: "pedido_de_datos", ...respuesta.uso });
    if (respuesta.tipo === "texto") {
      const texto = respuesta.texto.trim() || (pedido.estado === "derivado" ? DESPEDIDA : "");
      if (texto) return cerrar(pedido, texto, conversacion, dependencias);
      break;
    }
    mensajes.push({ rol: "asistente_llama", llamadas: respuesta.llamadas, original: respuesta.original });
    for (const llamada of respuesta.llamadas) {
      const ejecucion = await ejecutar(llamada, pedido, dependencias);
      pedido = ejecucion.pedido;
      conversacion = ejecucion.conversacion ?? conversacion;
      mensajes.push({ rol: "resultado", llamadaId: llamada.id, nombre: llamada.nombre, resultado: ejecucion.resultado });
    }
  }
  // El modelo no cerró una respuesta: nadie queda esperando en silencio.
  if (pedido.estado !== "derivado") pedido = await derivar(pedido, "El agente no pudo responder", dependencias);
  return cerrar(pedido, DESPEDIDA, undefined, dependencias);
}

function registrarEntrante(pedido: PedidoDeDatos, { texto, archivos = [] }: { texto: string; archivos?: Archivo[] }, at: Date): PedidoDeDatos {
  const limpio = separarIdentificadores(texto);
  const ultimo = archivos.at(-1);
  const mensaje = { direccion: "entrante" as const, texto: limpio.texto, at, ...(ultimo && { archivoId: ultimo.id }) };
  const registrado = { ...pedido, mensajes: [...pedido.mensajes, mensaje], archivos: [...pedido.archivos, ...archivos] };
  return pedido.estado === "pidiendo" ? conDatos(registrado, { cuil: limpio.cuil }) : registrado;
}

function historial(pedido: PedidoDeDatos): MensajeParaElModelo[] {
  return pedido.mensajes.slice(-MENSAJES_QUE_VE_EL_MODELO).map((m) =>
    m.direccion === "saliente" ? { rol: "asistente", texto: m.texto } : { rol: "usuario", texto: `${m.texto}${m.archivoId ? " [mandó un archivo]" : ""}`.trim() },
  );
}

async function ejecutar(llamada: LlamadaAHerramienta, pedido: PedidoDeDatos, dependencias: DependenciasDelPedido): Promise<Ejecucion> {
  const rechazar = (error: string): Ejecucion => ({ pedido: auditar(pedido, dependencias, "herramienta_rechazada", { herramienta: llamada.nombre, error }), resultado: { error } });
  if (pedido.estado === "derivado") return { pedido, resultado: { resultado: "derivado", indicacion: "Ya lo sigue una persona." } };

  if (llamada.nombre === "pasar_a_persona") {
    const argumentos = herramientasDelPedido.pasar_a_persona.argumentos.safeParse(llamada.argumentos ?? {});
    if (!argumentos.success) return rechazar("Argumentos inválidos");
    return { pedido: await derivar(pedido, argumentos.data.motivo, dependencias), resultado: { resultado: "derivado" } };
  }
  if (llamada.nombre !== "anotar_datos") return rechazar("No existe esa herramienta");
  if (pedido.estado !== "pidiendo") return { pedido, resultado: { resultado: pedido.estado, indicacion: "Ya se evaluó: no se vuelve a evaluar por este chat." } };
  const argumentos = herramientasDelPedido.anotar_datos.argumentos.safeParse(llamada.argumentos ?? {});
  if (!argumentos.success) return rechazar("Algún valor no está en la lista: elegí uno de los permitidos o no lo anotes.");
  return precalificar(conDatos(pedido, argumentos.data), dependencias);
}

async function precalificar(pedido: PedidoDeDatos, dependencias: DependenciasDelPedido): Promise<Ejecucion> {
  let precalificacion: Precalificacion;
  try {
    precalificacion = await dependencias.precalificador.precalificar(pedido.id, pedido.datos);
  } catch {
    precalificacion = { tipo: "derivar", motivo: "No se pudo consultar a Nexo" };
  }
  const auditado = auditar(pedido, dependencias, "precalificacion", { resultado: precalificacion.tipo, ...(precalificacion.tipo === "faltan" && { faltan: precalificacion.campos }) });
  switch (precalificacion.tipo) {
    case "faltan": {
      const campo = precalificacion.campos[0];
      return { pedido: auditado, resultado: { resultado: "falta", pedir: PREGUNTAS[campo].pregunta, paraQue: PREGUNTAS[campo].paraQue } };
    }
    case "califica": {
      const calificado = { ...auditado, estado: "calificado" as const };
      return { pedido: calificado, resultado: { resultado: "califica" }, conversacion: nuevaConversacion(pedido.id, pedido.chatId, precalificacion.ficha) };
    }
    case "no_califica":
      return { pedido: { ...auditado, estado: "no_califica" }, resultado: { resultado: "no_califica", mensaje: precalificacion.mensaje } };
    case "derivar":
      return { pedido: await derivar(auditado, precalificacion.motivo, dependencias), resultado: { resultado: "derivado" } };
  }
}

async function derivar(pedido: PedidoDeDatos, motivo: string, dependencias: DependenciasDelPedido): Promise<PedidoDeDatos> {
  await dependencias.crm.transferirConversacion(pedido.chatId, "vendedor", motivo);
  return { ...auditar(pedido, dependencias, "derivacion", { destino: "vendedor", motivo }), estado: "derivado" };
}

function auditar(pedido: PedidoDeDatos, { reloj }: DependenciasDelPedido, tipo: "uso_de_modelo" | "herramienta_rechazada" | "precalificacion" | "derivacion" | "dato_sensible_omitido", detalle: Record<string, unknown>): PedidoDeDatos {
  return conEventoDelPedido(pedido, { at: reloj.ahora(), tipo, detalle });
}

function cerrar(pedido: PedidoDeDatos, textoDelModelo: string, conversacion: Conversacion | undefined, dependencias: DependenciasDelPedido): ResultadoDelPedido {
  const { texto, omitidos } = omitirIdentificadores(textoDelModelo);
  const auditado = omitidos.length ? auditar(pedido, dependencias, "dato_sensible_omitido", { tipos: omitidos }) : pedido;
  const final = { ...auditado, mensajes: [...auditado.mensajes, { direccion: "saliente" as const, texto, at: dependencias.reloj.ahora() }] };
  if (!conversacion || final.estado !== "calificado") return { pedido: final, respuesta: texto };
  return { pedido: final, respuesta: texto, conversacion: { ...conversacion, mensajes: final.mensajes, archivos: final.archivos, auditoria: final.auditoria } };
}
