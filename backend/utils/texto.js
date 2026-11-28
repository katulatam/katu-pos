// ── 1. Nombres propios (personas, usuarios y empresas) siempre capitalizados ──
// "ANA MARÍA DE LA CRUZ" → "Ana María de la Cruz", "industrias andinas s.a.s." →
// "Industrias Andinas S.A.S.". Se usa como `set` en los modelos.

// Conectores que van en minúscula salvo al inicio (es / pt / fr)
const CONECTORES = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'das', 'do', 'dos', 'du', 'des', 'le', 'van', 'von', 'di']);
// Siglas societarias sin puntos que se escriben en mayúscula
const SIGLAS_EMPRESA = new Set(['sas', 'sa', 'srl', 'sl', 'spa', 'llc', 'cv', 'sac', 'saa', 'eirl', 'eu', 'me', 'epp', 'sarl', 'sca', 'bic']);

const capPalabra = (p) => p.replace(/(^|[-'’.])(\p{L})/gu, (m, sep, letra) => sep + letra.toUpperCase());

const capitalizarNombre = (valor) => {
  if (typeof valor !== 'string') return valor;
  return valor.trim().replace(/\s+/g, ' ').toLowerCase().split(' ').map((p, i) => {
    if (i > 0 && CONECTORES.has(p)) return p;
    if (SIGLAS_EMPRESA.has(p.replace(/[.,]/g, ''))) return p.toUpperCase();
    return capPalabra(p);
  }).join(' ');
};

// ── 2. Productos y categorías: ordenados al guardar + copia para buscar ──────
// Se quitan espacios sobrantes y, SOLO si el texto viene todo en minúsculas o
// todo en mayúsculas, se escribe como oración: "PAN DE QUESO" → "Pan de queso".
// Si la persona escribió mayúsculas y minúsculas a propósito ("iPhone 15") se
// respeta tal cual. Unidades (kg, ml…) quedan en minúscula y siglas (IVA…) en
// mayúscula. tipo 'propio' usa capitalizarNombre (personas y empresas).
// nombreBusqueda: minúsculas y sin tildes, solo para buscar, ordenar y detectar
// duplicados; nunca se muestra.

const UNIDADES = new Set(['kg', 'kgs', 'g', 'gr', 'grs', 'mg', 'ml', 'cc', 'lt', 'lts', 'oz', 'lb', 'lbs', 'und', 'unds', 'unid', 'x', 'cm', 'mm']);
const SIGLAS = new Map([['sas', 'SAS'], ['s.a.s', 'S.A.S'], ['s.a.s.', 'S.A.S.'], ['ltda', 'LTDA'], ['ltda.', 'LTDA.'], ['s.a.', 'S.A.'], ['iva', 'IVA'], ['nit', 'NIT'], ['eps', 'EPS'], ['ips', 'IPS'], ['tv', 'TV'], ['usb', 'USB'], ['led', 'LED'], ['uht', 'UHT'], ['bbq', 'BBQ']]);
const mayusInicial = w => w.replace(/\p{L}/u, c => c.toLocaleUpperCase('es'));

function palabra(w, i) {
  const limpia = w.replace(/^[("'¿¡]+|[)"',.;:!?]+$/g, '');
  if (SIGLAS.has(limpia)) return w.replace(limpia, SIGLAS.get(limpia));
  if (UNIDADES.has(limpia) || /^\d/.test(limpia)) return w; // unidades y "500ml", "2x1", "1.5l"
  return i === 0 ? mayusInicial(w) : w;
}

function ordenar(valor, tipo = 'oracion') {
  if (valor === undefined || valor === null) return valor;
  if (tipo === 'propio') return capitalizarNombre(String(valor));
  const s = String(valor).replace(/\s+/g, ' ').trim();
  // Para decidir si está "todo en minúsculas o mayúsculas" no cuentan unidades, siglas ni palabras con números
  const base = w => w.toLocaleLowerCase('es').replace(/^[("'¿¡]+|[)"',.;:!?]+$/g, '');
  const letras = s.split(' ').filter(w => !UNIDADES.has(base(w)) && !SIGLAS.has(base(w)) && !/\d/.test(w)).join('').replace(/[^\p{L}]/gu, '');
  if (!letras) return s;
  const mixto = letras !== letras.toLocaleLowerCase('es') && letras !== letras.toLocaleUpperCase('es');
  if (mixto) return s;
  return s.toLocaleLowerCase('es').split(' ').map(palabra).join(' ');
}

const buscable = valor => String(valor ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const escaparRx = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Filtro de búsqueda por nombre que encuentra "café" escribiendo "cafe" (y al revés).
// Incluye el nombre original mientras haya registros viejos sin nombreBusqueda.
const filtroNombre = (q, campo = 'nombre') => [{ nombreBusqueda: new RegExp(escaparRx(buscable(q))) }, { [campo]: new RegExp(escaparRx(String(q).trim()), 'i') }];

// Complemento de Mongoose: ordena el campo al guardar (create, save, insertMany
// y updates con ese campo) y mantiene nombreBusqueda al día.
function nombreOrdenado(schema, { campo = 'nombre', tipo = 'oracion' } = {}) {
  schema.add({ nombreBusqueda: { type: String, default: '', select: false } });
  if (schema.path('empresa')) schema.index({ empresa: 1, nombreBusqueda: 1 });
  const aplicar = obj => { if (obj && obj[campo] !== undefined && obj[campo] !== null) { obj[campo] = ordenar(obj[campo], tipo); obj.nombreBusqueda = buscable(obj[campo]); } };
  schema.pre('validate', function () {
    if (this.isNew || this.isModified(campo) || !this.nombreBusqueda) {
      if (this[campo] !== undefined && this[campo] !== null) { this[campo] = ordenar(this[campo], tipo); this.nombreBusqueda = buscable(this[campo]); }
    }
  });
  schema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function () {
    const u = this.getUpdate();
    if (!u || Array.isArray(u)) return; // las actualizaciones por pipeline no tocan el nombre
    if (u.$set && u.$set[campo] !== undefined) aplicar(u.$set);
    else if (u[campo] !== undefined) aplicar(u);
  });
  schema.pre('insertMany', function (next, docs) { (Array.isArray(docs) ? docs : [docs]).forEach(aplicar); next(); });
}

module.exports = { capitalizarNombre, ordenar, buscable, filtroNombre, escaparRx, nombreOrdenado };
