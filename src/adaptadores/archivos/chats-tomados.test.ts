import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ChatsTomadosEnArchivos } from "./chats-tomados.js";

let carpeta: string;
afterEach(async () => carpeta && rm(carpeta, { recursive: true, force: true }));

it("recuerda la negociación de cada chat tras un reinicio, la reemplaza y la borra", async () => {
  carpeta = await mkdtemp(join(tmpdir(), "tomados-"));
  const enUso = join(carpeta, "tomados");
  expect(await new ChatsTomadosEnArchivos(enUso).obtener("55")).toBeUndefined();
  await new ChatsTomadosEnArchivos(enUso).guardar("55", "800");
  await new ChatsTomadosEnArchivos(enUso).guardar("55", "903");
  await new ChatsTomadosEnArchivos(enUso).guardar("56", "904");
  expect(await new ChatsTomadosEnArchivos(enUso).obtener("55")).toBe("903");
  await new ChatsTomadosEnArchivos(enUso).borrar("55");
  await new ChatsTomadosEnArchivos(enUso).borrar("55");
  expect(await new ChatsTomadosEnArchivos(enUso).obtener("55")).toBeUndefined();
  expect(await readdir(enUso)).toEqual(["56.txt"]);
});
