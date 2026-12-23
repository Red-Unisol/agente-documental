// Los valores que entiende Nexo, con sus mismas etiquetas (apps/nexo/politica/catalogs.py, 11/12/2026).
// Si Nexo cambia un catálogo hay que actualizarlos acá. De los bancos van los habituales; el resto es "Otros".
export const PROVINCIAS = [
  "Cordoba", "Catamarca", "Buenos Aires", "CABA", "Santa Fe", "Neuquen", "Rio Negro", "Chaco", "Chubut", "Corrientes",
  "Entre Rios", "Formosa", "Jujuy", "La Pampa", "La Rioja", "Mendoza", "Misiones", "Salta", "San Juan", "San Luis",
  "Santa Cruz", "Santiago del Estero", "Tierra del Fuego", "Tucuman",
] as const;

export const SITUACIONES_LABORALES = [
  "Empleado Publico Provincial", "Empleado Publico Nacional", "Empleado Publico Municipal", "Empleado Privado",
  "Policia", "Policía Federal", "Personal de Salud", "Docente", "Empleado de la UNC", "DASPU",
  "Jubilado Provincial", "Jubilado Nacional", "Jubilado Municipal", "Pensionado", "Retirado de fuerzas federales",
  "Autonomo Independiente", "Monotributista", "Beneficiario de Plan Social",
] as const;

// Lo que puede anotar el modelo. Nexo distingue al jubilado según quién le paga, y la persona suele decir sólo
// «soy jubilada»: se anota «Jubilado» y el código lo completa con el organismo (pedido-de-datos.ts).
const SEGUN_QUIEN_LE_PAGA = ["Jubilado Provincial", "Jubilado Nacional", "Jubilado Municipal"] as const;
type SegunQuienLePaga = (typeof SEGUN_QUIEN_LE_PAGA)[number];
export const SITUACIONES_DECLARABLES = [
  "Jubilado",
  ...SITUACIONES_LABORALES.filter((s): s is Exclude<typeof s, SegunQuienLePaga> => !(SEGUN_QUIEN_LE_PAGA as readonly string[]).includes(s)),
] as const;

// Quién paga la jubilación o la pensión. Nexo sólo conoce los tres primeros (precalificador-nexo.ts).
export const ORGANISMOS = ["caja_cordoba", "anses", "caja_provincial", "caja_municipal", "fuerzas_federales"] as const;

export const BANCOS = [
  "Banco de la Provincia de Cordoba S.A.", "Banco de la Nacion Argentina", "Banco de la Provincia de Buenos Aires",
  "Nuevo Banco de Santa Fe Sociedad Anonima", "Banco Provincia del Neuquen Sociedad Anonima", "Banco Patagonia S.A.",
  "Banco Santander Rio S.A.", "Banco del Chubut S.A.", "Banco Macro S.A.", "Banco de Galicia y Buenos Aires S.A.U.",
  "Banco BBVA Argentina S.A.", "Banco Supervielle S.A.", "Banco de la Ciudad de Buenos Aires", "Banco Hipotecario S.A.",
  "Banco de San Juan S.A.", "Banco Municipal de Rosario", "Banco de Santa Cruz S.A.", "Banco de Corrientes S.A.",
  "Brubank S.A.U.", "Banco Credicoop Cooperativo Limitado", "Banco Comafi Sociedad Anonima", "Banco Piano S.A.",
  "Banco Rioja Sociedad Anonima Unipersonal", "Nuevo Banco del Chaco S.A.", "Banco de Formosa S.A.",
  "Banco de Santiago del Estero S.A.", "Nuevo Banco de Entre Rios S.A.", "Banco Columbia S.A.", "Otros",
] as const;
