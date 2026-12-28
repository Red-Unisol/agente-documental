import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Con qué negociación tiene el agente cada chat. Va aparte de la conversación: Bitrix puede tener el chat atado al
// contacto y no decir de qué negociación es, y el agente lo toma antes de que haya una conversación con la persona.
export interface ChatsTomados {
  obtener(chatId: string): Promise<string | undefined>;
  guardar(chatId: string, negociacionId: string): Promise<void>;
  borrar(chatId: string): Promise<void>;
}

export class ChatsTomadosEnMemoria implements ChatsTomados {
  private readonly negociaciones = new Map<string, string>();

  async obtener(chatId: string): Promise<string | undefined> {
    return this.negociaciones.get(chatId);
  }

  async guardar(chatId: string, negociacionId: string): Promise<void> {
    this.negociaciones.set(chatId, negociacionId);
  }

  async borrar(chatId: string): Promise<void> {
    this.negociaciones.delete(chatId);
  }
}

// Un archivo por chat, para que sobreviva a un reinicio.
export class ChatsTomadosEnArchivos implements ChatsTomados {
  constructor(private readonly carpeta: string) {}

  async obtener(chatId: string): Promise<string | undefined> {
    try {
      return (await readFile(this.ruta(chatId), "utf8")).trim() || undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async guardar(chatId: string, negociacionId: string): Promise<void> {
    await mkdir(this.carpeta, { recursive: true });
    const ruta = this.ruta(chatId);
    await writeFile(`${ruta}.tmp`, negociacionId);
    await rename(`${ruta}.tmp`, ruta);
  }

  async borrar(chatId: string): Promise<void> {
    await rm(this.ruta(chatId), { force: true });
  }

  private ruta(chatId: string): string {
    return join(this.carpeta, `${chatId.replace(/[^\w-]/g, "_")}.txt`);
  }
}
