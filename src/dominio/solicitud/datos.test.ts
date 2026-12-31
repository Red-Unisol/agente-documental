import { describe, expect, it } from "vitest";
import { cbuNuevoEnTexto, cbuEsValido, datosFaltantes, emailValido, marcarCbus, textoDeDatos, textoDeRecordatorio } from "./datos.js";

const CBU = "2850590940090418135201";

describe("CBU", () => {
  it("valida los dos dígitos verificadores", () => {
    expect(cbuEsValido(CBU)).toBe(true);
    expect(cbuEsValido("2850590840090418135201")).toBe(false);
    expect(cbuEsValido("2850590940090418135209")).toBe(false);
    expect(cbuEsValido("285059094009041813520")).toBe(false);
  });

  it("lo encuentra en un texto aunque venga con espacios o guiones, y descarta los inválidos", () => {
    expect(cbuNuevoEnTexto(`mi cbu es ${CBU}`)).toBe(CBU);
    expect(cbuNuevoEnTexto("CBU: 2850590-9 4009041813520-1")).toBe(CBU);
    expect(cbuNuevoEnTexto("2850590940090418135209")).toBeUndefined();
    expect(cbuNuevoEnTexto("mi dni es 12345678")).toBeUndefined();
    expect(cbuNuevoEnTexto(`${CBU} 12345678`)).toBe(CBU);
    expect(cbuNuevoEnTexto(`dni 12345678 cbu ${CBU}`)).toBe(CBU);
  });

  it("los deja en el texto y marca si estaban bien", () => {
    expect(marcarCbus(`es ${CBU.slice(0, 8)}-${CBU.slice(8)}, gracias`)).toBe(`es ${CBU.slice(0, 8)}-${CBU.slice(8)} [CBU sin guardar], gracias`);
    expect(marcarCbus("es 2850590940090418135209")).toBe("es 2850590940090418135209 [CBU con algún número mal]");
    expect(marcarCbus("mi dni es 12345678")).toBe("mi dni es 12345678");
    expect(marcarCbus(marcarCbus(`${CBU} y ${CBU}`), CBU)).toBe(`${CBU} [CBU guardado] y ${CBU} [CBU guardado]`);
  });

  it("toma el que difiere del guardado, y con dos distintos no adivina", () => {
    const OTRO = "0110599520000001235579";
    expect(cbuNuevoEnTexto(`el ${CBU} está mal, es ${OTRO}`, CBU)).toBe(OTRO);
    expect(cbuNuevoEnTexto(`es ${OTRO}, no ${CBU}`, CBU)).toBe(OTRO);
    expect(cbuNuevoEnTexto(`${CBU} o ${OTRO}`)).toBeUndefined();
    expect(cbuNuevoEnTexto(CBU, CBU)).toBeUndefined();
  });
});

describe("datos para la solicitud", () => {
  const base = { reciboArchivoId: "a1", recibo: {}, desde: "2026-12-22T15:00:00.000Z" };

  it("pide el CBU, después el domicilio y al final el email, sin repetir el CBU", () => {
    expect(datosFaltantes(base)).toEqual(["cbu", "domicilio", "email"]);
    expect(textoDeDatos(base)).toContain("Pedí ahora: la constancia de CBU");
    const conCbu = { ...base, cbu: CBU };
    expect(datosFaltantes(conCbu)).toEqual(["domicilio", "email"]);
    expect(textoDeDatos(conCbu)).toContain("Pedí ahora: el domicilio");
    expect(textoDeDatos(conCbu)).not.toContain(CBU);
    const conDomicilio = { ...conCbu, domicilio: { calle: "San Martín", localidad: "Valle Viejo" } };
    expect(datosFaltantes(conDomicilio)).toEqual(["email"]);
    expect(textoDeDatos(conDomicilio)).toContain("Pedí ahora: su email");
    expect(datosFaltantes({ ...conDomicilio, email: "ana@mail.com" })).toEqual([]);
  });

  it("email: con forma de email, en minúsculas y sin espacios", () => {
    expect(emailValido("  Ana.Perez@Mail.COM ")).toBe("ana.perez@mail.com");
    for (const malo of ["ana", "ana@", "ana@mail", "ana perez@mail.com", "@mail.com"]) expect(emailValido(malo)).toBeUndefined();
  });
});

describe("recordatorio", () => {
  it("nombra lo que falta, con el primer nombre", () => {
    const base = { reciboArchivoId: "a1", recibo: {}, desde: "2026-12-22T15:00:00.000Z" };
    expect(textoDeRecordatorio("Mariana Pérez", base)).toBe("Hola Mariana, tenés una solicitud en curso con Red Unisol. Para poder avanzar necesitamos la constancia de tu CBU (o los 22 números del CBU), tu domicilio: calle, número y localidad y tu email. Podés mandarlo por este chat.");
    expect(textoDeRecordatorio("", base)).toMatch(/^Hola, tenés/);
  });
});
