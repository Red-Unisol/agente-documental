# Pedido de datos

Para quien escribe sin completar el formulario. El agente pide los datos de a uno; Nexo dice qué falta
y si califica. Si califica, el chat sigue con el pedido del recibo, que no cambió.

**Estado: sólo simulación.** No está conectado a Bitrix ni a Nexo, y no se dispara en producción.

| Qué | Dónde |
|---|---|
| Qué dice y qué pregunta | `src/aplicacion/prompt-del-pedido.ts` |
| El recorrido de cada mensaje | `src/aplicacion/atender-pedido.ts` |
| Lo que tiene que responder Nexo | `src/puertos/precalificador.ts` |
| Nexo simulado (no es la política real) | `src/adaptadores/memoria/precalificador-simulado.ts` |
| Valores permitidos, copiados de Nexo | `src/dominio/pedido/catalogos.ts` |

## Reglas que cumple el código, no el modelo

- El CUIL lo lee y valida el código. Al modelo y al historial no llegan CUIL, DNI ni CBU escritos en el chat.
- Nexo es el único que decide qué falta y quién califica. Lo evaluado no se vuelve a evaluar en el mismo chat.
- Si Nexo no responde, o el modelo no cierra una respuesta, el chat pasa a una persona.
- Lo que mande antes de calificar se conserva para la revisión del recibo.

## Probarlo

```bash
npm run dev:pedido       # conversar por consola
npm run evals:pedidos    # las conversaciones de evals/pedidos (agregar -- --ver para leerlas)
```

Los dos usan el modelo real: hace falta `OPENAI_API_KEY` en `.env`.

## Qué falta para conectarlo

1. **Nexo:** una entrada que reciba el chat y los datos, y conteste una de las cuatro respuestas de
   `Precalificacion`. Tiene que poder repetirse sin crear dos negociaciones y no pisar datos cargados.
   Hoy Nexo crea la negociación después de consultar ARCA, Vimarx y BCRA, en diferido: hay que definir
   qué contesta mientras tanto.
2. **Nexo también responde estos chats hoy** (el mensaje de bienvenida, el formulario y los recordatorios):
   hay que coordinar para que no contesten los dos.
3. **Bitrix:** `bot.ts` rechaza un chat sin negociación. Hay que dejarlo entrar, guardar el pedido en
   disco (contiene el CUIL) y transferir sin negociación.
