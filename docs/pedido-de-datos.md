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
| Qué se saca de una foto o un PDF | `src/adaptadores/compartido/lectura-de-datos.ts` |
| Lo leído, a la espera de confirmación | `src/dominio/pedido/lo-leido.ts` |
| Valores permitidos, copiados de Nexo | `src/dominio/pedido/catalogos.ts` |

## Reglas que cumple el código, no el modelo

- El CUIL lo lee y valida el código. Al modelo y al historial no llegan CUIL, DNI ni CBU escritos en el chat.
- Lo leído de una foto o un PDF no se usa hasta que la persona lo confirma en un mensaje posterior: puede ser de un
  familiar. Vale más lo que ella dijo. Un CUIL con el dígito verificador mal se descarta. El archivo no se guarda.
  Si no contesta si está bien, se le pregunta una vez más; que el modelo lo anote por su cuenta no vale como confirmación.
- Leer un archivo tiene un tope de 20 segundos: pasado eso cuenta como ilegible y se pide el dato por escrito.
- Claude no recibe audio y hoy no hay quien lo pase a texto (`src/puertos/transcriptor.ts`): el agente dice que llegó
  pero que no lo puede escuchar, y pide que lo escriban.
- Dos mensajes seguidos con archivos o audios que no se pueden leer o escuchar, sin nada escrito, pasan a una persona.
- Nexo es el único que decide qué falta y quién califica. Lo evaluado no se vuelve a evaluar en el mismo chat.
- Si Nexo no responde, o el modelo no cierra una respuesta, el servidor contesta error y Nexo pasa el chat a una persona.
- A quien cobra por la Caja de Córdoba no se le pregunta la provincia.
- Qué jubilado es lo dice quién le paga, no dónde trabajó: al «jubilado municipal» se le pregunta. Si le paga la caja
  de la provincia, para Nexo es Jubilado Provincial.
- El retiro militar (IAF) o de otra fuerza federal va como «Retirado de fuerzas federales». Una pensión de una de esas
  fuerzas o de una caja municipal pasa a una persona: Nexo no tiene regla para eso.
- Si la persona no tiene un dato, el cierre es un texto fijo: el agente no puede decirle que no se sigue.
- Al pasar el chat, el agente dice la causa y Nexo decide: `cobros` va a Otras consultas, `beneficios` a Beneficios,
  y a `sin_recibo` y `solo_asignaciones` las rechaza con su aviso. Si la persona ya contó que tiene un sueldo o un
  haber formal, esas dos no se mandan: la ve una persona.
- Si pregunta por un crédito que ya tiene, el modelo lo marca al anotar (`consultaPorSuCredito`) y el código lo pasa a
  cobros en ese mensaje, sin pedirle más datos ni consultar a Nexo si califica.
- El código cuenta cuántas veces se pidió cada dato y, si no lo contestó, le da al modelo otra forma de preguntarlo.
- Lo que mande antes de calificar se conserva para la revisión del recibo.

## Probarlo

```bash
npm run dev:pedido       # conversar por consola
npm run evals:pedidos    # las conversaciones de evals/pedidos (agregar -- --ver para leerlas)
```

Los dos usan el modelo real: hace falta `ANTHROPIC_API_KEY` en `.env` (u `OPENAI_API_KEY` con `AGENTE_PROVEEDOR=openai`). Los casos con fotos usan los
recibos sintéticos de `scripts/generar-recibos-sinteticos.sh`, y el 17, el audio de `scripts/generar-audios-sinteticos.ps1` (Windows).

## El servidor

```bash
npm run build && npm run start:pedidos
```

Necesita `ANTHROPIC_API_KEY` (u `OPENAI_API_KEY` con `AGENTE_PROVEEDOR=openai`), `NEXO_URL_PEDIDOS`, `NEXO_AGENTE_TOKEN` (el mismo que en Nexo, 16 caracteres o más) y,
si no es el 3001, `PEDIDOS_PUERTO`. `GET /salud` contesta si está levantado.
