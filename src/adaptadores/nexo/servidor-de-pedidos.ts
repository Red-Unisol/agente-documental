import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { z } from "zod";
import { atenderPedido, type DependenciasDelPedido } from "../../aplicacion/atender-pedido.js";
import type { Archivo } from "../../dominio/conversacion/conversacion.js";
import { type DatosDelPedido, nuevoPedido, type PedidoDeDatos } from "../../dominio/pedido/pedido-de-datos.js";
import { datosParaNexo } from "./precalificador-nexo.js";

const RUTA = "/pedidos/responder";
// Hasta 3 archivos de 5 MB, que en base64 ocupan un tercio más.
const ARCHIVOS_MAXIMOS = 3;
const CUERPO_MAXIMO = 24 * 1024 * 1024;

const texto = z.string().min(1);
const esquemaDelCuerpo = z.object({
  gestion: z.number().int().positive(),
  // Lo que devolvió el turno anterior, sin cambios. Lo guarda Nexo: este servidor no guarda nada.
  pedido: z.looseObject({ id: z.string(), mensajes: z.array(z.looseObject({})), auditoria: z.array(z.looseObject({})) }).nullable(),
  mensajes: z.array(z.string()).min(1),
  // Las fotos, los PDF y los audios que mandó en esos mensajes. Se leen y se descartan: no vuelven en el pedido.
  archivos: z.array(z.object({ id: z.string(), contenidoBase64: z.string() })).max(ARCHIVOS_MAXIMOS).default([]),
  // Lo que ya contestó en el formulario, con las etiquetas de Nexo.
  datos: z.object({ situacion_laboral: texto, provincia: texto, organismo: texto, banco: texto, cuil: texto }).partial().default({}),
});

export interface OpcionesDelServidorDePedidos {
  token: string;
  registrar?: (linea: string) => void;
}

/** Nexo manda lo que escribió la persona y recibe qué contestarle; el mensaje lo envía Nexo. */
export function crearServidorDePedidos(dependencias: DependenciasDelPedido, { token, registrar = console.log }: OpcionesDelServidorDePedidos): Server {
  return createServer(async (peticion, respuesta) => {
    const responder = (estado: number, cuerpo: unknown) => respuesta.writeHead(estado, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(cuerpo));
    try {
      if (peticion.method === "GET" && peticion.url === "/salud") return void responder(200, { ok: true });
      if (peticion.method !== "POST" || peticion.url !== RUTA) return void responder(404, { code: "not_found" });
      if (!iguales(peticion.headers.authorization ?? "", `Bearer ${token}`)) return void responder(401, { code: "unauthorized" });
      const cuerpo = leerPedido(await leerCuerpo(peticion));
      if (!cuerpo) return void responder(400, { code: "invalid_json" });
      const { pedido, respuesta: contestacion } = await atenderPedido(cuerpo.pedido, { texto: cuerpo.texto, archivos: cuerpo.archivos }, dependencias);
      registrar(`${new Date().toISOString()} gestión ${pedido.id}: ${pedido.estado}`);
      responder(200, { pedido: { ...pedido, archivos: [] }, estado: pedido.estado, respuesta: contestacion ?? null, datos: datosParaNexo(pedido.datos) });
    } catch (error) {
      // Nexo reintenta y, si sigue fallando, pasa el chat a una persona.
      registrar(`${new Date().toISOString()} error: ${error instanceof Error ? error.message : String(error)}`);
      if (!respuesta.headersSent) responder(500, { code: "error" });
    }
  });
}

function leerPedido(crudo: string): { pedido: PedidoDeDatos; texto: string; archivos: Archivo[] } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(crudo);
  } catch {
    return undefined;
  }
  const leido = esquemaDelCuerpo.safeParse(json);
  if (!leido.success) return undefined;
  const { gestion, pedido: previo, mensajes, archivos, datos } = leido.data;
  const id = String(gestion);
  if (previo && previo.id !== id) return undefined;
  const { situacion_laboral: situacionLaboral, ...resto } = datos;
  const delFormulario = { ...resto, ...(situacionLaboral && { situacionLaboral }) } as DatosDelPedido;
  const pedido = previo ? revivir(previo as unknown as PedidoDeDatos) : nuevoPedido(id, id);
  return { pedido: { ...pedido, datos: { ...pedido.datos, ...delFormulario } }, texto: mensajes.join("\n"), archivos: archivos.map(aArchivo) };
}

function aArchivo({ id, contenidoBase64 }: { id: string; contenidoBase64: string }): Archivo {
  const bytes = new Uint8Array(Buffer.from(contenidoBase64, "base64"));
  return { id, nombre: id, tipoMime: tipoSegunContenido(bytes), bytes };
}

// WhatsApp no dice el tipo ni el nombre: se mira cómo empieza el archivo. Lo desconocido no lo lee ningún lector.
function tipoSegunContenido(bytes: Uint8Array): string {
  const inicio = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (inicio.startsWith("%PDF-")) return "application/pdf";
  if (inicio.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (inicio.startsWith("\x89PNG")) return "image/png";
  if (inicio.startsWith("RIFF") && inicio.endsWith("WEBP")) return "image/webp";
  // Las notas de voz de WhatsApp son ogg.
  if (inicio.startsWith("OggS")) return "audio/ogg";
  if (inicio.startsWith("ID3")) return "audio/mpeg";
  if (inicio.startsWith("ftypM4A", 4)) return "audio/mp4";
  return "application/octet-stream";
}

function revivir(pedido: PedidoDeDatos): PedidoDeDatos {
  return {
    ...pedido,
    mensajes: pedido.mensajes.map((m) => ({ ...m, at: new Date(m.at) })),
    auditoria: pedido.auditoria.map((e) => ({ ...e, at: new Date(e.at) })),
  };
}

function iguales(recibido: string, esperado: string): boolean {
  const huella = (valor: string) => createHash("sha256").update(valor).digest();
  return timingSafeEqual(huella(recibido), huella(esperado));
}

async function leerCuerpo(peticion: IncomingMessage): Promise<string> {
  const trozos: Buffer[] = [];
  let largo = 0;
  for await (const trozo of peticion as AsyncIterable<Buffer>) {
    largo += trozo.length;
    if (largo > CUERPO_MAXIMO) throw new Error("El pedido es demasiado grande");
    trozos.push(trozo);
  }
  return Buffer.concat(trozos).toString("utf8");
}
