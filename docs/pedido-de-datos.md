# Pedido de datos

Para quien escribe sin completar el formulario. El agente pide los datos de a uno; Nexo dice qué falta y,
con todo, sigue solo: lo pasa a un vendedor o le avisa que no califica. El agente se despide sin decir el resultado.

**Cómo está conectado:** el chat no pasa por el bot de Bitrix. Nexo recibe los mensajes de WhatsApp, le pregunta
a este servidor qué contestar (`POST /pedidos/responder`) y manda él la respuesta. Se enciende desde Nexo
(`NEXO_AGENTE_PARA`). Corre en un contenedor aparte del piloto de recibos y no guarda nada: la charla la guarda Nexo.

| Qué | Dónde |
|---|---|
| Qué dice y qué pregunta | `src/aplicacion/prompt-del-pedido.ts` |
| El recorrido de cada mensaje | `src/aplicacion/atender-pedido.ts` |
| El servidor que llama Nexo | `src/cli/pedidos.ts`, `src/adaptadores/nexo/servidor-de-pedidos.ts` |
| Cómo se le consulta a Nexo | `src/adaptadores/nexo/precalificador-nexo.ts` |
| Lo que tiene que responder Nexo | `src/puertos/precalificador.ts` |
| Nexo simulado (no es la política real) | `src/adaptadores/memoria/precalificador-simulado.ts` |
| Valores permitidos, copiados de Nexo | `src/dominio/pedido/catalogos.ts` |

## Reglas que cumple el código, no el modelo

- El CUIL lo lee y valida el código. Al modelo y al historial no llegan CUIL, DNI ni CBU escritos en el chat.
- Nexo es el único que decide qué falta y quién califica. Lo evaluado no se vuelve a evaluar en el mismo chat.
- Si Nexo no responde, o el modelo no cierra una respuesta, el servidor contesta error y Nexo pasa el chat a una persona.
- A quien cobra por la Caja de Córdoba no se le pregunta la provincia.
- Si la persona no tiene un dato, el cierre es un texto fijo: el agente no puede decirle que no se sigue.
- Lo que mande antes de calificar se conserva para la revisión del recibo.

## Probarlo

```bash
npm run dev:pedido       # conversar por consola
npm run evals:pedidos    # las conversaciones de evals/pedidos (agregar -- --ver para leerlas)
```

Los dos usan el modelo real: hace falta `OPENAI_API_KEY` en `.env`.

## El servidor

```bash
npm run build && npm run start:pedidos
```

Necesita `OPENAI_API_KEY`, `NEXO_URL_PEDIDOS`, `NEXO_AGENTE_TOKEN` (el mismo que en Nexo, 16 caracteres o más) y,
si no es el 3001, `PEDIDOS_PUERTO`. `GET /salud` contesta si está levantado.
