import type { CampoDelPedido, DatosDelPedido } from "../../dominio/pedido/pedido-de-datos.js";
import type { Precalificacion, Precalificador } from "../../puertos/precalificador.js";

const FUERA = new Set(["Empleado Privado", "Monotributista", "Autonomo Independiente", "Beneficiario de Plan Social"]);

// Aproximación para probar sin Nexo. NO es la política comercial: en producción responde Nexo.
export class PrecalificadorSimulado implements Precalificador {
  readonly consultas: DatosDelPedido[] = [];

  constructor(private readonly nombre = "Mariana") {}

  async precalificar(_pedidoId: string, datos: DatosDelPedido): Promise<Precalificacion> {
    this.consultas.push(datos);
    const [primero, ...resto] = faltantes(datos);
    if (primero) return { tipo: "faltan", campos: [primero, ...resto] };
    if (FUERA.has(datos.situacionLaboral ?? "")) return { tipo: "no_califica", mensaje: "Por el momento no estamos otorgando créditos para tu situación laboral." };
    return {
      tipo: "califica",
      ficha: {
        negociacionId: "SIM-PEDIDO",
        nombre: this.nombre,
        dni: datos.cuil?.slice(2, 10) ?? "",
        provincia: datos.provincia ?? "",
        convenio: "SIMULADO",
        sectorDeclarado: "publico",
        ...(datos.situacionLaboral && { situacionDeclarada: datos.situacionLaboral }),
      },
    };
  }
}

function faltantes({ situacionLaboral, organismo, provincia, banco, cuil }: DatosDelPedido): CampoDelPedido[] {
  const enTodoElPais = situacionLaboral === "Jubilado Nacional" || situacionLaboral === "Retirado de fuerzas federales";
  const bancoOpcional = provincia === "Cordoba" && (situacionLaboral === "Jubilado Provincial" || situacionLaboral === "Jubilado Municipal");
  const faltan: CampoDelPedido[] = [];
  if (!situacionLaboral) faltan.push("situacionLaboral");
  if (situacionLaboral === "Pensionado" && !organismo) faltan.push("organismo");
  if (!provincia && !enTodoElPais) faltan.push("provincia");
  if (!banco && !enTodoElPais && !bancoOpcional) faltan.push("banco");
  if (!cuil) faltan.push("cuil");
  return faltan;
}
