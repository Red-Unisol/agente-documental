import Anthropic from "@anthropic-ai/sdk";
import type { UsoDelModelo } from "../../dominio/costos/uso.js";

export type Esfuerzo = "low" | "medium" | "high" | "xhigh" | "max";

/** Sin clave explícita el SDK usa ANTHROPIC_API_KEY o el perfil de `ant auth login`. */
export function crearClienteAnthropic(apiKey?: string): Anthropic {
  return new Anthropic(apiKey ? { apiKey } : {});
}

// Con estos modelos, si una regla de seguridad frena la respuesta, la API la reintenta sola con otro modelo
// dentro del mismo pedido. Con el resto, el freno llega como error y el agente deriva.
const CON_RESPALDO_POR_RECHAZO = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

export function respaldoPorRechazo(modelo: string): { betas: string[]; fallbacks: "default" } | Record<string, never> {
  return CON_RESPALDO_POR_RECHAZO.has(modelo) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {};
}

interface UsoDeClaude {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Igual que en OpenAI, tokensDeEntrada incluye los cacheados (Claude los informa aparte). */
export function medirUso(modelo: string, usage: UsoDeClaude, inicio: number): UsoDelModelo {
  const cacheados = usage.cache_read_input_tokens ?? 0;
  return {
    modelo,
    tokensDeEntrada: usage.input_tokens + cacheados + (usage.cache_creation_input_tokens ?? 0),
    tokensCacheados: cacheados,
    tokensDeSalida: usage.output_tokens,
    milisegundos: Math.round(performance.now() - inicio),
  };
}

/** Lo que no es una respuesta terminada no se le manda a nadie: el agente lo trata como falla y deriva. */
export function exigirRespuestaCompleta(stopReason: string | null, modelo: string): void {
  if (stopReason === "refusal") throw new Error(`${modelo} se negó a responder`);
  if (stopReason === "max_tokens") throw new Error(`${modelo} se quedó sin tokens antes de terminar`);
}
