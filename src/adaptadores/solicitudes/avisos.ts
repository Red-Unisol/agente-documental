import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// Solicitudes Web avisa que Riesgo decidió sobre una solicitud del agente. El aviso sólo trae la negociación: el
// estado se vuelve a consultar con la clave. Si uno se pierde, lo encuentra la revisión de cada 10 minutos.
export const RUTA_DE_AVISOS = "/solicitudes/avisos";
const VIGENCIA_MS = 5 * 60 * 1000;

const esquema = z.object({ negociacionId: z.string().regex(/^[1-9]\d{0,18}$/), at: z.iso.datetime() });

// Solicitudes Web no guarda la clave, guarda su SHA-256: es lo que tienen en común para firmar.
export function claveDeAvisos(tokenDeSolicitudesWeb: string): string {
  return createHash("sha256").update(tokenDeSolicitudesWeb).digest("hex");
}

// La negociación, si la firma es de Solicitudes Web y el aviso es reciente.
export function negociacionDelAviso(cuerpo: string, firma: string | undefined, clave: string, ahora: Date): string | undefined {
  if (!/^[a-f0-9]{64}$/.test(firma ?? "")) return undefined;
  const esperada = createHmac("sha256", clave).update(cuerpo).digest();
  if (!timingSafeEqual(Buffer.from(firma!, "hex"), esperada)) return undefined;
  try {
    const aviso = esquema.safeParse(JSON.parse(cuerpo));
    if (!aviso.success || Math.abs(ahora.getTime() - new Date(aviso.data.at).getTime()) > VIGENCIA_MS) return undefined;
    return aviso.data.negociacionId;
  } catch {
    return undefined;
  }
}
