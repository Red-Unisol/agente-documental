import type { Archivo } from "../dominio/conversacion/conversacion.js";
import type { UsoDelModelo } from "../dominio/costos/uso.js";

/** Pasa a texto un audio de la persona. Vacío: no se entendió nada. */
export interface Transcriptor {
  transcribir(audio: Archivo): Promise<{ texto: string; uso: UsoDelModelo & { segundosDeAudio?: number } }>;
}
