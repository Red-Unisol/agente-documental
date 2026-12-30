import type { Etapa } from "../../dominio/conversacion/conversacion.js";
import type { DestinoDeDerivacion } from "../../puertos/cliente-crm.js";

// Cómo se llaman las cosas en el portal de Red Unisol: etapas del embudo, campos de la
// negociación y a quién se transfiere el chat (en VENTAS, a nadie fijo: reparte Nexo). Son datos del portal, no reglas del agente;
// cambiar de embudo (prueba → producción) es cambiar este mapeo.
export interface MapeoDeBitrix {
  embudo: number;
  etapas: Record<Etapa, string>;
  // Cómo se cierra una negociación sin avanzar: la etapa y el motivo de la lista «Motivo».
  cierre: { etapa: string; campoDelMotivo: string; motivo: string };
  campos: {
    recibo: string;
    dni: string;
    cuil: string; // en el embudo real el DNI casi nunca está cargado y el CUIL casi siempre
    provincia: string;
    convenio: string; // la mutual (Celesol, Fiat, Amejuca...); se completa recién al acreditar
    linea: string; // texto libre: "AMEJUCA Premium", "Caja Nuevo"... sirve cuando el convenio todavía está vacío
    situacionLaboral: string; // lista: Empleado Publico Provincial, Docente, Jubilado, Empleado Privado...
    empleador: string;
    organismo: string;
  };
  // Campos de la negociación que el agente puede contarle al socio si pregunta por su solicitud, además
  // de la etapa, el monto y si el recibo está cargado. La etiqueta es como lo lee el modelo. Lo que no
  // está en esta lista (BCRA, decisiones internas, atribución) el agente no lo ve.
  datosParaElSocio: { etiqueta: string; campo: string }[];
  usuariosDeDerivacion?: Record<DestinoDeDerivacion, number>;
}

// Los campos de la negociación son los mismos en todos los embudos de Bitrix.
const CAMPOS: MapeoDeBitrix["campos"] = {
  recibo: "UF_CRM_1692197958",
  dni: "UF_CRM_6601C9A69747F",
  cuil: "UF_CRM_64FF4F9B5C195",
  provincia: "UF_CRM_1684346013612",
  convenio: "UF_CRM_1685450067166",
  linea: "UF_CRM_659EBB0445E8E",
  situacionLaboral: "UF_CRM_662B9D2685477",
  empleador: "UF_CRM_6A43D31EBC847",
  organismo: "UF_CRM_WA_ORGANISMO",
};

const cierreEn = (etapa: string): MapeoDeBitrix["cierre"] => ({ etapa, campoDelMotivo: "UF_CRM_1783371254931", motivo: "4143" }); // Otro motivo

const DATOS_PARA_EL_SOCIO: MapeoDeBitrix["datosParaElSocio"] = [
  { etiqueta: "Línea", campo: "UF_CRM_659EBB0445E8E" },
  { etiqueta: "Cobro de las cuotas (por CBU o por haberes)", campo: "UF_CRM_1684417017142" },
  { etiqueta: "Banco de cobro", campo: "UF_CRM_65B3B384D3EDE" },
  { etiqueta: "Banco de cobro", campo: "UF_CRM_6602D534A38CF" },
  { etiqueta: "Es socio", campo: "UF_CRM_670E6D6216DD4" },
  { etiqueta: "Cantidad de créditos activos", campo: "UF_CRM_6A34379BDE41B" },
  { etiqueta: "Detalle de créditos activos", campo: "UF_CRM_6A34379BEF025" },
  { etiqueta: "Oferta: cantidad de cuotas", campo: "UF_CRM_1684858943152" },
  { etiqueta: "Oferta: valor de la cuota", campo: "UF_CRM_1684859036824" },
];

// Embudo 19 · VENTAS · PRUEBA PULSO (copia del real, creado el 21/10).
export function mapeoDelEmbudoDePrueba(usuarioDePrueba: number): MapeoDeBitrix {
  return {
    embudo: 19,
    etapas: {
      DOCUMENTACION: "C19:UC_53P7WJ",
      REVISION_DOCUMENTAL: "C19:REVISION_DOC",
      DOCU_RECIBIDA: "C19:UC_TJIFLR",
      FALTA_DOCUMENTACION: "C19:UC_D4N3Y4",
    },
    cierre: cierreEn("C19:LOSE"),
    campos: CAMPOS,
    datosParaElSocio: DATOS_PARA_EL_SOCIO,
    usuariosDeDerivacion: { vendedor: usuarioDePrueba, analista: usuarioDePrueba, cobranzas: usuarioDePrueba, beneficios: usuarioDePrueba },
  };
}

// Embudo 1 · VENTAS. REVISIÓN DOCUMENTAL se creó el 16/12/2026 (Maru), entre DOCUMENTACION y DOCU RECIBIDA.
// Sin usuarios de derivación: el agente le devuelve la gestión a Nexo y Nexo la reparte entre los vendedores.
export function mapeoDeVentas(): MapeoDeBitrix {
  return {
    embudo: 1,
    etapas: {
      DOCUMENTACION: "C1:UC_53P7WJ",
      REVISION_DOCUMENTAL: "C1:UC_O6EE6U",
      DOCU_RECIBIDA: "C1:UC_TJIFLR",
      FALTA_DOCUMENTACION: "C1:UC_D4N3Y4",
    },
    cierre: cierreEn("C1:LOSE"),
    campos: CAMPOS,
    datosParaElSocio: DATOS_PARA_EL_SOCIO,
  };
}
