const Cliente = require('../models/Cliente');
const CuentaCliente = require('../models/CuentaCliente');
const Venta = require('../models/Venta');
const MovimientoPuntos = require('../models/MovimientoPuntos');
const gamificacion = require('../utils/gamificacion');
const { manejar, ErrorApi } = require('../utils/contexto');

const rx = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const { filtroNombre } = require('../utils/texto');
const CAMPOS = ['nombre', 'tipoDocumento', 'documento', 'correo', 'telefono', 'cumple', 'aceptaDatos', 'activo'];

function tomar(req) {
  const d = Object.fromEntries(CAMPOS.filter(k => req.body[k] !== undefined).map(k => [k, req.body[k]]));
  if (d.tipoDocumento && !req.pais.tiposDocumento.some(t => t.codigo === d.tipoDocumento)) throw new ErrorApi('El tipo de documento no corresponde al país');
  // Autorización de marketing, aparte de la de datos personales
  if (req.body.marketing && typeof req.body.marketing === 'object') {
    const m = req.body.marketing;
    if ((m.whatsapp || m.correo) && !(req.body.aceptaDatos ?? true)) throw new ErrorApi('Para autorizar promociones el cliente debe aceptar el tratamiento de datos');
    d.marketing = { whatsapp: !!m.whatsapp, correo: !!m.correo, actualizado: new Date(), origen: req.usuario.rol === 'cajero' ? 'caja' : 'admin' };
  }
  // El cupo de fiado lo define solo administración
  if (req.body.cupo !== undefined && ['admin', 'supervisor', 'super'].includes(req.usuario.rol)) d.cupo = Math.max(0, Number(req.body.cupo) || 0);
  return d;
}

exports.listar = manejar(async req => {
  const { q, orden = 'nombre', pagina = 1 } = req.query;
  const f = { empresa: req.empresa._id, unidoA: null };   // las fichas unidas a otra no se listan
  if (q) f.$or = [...filtroNombre(q), { documento: new RegExp('^' + rx(q)) }, { telefono: new RegExp(rx(q)) }];
  const s = { nombre: { nombre: 1 }, puntos: { puntos: -1 }, compras: { totalComprado: -1 }, reciente: { ultimaCompra: -1 } }[orden] || { nombre: 1 };
  const [items, total] = await Promise.all([Cliente.find(f).sort(s).skip((Math.max(1, Number(pagina)) - 1) * 50).limit(50).lean(), Cliente.countDocuments(f)]);
  return { items: items.map(c => ({ ...c, nivel: gamificacion.nivelDe(req.empresa, c.xp).actual })), total };
});

// Fichas sin app con el mismo celular (últimos 10 dígitos, sin importar espacios o el +57)
async function duplicadosPorCelular(empresa, telefono, excepto) {
  const d = String(telefono || '').replace(/\D/g, '').slice(-10);
  if (d.length < 7) return [];
  const rxTel = new RegExp(d.split('').join('\\D*') + '\\D*$');
  const l = await Cliente.find({ empresa, _id: { $ne: excepto }, activo: true, cuenta: null, telefono: rxTel })
    .select('nombre documento telefono puntos compras createdAt').sort({ compras: -1 }).limit(3).lean();
  return l;
}

// Búsqueda de la caja: texto o QR de la app (KC-…)
exports.buscar = manejar(async req => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return [];
  if (/^KC-/i.test(q)) {
    const cuenta = await CuentaCliente.findOne({ codigo: q.toUpperCase(), pais: req.empresa.pais, estado: true }).lean();
    if (!cuenta) return [];
    const { clienteDeCuenta } = require('../utils/pedidos');
    const c = await clienteDeCuenta(req.empresa, cuenta);
    // Primera vez que muestra la app aquí: si ya era cliente con el mismo celular (ficha
    // sin app), la caja ofrece unirlas. Solo se sugiere: el cajero confirma en persona.
    const posiblesDuplicados = c.compras > 0 ? [] : await duplicadosPorCelular(req.empresa._id, cuenta.telefono, c._id);
    return [{ ...c, codigoApp: cuenta.codigo, posiblesDuplicados }];
  }
  return Cliente.find({ empresa: req.empresa._id, activo: true, $or: [...filtroNombre(q), { documento: new RegExp('^' + rx(q)) }, { telefono: new RegExp(rx(q)) }] }).sort({ ultimaCompra: -1 }).limit(12).lean();
});

exports.crear = manejar(async (req, res) => { const c = await Cliente.create({ ...tomar(req), empresa: req.empresa._id }); res.status(201); return c; });
exports.actualizar = manejar(async req => {
  const c = await Cliente.findOne({ _id: req.params.id, empresa: req.empresa._id });
  if (!c) throw new ErrorApi('Cliente no encontrado', 404);
  c.set(tomar(req));
  await c.save();
  return c;
});
// Enlaza la app del cliente con su ficha: presencial, leyendo el QR de la app
exports.vincularApp = manejar(async req => {
  const cuenta = await CuentaCliente.findOne({ codigo: String(req.body.codigo || '').toUpperCase(), pais: req.empresa.pais }).lean();
  if (!cuenta) throw new ErrorApi('El código de la app no es válido', 404);
  const otro = await Cliente.findOne({ empresa: req.empresa._id, cuenta: cuenta._id }).lean();
  if (otro && String(otro._id) !== req.params.id) {
    if (otro.compras > 0) throw new ErrorApi('Esa app ya está en otra ficha con compras: usa «Unir con otro cliente» para juntarlas', 409);
    await Cliente.updateOne({ _id: otro._id }, { $unset: { cuenta: 1 }, activo: false });
  }
  const c = await Cliente.findOneAndUpdate({ _id: req.params.id, empresa: req.empresa._id }, { cuenta: cuenta._id }, { new: true }).lean();
  if (!c) throw new ErrorApi('Cliente no encontrado', 404);
  return c;
});
exports.detalle = manejar(async req => {
  const c = await Cliente.findOne({ _id: req.params.id, empresa: req.empresa._id }).lean();
  if (!c) throw new ErrorApi('Cliente no encontrado', 404);
  const [ventas, puntos, estado, duplicados] = await Promise.all([
    Venta.find({ cliente: c._id }).select('numero fecha total estado origen giro puntosGanados').sort({ fecha: -1 }).limit(20).lean(),
    MovimientoPuntos.find({ cliente: c._id }).sort({ createdAt: -1 }).limit(20).lean(),
    gamificacion.estadoCliente(req.empresa, c),
    posiblesDuplicados(req.empresa._id, c),
  ]);
  return { cliente: c, ventas, puntos, juego: estado, duplicados };
});

// Otras fichas activas de la misma persona: mismo celular (últimos 10 dígitos) o mismo documento
async function posiblesDuplicados(empresa, c) {
  const d = String(c.telefono || '').replace(/\D/g, '').slice(-10), o = [];
  if (d.length >= 7) o.push({ telefono: new RegExp(d.split('').join('\\D*') + '\\D*$') });
  if (c.documento) o.push({ documento: c.documento });
  if (!o.length) return [];
  return Cliente.find({ empresa, _id: { $ne: c._id }, activo: true, $or: o }).select('nombre documento tipoDocumento telefono correo puntos compras deuda cuenta createdAt').limit(5).lean();
}

// Unir fichas duplicadas de la misma persona: la ficha :id se queda con todo lo de `otro`
// (compras, pedidos, puntos, fiado, misiones, conversaciones y la app) y `otro` queda
// inactiva con `unidoA`. Solo el administrador.
exports.unir = manejar(async req => {
  const otroId = String(req.body.otro || '');
  if (!/^[a-f0-9]{24}$/.test(otroId) || otroId === req.params.id) throw new ErrorApi('Elige otro cliente para unir');
  const [a, b] = await Promise.all([req.params.id, otroId].map(id => Cliente.findOne({ _id: id, empresa: req.empresa._id, activo: true }).lean()));
  if (!a || !b) throw new ErrorApi('Cliente no encontrado', 404);
  if (a.cuenta && b.cuenta && String(a.cuenta) !== String(b.cuenta)) throw new ErrorApi('Las dos fichas tienen apps distintas: no son la misma persona', 409);
  if (a.documento && b.documento && a.documento !== b.documento) throw new ErrorApi('Las dos fichas tienen documentos distintos: no son la misma persona', 409);

  // 1) Liberar lo único (documento y app) de la ficha que se va
  await Cliente.updateOne({ _id: b._id }, { $set: { activo: false, unidoA: a._id, documento: '' }, $unset: { cuenta: 1 } });

  // 2) La ficha que queda suma saldos e historial y completa sus datos vacíos
  const insignias = [...(a.insignias || [])];
  (b.insignias || []).forEach(i => { if (!insignias.some(x => x.codigo === i.codigo)) insignias.push(i); });
  const tardia = (a.racha?.ultimaSemana || '') >= (b.racha?.ultimaSemana || '') ? a.racha : b.racha;
  const set = {
    puntos: (a.puntos || 0) + (b.puntos || 0), xp: (a.xp || 0) + (b.xp || 0), compras: (a.compras || 0) + (b.compras || 0),
    totalComprado: (a.totalComprado || 0) + (b.totalComprado || 0), deuda: (a.deuda || 0) + (b.deuda || 0), cupo: Math.max(a.cupo || 0, b.cupo || 0),
    insignias, racha: { semanas: tardia?.semanas || 0, mejor: Math.max(a.racha?.mejor || 0, b.racha?.mejor || 0), ultimaSemana: tardia?.ultimaSemana || '' },
    aceptaDatos: !!(a.aceptaDatos || b.aceptaDatos),
  };
  const ult = [a.ultimaCompra, b.ultimaCompra].filter(Boolean).map(d => new Date(d)).sort((x, y) => y - x)[0];
  if (ult) set.ultimaCompra = ult;
  ['correo', 'telefono', 'cumple'].forEach(k => { if (!a[k] && b[k]) set[k] = b[k]; });
  if (!a.documento && b.documento) Object.assign(set, { documento: b.documento, tipoDocumento: b.tipoDocumento });
  if (!a.cuenta && b.cuenta) set.cuenta = b.cuenta;
  if (!a.marketing?.actualizado && b.marketing?.actualizado) set.marketing = b.marketing;
  const queda = await Cliente.findOneAndUpdate({ _id: a._id }, { $set: set }, { new: true, runValidators: true }).lean();

  // 3) Mover el historial a la ficha que queda
  const M = n => require('../models/' + n);
  const mover = { cliente: a._id };
  await Promise.all(['Venta', 'Pedido', 'MovimientoPuntos', 'MovimientoCartera', 'Conversacion'].map(n => M(n).updateMany({ empresa: req.empresa._id, cliente: b._id }, mover)));
  // Envíos de campañas: uno por campaña y cliente
  const camp = await M('EnvioCampana').distinct('campana', { cliente: a._id });
  await M('EnvioCampana').updateMany({ cliente: b._id, campana: { $nin: camp } }, mover);
  // Misiones: si las dos avanzaron la misma, queda el mayor avance
  for (const p of await M('ProgresoMision').find({ cliente: b._id }).lean()) {
    const q = await M('ProgresoMision').findOne({ cliente: a._id, mision: p.mision, ciclo: p.ciclo }).lean();
    if (!q) await M('ProgresoMision').updateOne({ _id: p._id }, mover);
    else {
      await M('ProgresoMision').updateOne({ _id: q._id }, { avance: Math.max(q.avance || 0, p.avance || 0), completada: !!(q.completada || p.completada), ...(!q.completada && p.completada && { completadaEn: p.completadaEn }) });
      await M('ProgresoMision').deleteOne({ _id: p._id });
    }
  }
  return queda;
});
exports.ajustarPuntos = manejar(async req => {
  const n = Math.trunc(Number(req.body.puntos));
  if (!n || !String(req.body.motivo || '').trim()) throw new ErrorApi('Puntos y motivo son obligatorios');
  const c = await Cliente.findOne({ _id: req.params.id, empresa: req.empresa._id }).lean();
  if (!c) throw new ErrorApi('Cliente no encontrado', 404);
  if (c.puntos + n < 0) throw new ErrorApi('El cliente no tiene tantos puntos');
  await gamificacion.sumarPuntos({ empresa: req.empresa._id, cliente: c._id, puntos: n, tipo: 'ajuste', detalle: String(req.body.motivo).trim() });
  return { puntos: c.puntos + n };
});
