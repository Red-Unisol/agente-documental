import type { AlmacenDeTokens, TokensDeBitrix } from "./tokens.js";

export interface CredencialesDeAplicacion {
  clientId: string;
  clientSecret: string;
}

interface RespuestaRest<T> {
  result?: T;
  error?: string;
  error_description?: string;
}

export interface ArchivoDelCrm {
  bytes: Uint8Array;
  tipoMime: string;
  nombre?: string;
}

// content-disposition: attachment; filename="recibo.pdf"; filename*=utf-8''recibo%20nuevo.pdf
export function nombreEnLaCabecera(disposicion: string | null): string | undefined {
  if (!disposicion) return undefined;
  const codificado = /filename\*\s*=\s*[\w-]*''([^;]+)/i.exec(disposicion)?.[1];
  if (codificado) {
    try {
      return decodeURIComponent(codificado.trim());
    } catch {
      // Sigue con el nombre simple.
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/i.exec(disposicion)?.[1]?.trim() || undefined;
}

const MARGEN_DE_RENOVACION_MS = 60_000;
const URL_OAUTH = "https://oauth.bitrix.info/oauth/token/";

// Cliente REST de la aplicación local: firma cada llamada con el token vigente y lo
// renueva solo cuando está por vencer. Un método por llamada; sin lógica de negocio.
export class ClienteBitrix {
  constructor(
    private readonly tokens: AlmacenDeTokens,
    private readonly credenciales: CredencialesDeAplicacion | undefined,
  ) {}

  async llamar<T>(metodo: string, parametros: Record<string, unknown> = {}): Promise<T> {
    const vigentes = await this.tokensVigentes();
    return this.consultarComo<T>(vigentes.dominio, vigentes.accessToken, metodo, parametros);
  }

  // Misma llamada pero con un token puntual (por ejemplo, el que viene en una petición de Bitrix).
  async consultarComo<T>(dominio: string, accessToken: string, metodo: string, parametros: Record<string, unknown> = {}): Promise<T> {
    const respuesta = await fetch(`https://${dominio}/rest/${metodo}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...parametros, auth: accessToken }),
    });
    const cuerpo = (await respuesta.json()) as RespuestaRest<T>;
    if (cuerpo.error !== undefined) throw new Error(`Bitrix ${metodo}: ${cuerpo.error} · ${cuerpo.error_description ?? ""}`.trim());
    return cuerpo.result as T;
  }

  // Los enlaces que vienen en los eventos del chat exigen sesión de usuario; el archivo se pide por REST. Se baja como el
  // bot, que participa del chat. En un chat de WhatsApp el token que trae el evento puede no alcanzar (ACCESS_DENIED el
  // 28/12/2026): queda de respaldo, se usa sólo para esta lectura y no se guarda.
  async descargarArchivo(botId: number, archivoId: string, credencialDelEvento?: { dominio: string; accessToken: string }): Promise<Uint8Array> {
    try {
      const { downloadUrl } = await this.llamar<{ downloadUrl: string }>("imbot.v2.File.download", { botId, fileId: Number(archivoId) });
      return await this.bajar(downloadUrl, archivoId);
    } catch (error) {
      if (!credencialDelEvento) throw error;
      console.log(`  el bot no pudo bajar el archivo ${archivoId}, prueba con el token del evento: ${error instanceof Error ? error.message : String(error)}`);
      const { DOWNLOAD_URL } = await this.consultarComo<{ DOWNLOAD_URL: string }>(credencialDelEvento.dominio, credencialDelEvento.accessToken, "disk.file.get", { id: archivoId });
      return this.bajar(DOWNLOAD_URL, archivoId);
    }
  }

  // El enlace lleva una clave de acceso: no va a los mensajes de error.
  private async bajar(enlace: string, archivoId: string): Promise<Uint8Array> {
    const respuesta = await fetch(enlace);
    const tipo = respuesta.headers.get("content-type") ?? "";
    if (!respuesta.ok || tipo.startsWith("text/html")) throw new Error(`Bitrix descarga del archivo ${archivoId}: HTTP ${respuesta.status} ${tipo}`);
    return new Uint8Array(await respuesta.arrayBuffer());
  }

  // Un campo de archivo del CRM (el recibo de una negociación) no trae el archivo sino una ruta de
  // descarga dentro del portal, que se abre con el token de la aplicación. Si el token no alcanza,
  // Bitrix contesta 200 con la página de ingreso: por eso se mira el tipo de contenido.
  async descargarDelCrm(rutaDeDescarga: string): Promise<ArchivoDelCrm> {
    const { dominio, accessToken } = await this.tokensVigentes();
    const enlace = new URL(rutaDeDescarga, `https://${dominio}`);
    if (enlace.hostname !== dominio) throw new Error("Bitrix descarga del CRM: el enlace no es del portal");
    enlace.searchParams.set("auth", accessToken);
    const respuesta = await fetch(enlace);
    const tipoMime = (respuesta.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!respuesta.ok || !tipoMime || tipoMime === "text/html") throw new Error(`Bitrix descarga del CRM: HTTP ${respuesta.status} ${tipoMime || "sin tipo"}`);
    const nombre = nombreEnLaCabecera(respuesta.headers.get("content-disposition"));
    return { bytes: new Uint8Array(await respuesta.arrayBuffer()), tipoMime, ...(nombre && { nombre }) };
  }

  async actualizarTokens(parciales: Omit<TokensDeBitrix, "botId">): Promise<void> {
    const actuales = await this.tokens.leer().catch(() => undefined);
    await this.tokens.guardar({ ...actuales, ...parciales });
  }

  private async tokensVigentes(): Promise<TokensDeBitrix> {
    const actuales = await this.tokens.leer();
    const porVencer = new Date(actuales.expiraAt).getTime() - Date.now() < MARGEN_DE_RENOVACION_MS;
    return porVencer ? this.renovar(actuales) : actuales;
  }

  private async renovar(actuales: TokensDeBitrix): Promise<TokensDeBitrix> {
    if (!this.credenciales) throw new Error("El token de Bitrix venció y faltan BITRIX24_APP_CLIENT_ID / BITRIX24_APP_CLIENT_SECRET para renovarlo.");
    const consulta = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.credenciales.clientId,
      client_secret: this.credenciales.clientSecret,
      refresh_token: actuales.refreshToken,
    });
    const respuesta = await fetch(`${URL_OAUTH}?${consulta}`);
    const cuerpo = (await respuesta.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!cuerpo.access_token || !cuerpo.refresh_token) throw new Error(`Bitrix no renovó el token: ${cuerpo.error ?? "respuesta inesperada"}`);
    const renovados: TokensDeBitrix = {
      ...actuales,
      accessToken: cuerpo.access_token,
      refreshToken: cuerpo.refresh_token,
      expiraAt: new Date(Date.now() + (cuerpo.expires_in ?? 3600) * 1000).toISOString(),
    };
    await this.tokens.guardar(renovados);
    return renovados;
  }
}
