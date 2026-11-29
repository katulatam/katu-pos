// ── Promociones: protección del margen y resultados ──────────────────────────
const mongoose = require('mongoose');
const Producto = require('../models/Producto');
const Venta = require('../models/Venta');
const Motor = require('../../frontend/assets/js/motor');
const { ErrorApi, rangoUtc } = require('./contexto');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

// Precio por unidad que paga el cliente con la promoción (para compararlo con el costo)
function precioConPromo(p, precio) {
  if (p.tipo === 'porcentaje') return precio * (1 - Math.min(100, Math.max(0, Number(p.valor) || 0)) / 100);
  if (p.tipo === 'precio') return Math.min(precio, Number(p.valor) || 0);
  if (p.tipo === 'nxm' && Number(p.lleva) > 0) return precio * Number(p.paga) / Number(p.lleva);
  return precio;
}

// Antes de guardar: cuántos productos toca y cuáles quedarían por debajo de su costo
async function revisar(empresa, promo) {
  const prods = await Producto.find({ empresa: empresa._id, activo: true }).select('nombre precio costo categoria').lean();
  const p = { ...promo, activo: true };
  const tocados = prods.filter(x => Motor.promoAplica(p, { producto: x._id, categoria: x.categoria }));
  const bajoCosto = tocados.map(x => ({ nombre: x.nombre, precio: x.precio, precioPromo: r2(precioConPromo(p, x.precio)), costo: x.costo || 0 }))
    .filter(x => x.costo > 0 && x.precioPromo < x.costo)
    .sort((a, b) => (a.precioPromo - a.costo) - (b.precioPromo - b.costo));
  const sinCosto = tocados.filter(x => !(x.costo > 0)).length;
  return { productos: tocados.length, bajoCosto: bajoCosto.slice(0, 50), totalBajoCosto: bajoCosto.length, sinCosto };
}

// Resultados de una promoción en un periodo (por defecto, los últimos 30 días)
async function resultados(empresa, promo, { desde, hasta } = {}) {
  const { DateTime } = require('luxon');
  const hoy = DateTime.now().setZone(empresa.zonaHoraria || 'UTC');
  const d = desde || hoy.minus({ days: 29 }).toISODate(), h = hasta || hoy.toISODate();
  const fecha = rangoUtc(empresa, d, h);
  const oid = new mongoose.Types.ObjectId(String(promo._id));
  // Las ventas anteriores a guardar el id de la promoción se reconocen por su nombre
  const deEsta = { $or: [{ 'items.promocionId': oid }, { 'items.promocionId': null, 'items.promocion': promo.nombre }] };
  const filas = await Venta.aggregate([
    { $match: { empresa: empresa._id, estado: { $ne: 'anulada' }, fecha, ...deEsta } },
    { $unwind: '$items' },
    { $match: deEsta },
    { $group: {
      _id: { $dateToString: { format: '%Y-%m-%d', date: '$fecha', timezone: empresa.zonaHoraria || 'UTC' } },
      ventas: { $addToSet: '$_id' }, unidades: { $sum: '$items.cantidad' }, total: { $sum: '$items.total' },
      descuento: { $sum: { $ifNull: ['$items.descuentoPromo', '$items.descuento'] } }, costo: { $sum: { $ifNull: ['$items.costo', 0] } },
      base: { $sum: { $ifNull: ['$items.base', '$items.total'] } },
    } },
    { $sort: { _id: 1 } },
  ]);
  const t = filas.reduce((a, x) => ({ tiquetes: a.tiquetes + x.ventas.length, unidades: a.unidades + x.unidades, total: a.total + x.total, descuento: a.descuento + x.descuento, costo: a.costo + x.costo, base: a.base + x.base }), { tiquetes: 0, unidades: 0, total: 0, descuento: 0, costo: 0, base: 0 });
  return {
    desde: d, hasta: h,
    resumen: { tiquetes: t.tiquetes, unidades: r2(t.unidades), total: t.total, descuento: t.descuento, utilidad: r2(t.base - t.costo), conCosto: t.costo > 0,
      descuentoPct: t.total + t.descuento > 0 ? r2(t.descuento * 100 / (t.total + t.descuento)) : 0 },
    porDia: filas.map(x => ({ dia: x._id, tiquetes: x.ventas.length, unidades: r2(x.unidades), total: x.total, descuento: x.descuento })),
  };
}

// Promociones vigentes ahora mismo (para el visor del cliente y la tienda en línea)
function vigentes(promos, empresa) {
  const ahora = Motor.ahoraEnZona(empresa.zonaHoraria);
  return promos.filter(p => Motor.promoVigente(p, ahora));
}

module.exports = { revisar, resultados, vigentes, precioConPromo };
