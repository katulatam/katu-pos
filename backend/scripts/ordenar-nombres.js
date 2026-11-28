// Corrige los nombres que ya estaban guardados con la misma regla que se aplica
// al guardar (utils/texto.js) y llena nombreBusqueda para buscar sin tildes.
//
//   node scripts/ordenar-nombres.js                    → solo vista previa (no cambia nada)
//   node scripts/ordenar-nombres.js --aplicar          → aplica los cambios
//   node scripts/ordenar-nombres.js --empresa democo   → solo esa empresa (con o sin --aplicar)
//
// En producción se corre dentro del contenedor:
//   docker exec katupos node scripts/ordenar-nombres.js
const mongoose = require('mongoose');
const { ordenar, buscable } = require('../utils/texto');

// [modelo, campos a ordenar, tipo, ¿tiene nombreBusqueda?]
const OBJETIVOS = [
  ['Producto', ['nombre'], 'oracion', true],
  ['Categoria', ['nombre'], 'oracion', true],
  ['Cliente', ['nombre'], 'propio', true],
  ['Proveedor', ['nombre', 'contacto'], 'propio', true],
  ['Usuario', ['nombre'], 'propio', true],
  ['CuentaCliente', ['nombre'], 'propio', false],
  ['Empresa', ['nombre', 'razonSocial'], 'propio', false],
];

async function revisar({ aplicar = false, empresa = null, muestras = 15 } = {}) {
  ['Producto', 'Categoria', 'Cliente', 'Proveedor', 'Usuario', 'CuentaCliente', 'Empresa'].forEach(m => require(`../models/${m}`));
  let filtroEmpresa = null;
  if (empresa) {
    const e = await mongoose.model('Empresa').findOne({ slug: empresa }).select('_id').lean();
    if (!e) throw new Error(`No existe la empresa "${empresa}"`);
    filtroEmpresa = e._id;
  }
  const resumen = [];
  for (const [nombreModelo, campos, tipo, conBusqueda] of OBJETIVOS) {
    const M = mongoose.model(nombreModelo);
    const filtro = filtroEmpresa ? (nombreModelo === 'Empresa' ? { _id: filtroEmpresa } : M.schema.path('empresa') ? { empresa: filtroEmpresa } : null) : {};
    if (!filtro) continue; // CuentaCliente no pertenece a una empresa
    const proy = [...campos, ...(conBusqueda ? ['+nombreBusqueda'] : [])].join(' ');
    const ops = [], ejemplos = [];
    let cambiosNombre = 0;
    for await (const d of M.find(filtro).select(proy).lean().cursor()) {
      const set = {};
      for (const c of campos) {
        if (typeof d[c] !== 'string' || !d[c]) continue;
        const nuevo = ordenar(d[c], tipo);
        if (nuevo !== d[c]) { set[c] = nuevo; if (ejemplos.length < muestras) ejemplos.push(`${d[c]}  →  ${nuevo}`); }
      }
      if (Object.keys(set).length) cambiosNombre++;
      if (conBusqueda) {
        const nb = buscable(set.nombre ?? d.nombre);
        if (nb !== d.nombreBusqueda) set.nombreBusqueda = nb;
      }
      if (Object.keys(set).length) ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: set } } });
    }
    if (aplicar) for (let i = 0; i < ops.length; i += 500) await M.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    resumen.push({ modelo: nombreModelo, nombresCorregidos: cambiosNombre, registrosActualizados: ops.length, ejemplos });
  }
  return resumen;
}

module.exports = { revisar };

if (require.main === module) {
  (async () => {
    require('dotenv').config();
    const args = process.argv.slice(2);
    const aplicar = args.includes('--aplicar');
    const i = args.indexOf('--empresa'), empresa = i >= 0 ? args[i + 1] : null;
    if (!process.env.MONGO_URI && !process.env.DB_HOST) { console.error('Falta MONGO_URI o DB_HOST: este script trabaja sobre la base real.'); process.exit(1); }
    await require('../config/db')();
    const r = await revisar({ aplicar, empresa });
    console.log(`\n${aplicar ? 'CAMBIOS APLICADOS' : 'VISTA PREVIA (no se cambió nada; agrega --aplicar para guardar)'}${empresa ? ` · empresa ${empresa}` : ''}\n`);
    for (const x of r) {
      console.log(`■ ${x.modelo}: ${x.nombresCorregidos} nombres por corregir · ${x.registrosActualizados} registros a actualizar (incluye búsqueda sin tildes)`);
      x.ejemplos.forEach(e => console.log(`    ${e}`));
    }
    await mongoose.disconnect();
  })().catch(e => { console.error(e.message); process.exit(1); });
}
