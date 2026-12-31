import type { Tarifa } from "./uso.js";

/** USD por millón de tokens, lista estándar de Anthropic al 03/11/2026 (cacheada = lectura de caché). */
export const tarifas: Record<string, Tarifa> = {
  "claude-opus-5-5": { entrada: 4, cacheada: 0.2, salida: 20 },
  // Los que pueden contestar en su lugar cuando Opus 5.5 se niega (respaldo automático de la API).
  "claude-opus-5": { entrada: 5, cacheada: 0.5, salida: 25 },
  "claude-opus-4-8": { entrada: 5, cacheada: 0.5, salida: 25 },
  "claude-sonnet-5-5": { entrada: 2, cacheada: 0.1, salida: 10 },
  "claude-haiku-5-5": { entrada: 0.1, cacheada: 0.01, salida: 0.5 },
};
