process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'prueba';
process.env.MODO_DEMO = 'true';
process.env.KATU_ADMIN_PASSWORD = 'SuperPrueba1';
process.env.ALANUBE_TOKEN = 'token-prueba';
process.env.PUBLIC_URL = 'https://app.katupos.test'; // las pruebas no dependen del .env local
['MONGO_URI', 'DB_HOST', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'OPENROUTER_API_KEY', 'SENDGRID_API_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'DOMINIO_BASE'].forEach(k => { process.env[k] = ''; }); // nunca servicios reales en pruebas

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { firmar } = require('../middleware/firmaDispositivo');
const M = n => require(`../models/${n}`);

let mongo, servidor, base, proveedor, recibidos = [], falla = null;
const tk = {};
async function api(quien, metodo, ruta, body, extra = {}) {
  const r = await fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...(tk[quien] && { Authorization: 'Bearer ' + tk[quien] }), ...extra }, ...(body && { body: JSON.stringify(body) }) });
  return { s: r.status, ...(await r.json()) };
}
const ok = r => { assert.ok(r.success, `esperaba éxito: ${r.s} ${r.error}`); return r.data; };
const no = (r, s) => { assert.equal(r.success, false); if (s) assert.equal(r.s, s, r.error); return r; };
const uuid = () => crypto.randomUUID();
const ctx = {};

test.before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('katu_pos_test'));
  // Proveedor de facturación simulado
  proveedor = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      const body = b ? JSON.parse(b) : null;
      recibidos.push({ m: req.method, u: req.url, body, llave: req.headers['idempotency-key'], auth: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      if (falla) { const f = falla; falla = null; res.statusCode = f.s; return res.end(JSON.stringify(f.b)); }
      if (req.method === 'GET' && req.url.startsWith('/invoices/')) return res.end(JSON.stringify({ invoice: { id: req.url.split('/')[2], number: 100, prefix: 'KP', cufe: 'cufe-x', date: '2026-11-25', legalStatus: 'ACCEPTED' } }));
      if (req.url === '/invoices') return res.end(JSON.stringify({ invoice: { id: 'inv-' + body.number, fullNumber: 'KP' + body.number, cufe: 'cufe-' + body.number, status: 'SENT', legalStatus: 'ACCEPTED' } }));
      if (req.url === '/credit-notes') return res.end(JSON.stringify({ creditNote: { id: 'nc-' + body.number, fullNumber: 'NC' + body.number, cude: 'x', legalStatus: 'ACCEPTED' } }));
      res.end('{}');
    });
  });
  await new Promise(r => proveedor.listen(0, r));
  process.env.ALANUBE_API_URL = `http://127.0.0.1:${proveedor.address().port}`;

  const { app } = require('../server');
  await require('../config/inicializar')();
  // Nequi (KatuPay) está pendiente en producción; las pruebas del flujo QR lo activan aquí
  await M('Pais').updateOne({ codigo: 'CO', 'mediosPago.codigo': 'qr_nequi' }, { $set: { 'mediosPago.$.estado': 'activo' } });
  await require('../seeds/demo.seed').sembrarDemo();
  await Promise.all(Object.values(mongoose.models).map(m => m.init()));
  servidor = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${servidor.address().port}/api/v1`;
  for (const [k, c] of [['admin', 'admin@orbita.demo'], ['caja', 'caja@orbita.demo'], ['sup', 'super@orbita.demo'], ['domi', 'domi@orbita.demo'], ['mx', 'admin@nova.demo'], ['mxcaja', 'caja@nova.demo']]) {
    tk[k] = ok(await api('', 'POST', '/auth/login', { correo: c, password: 'Demo2026*' })).token;
  }
  tk.super = ok(await api('', 'POST', '/auth/login', { correo: 'katu@katulatam.com', password: 'SuperPrueba1' })).token;
  for (const [k, u] of [['co', 'caja'], ['mx', 'mxcaja']]) {
    const cajas = ok(await api(u, 'GET', '/pos/cajas'));
    const turno = ok(await api(u, 'POST', '/turnos', { caja: cajas[0]._id, base: k === 'co' ? 100000 : 500 }));
    ctx[k] = ok(await api(u, 'GET', '/pos/arranque/' + cajas[0]._id));
    ctx[k].t = turno._id;
    ctx[k].p = n => ctx[k].productos.find(p => p.nombre.startsWith(n));
  }
});
test.after(async () => {
  await new Promise(r => setTimeout(r, 300));
  servidor.close(); servidor.closeAllConnections(); proveedor.close();
  await mongoose.disconnect(); await mongo.stop();
});

const vender = (k, u, items, pagos, extra = {}) => api(u, 'POST', '/pos/ventas', { uuid: uuid(), turno: ctx[k].t, items, pagos, ...extra });

test('país: Colombia sin decimales, México con 2, cada uno con sus impuestos y medios', async () => {
  assert.equal(ctx.co.pais.decimales, 0); assert.equal(ctx.mx.pais.decimales, 2);
  assert.ok(ctx.co.medios.some(m => m.codigo === 'qr_nequi')); assert.ok(!ctx.mx.medios.some(m => m.codigo === 'qr_nequi'));
  assert.equal(ctx.co.p('Gaseosa').impuestoPct, 19); assert.equal(ctx.mx.p('Gaseosa').impuestoPct, 16);
  assert.equal(ctx.mx.empresa.zonaHoraria, 'America/Mexico_City');
  assert.equal(ctx.co.pais.facturacion.disponible, true); assert.equal(ctx.mx.pais.facturacion.disponible, false);
});

test('venta por peso en México conserva centavos y moneda', async () => {
  const b = ctx.mx.p('Aguacate'); // 49.00/kg
  const v = ok(await vender('mx', 'mxcaja', [{ producto: b._id, cantidad: 0.333 }, { producto: ctx.mx.p('Gaseosa')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 30.69 }])).venta; // 49*.333=16.32 −10% = 14.69; +16
  assert.equal(v.total, 30.69); assert.equal(v.moneda, 'MXN'); assert.equal(v.documento.estado, 'no_aplica');
});

test('venta: el servidor manda el precio, exige cuadre y calcula el cambio', async () => {
  const g = ctx.co.p('Gaseosa');
  no(await vender('co', 'caja', [{ producto: g._id, cantidad: 2, precioUnitario: 1 }], [{ medio: 'efectivo', monto: 2 }]), 409);
  const r = ok(await vender('co', 'caja', [{ producto: g._id, cantidad: 2 }], [{ medio: 'efectivo', monto: 6400, recibido: 10000 }]));
  assert.equal(r.venta.pagos[0].cambio, 3600);
  no(await vender('co', 'caja', [{ producto: g._id, cantidad: 1.5 }], [{ medio: 'efectivo', monto: 4800 }]), 400);
  no(await vender('co', 'caja', [{ producto: g._id, cantidad: -1 }], [{ medio: 'efectivo', monto: 0 }]), 400);
});

test('venta: idempotente aun con envíos simultáneos', async () => {
  const id = uuid(), g = ctx.co.p('Pasta');
  const antes = await M('Existencia').findOne({ producto: g._id }).lean();
  const body = { uuid: id, turno: ctx.co.t, items: [{ producto: g._id, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 3900 }] };
  const rs = await Promise.all(Array.from({ length: 6 }, () => api('caja', 'POST', '/pos/ventas', body)));
  rs.forEach(ok);
  assert.equal(new Set(rs.map(r => r.data.venta._id)).size, 1);
  assert.equal(await M('Venta').countDocuments({ uuid: id }), 1);
  assert.equal((await M('Existencia').findOne({ producto: g._id }).lean()).cantidad, antes.cantidad - 1);
});

test('inventario: sin stock negativo, 10 cajas no venden más de lo que hay', async () => {
  const p = ctx.co.p('Detergente');
  await M('Existencia').updateOne({ producto: p._id }, { cantidad: 3, reservado: 0 });
  ok(await api('admin', 'PUT', '/configuracion', { pos: { permitirStockNegativo: false } }));
  const rs = await Promise.all(Array.from({ length: 10 }, () => vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'efectivo', monto: 12900 }])));
  assert.equal(rs.filter(r => r.success).length, 3);
  assert.equal((await M('Existencia').findOne({ producto: p._id }).lean()).cantidad, 0);
  ok(await api('admin', 'PUT', '/configuracion', { pos: { permitirStockNegativo: true } }));
});

test('descuento: por encima del tope el cajero necesita PIN', async () => {
  const p = ctx.co.p('Arroz');
  const body = { descuentoGlobal: 1000 };
  assert.equal(no(await vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'datafono', monto: 3900 }], body), 403).codigo, 'REQUIERE_AUTORIZACION');
  const aut = ok(await api('caja', 'POST', '/auth/autorizar-pin', { pin: '1234' }));
  ok(await vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'datafono', monto: 3900 }], { ...body, autorizacion: aut.token }));
  no(await api('caja', 'POST', '/auth/autorizar-pin', { pin: '0000' }), 403);
});

test('QR: la venta exige un cobro aprobado, por el valor exacto y de un solo uso', async () => {
  const p = ctx.co.p('Café');
  const c = ok(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'qr_nequi', monto: 13500 }));
  assert.ok(c.qrBase64.startsWith('data:image/png'));
  const v = () => vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'qr_nequi', monto: 13500, cobro: c._id }]);
  no(await v(), 409);
  await M('Cobro').collection.updateOne({ _id: new mongoose.Types.ObjectId(String(c._id)) }, { $set: { createdAt: new Date(Date.now() - 10000) } });
  assert.equal(ok(await api('caja', 'GET', '/cobros/' + c._id)).estado, 'aprobado');
  ok(await v());
  no(await v(), 409);
  no(await api('mxcaja', 'GET', '/cobros/' + c._id), 404);
});

test('autopago: canal kiosco, solo pagos confirmados y origen kiosco', async () => {
  const k = ok(await api('sup', 'GET', '/pos/cajas')).find(c => c.tipo === 'autopago');
  assert.ok(k, 'el demo trae un kiosco de autopago');
  const turno = ok(await api('sup', 'POST', '/turnos', { caja: k._id, base: 0 }));
  const d = ok(await api('sup', 'GET', '/pos/arranque/' + k._id));
  assert.equal(d.caja.tipo, 'autopago');
  assert.ok(d.medios.some(m => m.tipo === 'qr') && !d.medios.some(m => m.tipo === 'fiado'));
  const p = ctx.co.p('Café'), items = [{ producto: p._id, cantidad: 1 }];
  const vk = (pagos, extra = {}) => api('sup', 'POST', '/pos/ventas', { uuid: uuid(), turno: turno._id, items, pagos, ...extra });
  // Efectivo "a mano" no vale: nadie lo recibió
  assert.equal(no(await vk([{ medio: 'efectivo', monto: 13500 }]), 400).codigo, 'PAGO_NO_CONFIRMADO');
  no(await vk([{ medio: 'efectivo', monto: 13500 }], { offline: true }), 400);
  no(await api('sup', 'POST', '/pos/ventas', { uuid: uuid(), turno: turno._id, items: [{ ...items[0], descuentoManual: 1000 }], pagos: [{ medio: 'qr_nequi', monto: 12500, cobro: String(new mongoose.Types.ObjectId()) }] }), 400);
  // QR aprobado → venta con origen kiosco
  const c = ok(await api('sup', 'POST', '/cobros', { caja: k._id, medio: 'qr_nequi', monto: 13500 }));
  await M('Cobro').collection.updateOne({ _id: new mongoose.Types.ObjectId(String(c._id)) }, { $set: { createdAt: new Date(Date.now() - 10000) } });
  assert.equal(ok(await api('sup', 'GET', '/cobros/' + c._id)).estado, 'aprobado');
  const v = ok(await vk([{ medio: 'qr_nequi', monto: 13500, cobro: c._id }])).venta;
  assert.equal(v.origen, 'kiosco');
});

test('fiado: respeta el cupo aun en paralelo, y el abono baja la deuda', async () => {
  const cli = (ok(await api('caja', 'GET', '/clientes/buscar?q=1010101010')))[0];
  assert.equal(cli.nombre, 'Valentina Rojas');
  const p = ctx.co.p('Vino'); // 42.000, cupo 100.000
  const rs = await Promise.all(Array.from({ length: 4 }, () => vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'fiado', monto: 42000 }], { cliente: cli._id })));
  assert.equal(rs.filter(r => r.success).length, 2);
  no(await api('caja', 'POST', `/cartera/${cli._id}/abonos`, { monto: 999999, turno: ctx.co.t }), 409);
  assert.equal(ok(await api('caja', 'POST', `/cartera/${cli._id}/abonos`, { monto: 34000, turno: ctx.co.t })).deuda, 50000);
});

test('gamificación: puntos, misión, ruleta de un solo giro y redención', async () => {
  const cli = (ok(await api('caja', 'GET', '/clientes/buscar?q=2020202020')))[0];
  await M('Cliente').updateOne({ _id: cli._id }, { puntos: 500, xp: 0 });
  const p = ctx.co.p('Vino');
  const r = ok(await vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'datafono', monto: 42000 }], { cliente: cli._id }));
  assert.equal(r.premio.ganados, 42); assert.equal(r.premio.giro, true);
  ok(await api('caja', 'POST', `/pos/ventas/${r.venta._id}/girar`));
  no(await api('caja', 'POST', `/pos/ventas/${r.venta._id}/girar`), 409);
  // 100 puntos × $10 = $1.000
  const r2 = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 3900 }], { cliente: cli._id, puntosRedimir: 100 }));
  assert.equal(r2.venta.puntosRedimidos, 100);
  no(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 900 }], { cliente: cli._id, puntosRedimir: 400 }), 400);
});

test('sin conexión: respeta lo cobrado, lo marca y no acepta QR', async () => {
  const p = ctx.co.p('Arroz');
  const r = ok(await vender('co', 'caja', [{ producto: p._id, cantidad: 2, precioUnitario: 4800, descuento: 100 }], [{ medio: 'efectivo', monto: 9500 }], { offline: true, fecha: new Date(Date.now() - 3600000) }));
  assert.equal(r.venta.total, 9500); assert.equal(r.venta.diferenciaPrecio, true); assert.equal(r.venta.offline, true);
  no(await vender('co', 'caja', [{ producto: p._id, cantidad: 1, precioUnitario: 4900 }], [{ medio: 'qr_nequi', monto: 4900, cobro: String(new mongoose.Types.ObjectId()) }], { offline: true }), 400);
});

test('facturación: emite con resolución propia, reintenta con la misma llave y hace nota crédito', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' });
  const H = { 'x-empresa': String(e._id) };
  await M('Empresa').updateOne({ _id: e._id }, { 'facturacion.empresaProveedorId': 'emp-1', 'facturacion.idFiscal': '900' });
  no(await api('admin', 'PUT', '/facturacion/activar', { activa: true }), 403);
  ok(await api('super', 'PUT', '/facturacion/activar', { activa: true }, H));
  ok(await api('admin', 'PUT', '/facturacion/resolucion', { resolucion: { numero: '18760', prefijo: 'KP', desde: 100, hasta: 200, fechaInicio: '2026-01-01', fechaFin: '2027-12-31', claveTecnica: 'abc' }, siguienteNumero: 120 }));
  no(await api('admin', 'PUT', '/facturacion/resolucion', { resolucion: { numero: '18760', prefijo: 'KP', desde: 100, hasta: 200, fechaInicio: '2026-01-01', fechaFin: '2027-12-31' }, siguienteNumero: 110 }), 409);
  const espera = async (id, f) => { for (let i = 0; i < 40; i++) { const v = await M('Venta').findById(id).lean(); if (f(v)) return v; await new Promise(r => setTimeout(r, 50)); } assert.fail('tiempo'); };

  recibidos = [];
  const v = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Banano')._id, cantidad: 1.255 }, { producto: ctx.co.p('Gaseosa')._id, cantidad: 3 }], [{ medio: 'efectivo', monto: 13200, recibido: 20000 }], { adquiriente: { tipoDocumento: '31', documento: '900559088', nombre: 'Empresa Cliente SAS', correo: 'a@b.co' } })).venta;
  const f = await espera(v._id, x => x.documento.estado === 'aceptada');
  assert.equal(f.documento.numero, 'KP120');
  const inv = recibidos.find(r => r.u === '/invoices').body;
  assert.equal(inv.customer.dv, '2'); assert.equal(inv.items[0].unitCode, 'KGM'); assert.equal(inv.items[0].quantity, 1.255); assert.equal(inv.items[0].taxes, undefined);
  assert.equal(inv.items[1].taxes[0].taxCode, '01'); assert.equal(inv.totalAmounts.payableTotal, f.total);
  assert.equal(inv.resolution.technicalKey, 'abc');

  // Falla temporal: conserva número y llave
  falla = { s: 500, b: { message: 'caído' } };
  const v2 = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 4900 }])).venta;
  const e2 = await espera(v2._id, x => x.documento.estado === 'error');
  assert.equal(e2.documento.numeroReservado, 121);
  assert.ok(!/alanube|alegra/i.test(e2.documento.error));
  await M('Venta').updateOne({ _id: v2._id }, { 'documento.ultimoIntento': null });
  recibidos = [];
  ok(await api('admin', 'POST', `/ventas/${v2._id}/reintentar-documento`));
  assert.equal((await M('Venta').findById(v2._id).lean()).documento.numero, 'KP121');
  assert.equal(recibidos[0].llave, e2.documento.llave);

  // Devolución parcial por peso → nota crédito
  recibidos = [];
  const d = ok(await api('admin', 'POST', `/ventas/${v._id}/devolver`, { motivo: 'Maduro', items: [{ item: f.items[0]._id, cantidad: 0.255 }] }));
  for (let i = 0; i < 40 && !(await M('Devolucion').findById(d._id).lean()).documento.numero; i++) await new Promise(r => setTimeout(r, 50));
  const dn = (await M('Devolucion').findById(d._id).lean()).documento;
  assert.deepEqual([dn.numero, dn.estado, dn.codigoUnico], ['NC1', 'aceptada', 'x']);
  const nc = recibidos.find(r => r.u === '/credit-notes').body;
  assert.equal(nc.associatedDocuments[0].uuid, 'cufe-x'); assert.equal(nc.totalAmounts.payableTotal, d.monto);

  // Secretos nunca salen
  const cfg = JSON.stringify([await api('caja', 'GET', '/configuracion'), await api('admin', 'GET', '/facturacion')]);
  assert.ok(!cfg.includes('abc"') && !cfg.includes('token-prueba') && !cfg.includes('webhookSecreto'));
  no(await api('', 'POST', `/facturacion/webhook/${e._id}`, { invoice: { id: 'x' } }), 401);
});

test('kiosco de efectivo: firma HMAC, anti-repetición e idempotencia por billete', async () => {
  const d = ok(await api('admin', 'POST', '/dispositivos', { nombre: 'Kiosco', tipo: 'kiosco_efectivo', caja: ctx.co.caja._id }));
  const raiz = base.replace('/api/v1', '');
  const firmada = async (metodo, ruta, body, { nonce = crypto.randomBytes(16).toString('hex'), secret = d.secret } = {}) => {
    const cuerpo = body ? JSON.stringify(body) : '', timestamp = String(Math.floor(Date.now() / 1000));
    const r = await fetch(raiz + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', 'X-Device-Id': d.deviceId, 'X-Timestamp': timestamp, 'X-Nonce': nonce, 'X-Signature': firmar(secret, { timestamp, nonce, metodo, ruta, cuerpo }) }, ...(body && { body: cuerpo }) });
    return { s: r.status, ...(await r.json()) };
  };
  const c = ok(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'efectivo', monto: 13500 }));
  no(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'efectivo', monto: 500 }), 409);
  no(await firmada('GET', '/dispositivo/v1/kiosco/pendiente', null, { secret: 'ff'.repeat(32) }), 401);
  const n = crypto.randomBytes(16).toString('hex');
  assert.equal(ok(await firmada('GET', '/dispositivo/v1/kiosco/pendiente', null, { nonce: n })).monto, 13500);
  no(await firmada('GET', '/dispositivo/v1/kiosco/pendiente', null, { nonce: n }), 401);
  no(await firmada('GET', '/dispositivo/v1/terminal/pendiente'), 401);
  const ruta = `/dispositivo/v1/kiosco/cobros/${c._id}/dinero`;
  ok(await firmada('POST', ruta, { txId: 'T1', tipo: 'billete', denominacion: 10000 }));
  assert.equal(ok(await firmada('POST', ruta, { txId: 'T1', tipo: 'billete', denominacion: 10000 })).recibido, 10000);
  no(await api('caja', 'POST', `/cobros/${c._id}/cancelar`), 409);
  const f = ok(await firmada('POST', ruta, { txId: 'T2', tipo: 'billete', denominacion: 5000 }));
  assert.deepEqual([f.estado, f.cambio], ['aprobado', 1500]);
  const v = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Café')._id, cantidad: 1 }], [{ medio: 'efectivo', monto: 13500, cobro: c._id }])).venta;
  assert.equal(v.pagos[0].cambio, 1500);
});

test('domicilio: geocerca, peso real, pago, PIN, reserva, venta y liquidación', async () => {
  const cerca = { lat: 4.6520, lng: -74.0628 }, lejos = { lat: 4.80, lng: -74.0628 };
  assert.equal(ok(await api('', 'POST', '/tienda/t/orbita/cotizar', { ...lejos, total: 1 })).cubre, false);
  assert.equal(ok(await api('', 'POST', '/tienda/t/orbita/cotizar', { ...cerca, total: 10000 })).tarifa, 3000);
  assert.equal(ok(await api('', 'POST', '/tienda/t/orbita/cotizar', { ...cerca, total: 80000 })).tarifa, 0);
  const reg = ok(await api('', 'POST', '/tienda/cuenta/registro', { pais: 'CO', nombre: 'pepe pérez', telefono: '301 555 7788', tipoDocumento: ctx.co.pais.tiposDocumento[0].codigo, documento: '79555777', correo: 'pepe@correo.co', password: 'clave1234', aceptaDatos: true }));
  tk.cli = reg.token;
  no(await api('cli', 'GET', '/ventas'), 401);
  no(await api('caja', 'GET', '/tienda/cuenta/yo'), 401);
  const tomate = ctx.co.p('Tomate'), leche = ctx.co.p('Leche');
  const pedido = (entrega, medioPago) => api('cli', 'POST', '/tienda/t/orbita/pedidos', { uuid: uuid(), contacto: {}, entrega: { direccion: 'Calle 1', ...entrega }, medioPago, items: [{ producto: tomate._id, cantidad: 1 }, { producto: leche._id, cantidad: 2 }] });
  assert.equal(no(await pedido(lejos, 'efectivo'), 409).codigo, 'FUERA_COBERTURA');
  const exAntes = await M('Existencia').findOne({ producto: leche._id }).lean();
  const p = ok(await pedido(cerca, 'efectivo'));
  assert.equal(p.total, 4320 + 9200 + 3000); // tomate con −10%
  assert.equal((await M('Existencia').findOne({ producto: leche._id }).lean()).reservado, exAntes.reservado + 2);
  const id = p._id, est = (estado, x = {}) => api('admin', 'PUT', `/pedidos/${id}/estado`, { estado, ...x });
  no(await est('listo'), 409);
  ok(await est('preparando'));
  assert.equal(no(await est('listo'), 409).codigo, 'POR_PESAR');
  const det = ok(await api('admin', 'GET', '/pedidos/' + id));
  assert.equal(det.pin, undefined);
  const al = ok(await api('admin', 'PUT', `/pedidos/${id}/alistar`, { items: [{ item: det.items[0]._id, cantidad: 1.15 }] }));
  assert.equal(al.total, 4968 + 9200 + 3000);
  ok(await est('listo'));
  const ini = ok(await api('domi', 'GET', '/domiciliario/inicio'));
  assert.equal(ini.libres[0].contacto, undefined);
  ok(await api('domi', 'POST', `/domiciliario/pedidos/${id}/tomar`));
  no(await api('domi', 'POST', `/domiciliario/pedidos/${id}/tomar`), 409);
  ok(await api('domi', 'POST', `/domiciliario/pedidos/${id}/salir`));
  ok(await api('domi', 'POST', '/domiciliario/ubicacion', cerca));
  const seg = ok(await api('', 'GET', '/publico/seguimiento/' + p.seguimiento));
  assert.ok(seg.pin && seg.domiciliario.ubicacion);
  no(await api('domi', 'POST', `/domiciliario/pedidos/${id}/entregar`, { pin: seg.pin === '1111' ? '2222' : '1111' }), 403);
  ok(await api('domi', 'POST', `/domiciliario/pedidos/${id}/entregar`, { pin: seg.pin }));
  const ex = await M('Existencia').findOne({ producto: leche._id }).lean();
  assert.deepEqual([ex.cantidad, ex.reservado], [exAntes.cantidad - 2, exAntes.reservado]);
  const v = await M('Venta').findOne({ pedido: id }).lean();
  assert.deepEqual([v.total, v.domicilio, v.origen], [17168, 3000, 'domicilio']);
  assert.equal((await M('Usuario').findOne({ correo: 'domi@orbita.demo' }).lean()).ubicacion?.lat, undefined);
  assert.equal(ok(await api('caja', 'GET', '/pedidos/por-liquidar'))[0].total, 17168);
  const dom = await M('Usuario').findOne({ correo: 'domi@orbita.demo' }).lean();
  assert.equal(ok(await api('caja', 'POST', '/pedidos/liquidar', { domiciliario: dom._id, turno: ctx.co.t })).total, 17168);
  no(await api('caja', 'POST', '/pedidos/liquidar', { domiciliario: dom._id, turno: ctx.co.t }), 409);
  ok(await api('', 'POST', `/publico/seguimiento/${p.seguimiento}/calificar`, { estrellas: 5 }));

  // QR con producto por peso: solo se paga después de pesar
  const q = ok(await pedido(cerca, 'qr_nequi'));
  no(await api('', 'POST', `/publico/seguimiento/${q.seguimiento}/pagar`), 409);
  const dq = ok(await api('admin', 'GET', '/pedidos/' + q._id));
  ok(await api('admin', 'PUT', `/pedidos/${q._id}/estado`, { estado: 'preparando' }));
  ok(await api('admin', 'PUT', `/pedidos/${q._id}/alistar`, { items: [{ item: dq.items[0]._id, cantidad: 0.9 }] }));
  const cobro = ok(await api('', 'POST', `/publico/seguimiento/${q.seguimiento}/pagar`));
  assert.equal(ok(await api('', 'POST', `/publico/seguimiento/${q.seguimiento}/pagar`))._id, cobro._id);
  ok(await api('admin', 'PUT', `/pedidos/${q._id}/estado`, { estado: 'cancelado', motivo: 'Prueba' }));
  assert.equal((await M('Existencia').findOne({ producto: leche._id }).lean()).reservado, exAntes.reservado);
});

test('turno: arqueo ciego para el cajero y cuadre exacto', async () => {
  const r = ok(await api('caja', 'GET', `/turnos/${ctx.co.t}/resumen`));
  assert.equal(r.ciego, true); assert.equal(r.esperado, undefined);
  const s = ok(await api('sup', 'GET', `/turnos/${ctx.co.t}/resumen`));
  const ventas = await M('Venta').find({ turno: ctx.co.t }).lean();
  const ef = ventas.flatMap(v => v.pagos).filter(p => p.medio === 'efectivo').reduce((a, p) => a + p.monto, 0);
  const dev = (await M('Devolucion').find({ turno: ctx.co.t, medio: 'efectivo' }).lean()).reduce((a, d) => a + d.monto, 0);
  assert.equal(s.esperado.efectivo, 100000 + ef - dev + 34000 + 17168);
  const cajas = ok(await api('caja', 'GET', '/pos/cajas'));
  no(await api('caja', 'POST', '/turnos', { caja: cajas[0]._id, base: 0 }), 409);
  const c = ok(await api('caja', 'POST', `/turnos/${ctx.co.t}/cerrar`, { contado: s.esperado }));
  assert.equal(c.arqueo.diferenciaTotal, 0);
  assert.equal(no(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'efectivo', monto: 4900 }]), 409).codigo, 'TURNO_CERRADO');
});

test('aislamiento entre empresas, países y roles', async () => {
  no(await api('mx', 'PUT', `/productos/${ctx.co.p('Arroz')._id}`, { precio: 1 }), 404);
  no(await vender('mx', 'mxcaja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'efectivo', monto: 4900 }]), 409);
  no(await api('mx', 'PUT', `/productos/${ctx.mx.p('Arroz')._id}`, { impuesto: 'iva19' }), 400);
  no(await api('mx', 'PUT', '/configuracion', { zonaHoraria: 'America/Bogota' }), 400);
  no(await api('mx', 'PUT', '/facturacion/resolucion', { resolucion: {} }), 409);
  no(await api('caja', 'PUT', `/productos/${ctx.co.p('Arroz')._id}`, { precio: 1 }), 403);
  no(await api('admin', 'GET', '/paises'), 403);
  const paises = ok(await api('super', 'GET', '/paises')).paises;
  const co = paises.find(p => p.codigo === 'CO');
  no(await api('super', 'PUT', '/paises/' + co._id, { decimales: 2 }), 409);
  no(await api('super', 'PUT', '/paises/' + paises.find(p => p.codigo === 'MX')._id, { facturacion: { proveedor: '', ofrecida: true } }), 400);
  ok(await api('super', 'PUT', '/paises/' + paises.find(p => p.codigo === 'CL')._id, { redondeoEfectivo: 10 }));
  const e = ok(await api('super', 'POST', '/empresas', { nombre: 'tienda lima', slug: 'tienda-lima', pais: 'PE', admin: { nombre: 'ana', correo: 'ana@lima.demo', password: 'Segura123' } }));
  assert.deepEqual([e.zonaHoraria, e.nombre], ['America/Lima', 'Tienda Lima']);
  assert.ok(!ok(await api('admin', 'GET', '/usuarios')).some(u => u.rol === 'super'));
});

test('informes, reabastecimiento, compras y exportes', async () => {
  const d = ok(await api('admin', 'GET', '/reportes/dashboard'));
  assert.equal(d.serie.length, 14); assert.ok(d.hoy.total > 0);
  const r = ok(await api('admin', 'GET', '/reportes/ventas'));
  assert.ok(r.productos.length && r.impuestos.length && r.medios.length);
  assert.ok(Array.isArray(ok(await api('admin', 'GET', '/inventario/reabastecer'))));
  assert.ok(ok(await api('admin', 'GET', '/inventario/vencimientos')).length > 0);
  const l = ok(await api('admin', 'GET', '/ventas')); assert.ok(l.total > 5 && l.suma > 0);
  const q = await M('Producto').findOne({ empresa: ctx.co.empresa._id, nombre: /^Arroz/ }).lean();
  const ex = (await M('Existencia').findOne({ producto: q._id }).lean()).cantidad;
  ok(await api('admin', 'POST', '/compras', { sede: ctx.co.sede._id, items: [{ producto: q._id, cantidad: 10, costo: 4000 }] }));
  assert.equal((await M('Existencia').findOne({ producto: q._id }).lean()).cantidad, ex + 10);
  const costo = (await M('Producto').findById(q._id).lean()).costo;
  assert.ok(Math.abs(costo - (ex * q.costo + 40000) / (ex + 10)) < 0.01);
  for (const u of ['/ventas/exportar', '/productos/exportar']) { const x = await fetch(base + u, { headers: { Authorization: 'Bearer ' + tk.admin } }); assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheet/); }
});

test('WhatsApp: módulo por empresa, bandeja, ventana de 24 h, pedido desde el chat, avisos y bolsa', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' });
  const H = { 'x-empresa': String(e._id) };
  // Apagado: nada funciona
  assert.equal(no(await api('admin', 'GET', '/whatsapp/resumen'), 403).codigo, 'MODULO_INACTIVO');
  no(await api('admin', 'POST', '/whatsapp/subcuenta'), 403);
  ok(await api('super', 'PUT', `/empresas/${e._id}`, { modulos: { whatsapp: true } }, H));
  const cfg = ok(await api('super', 'POST', '/whatsapp/subcuenta', {}, H));
  assert.deepEqual([cfg.estado, cfg.simulador, cfg.subcuenta], ['subcuenta', true, true]);
  assert.ok(!JSON.stringify(cfg).includes('ACsim'), 'el SID de la subcuenta no sale al comercio');
  ok(await api('admin', 'PUT', '/whatsapp/config', { bienvenida: 'Hola, ya te atendemos' }));

  // Un cliente conocido escribe → conversación en espera, vinculada y con bienvenida
  const { conversacion: id } = ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3010001122', nombre: 'Vale', texto: 'Hola, quiero un domicilio' }));
  let d = ok(await api('admin', 'GET', '/whatsapp/conversaciones/' + id));
  assert.equal(d.estado, 'espera'); assert.equal(d.cliente.nombre, 'Valentina Rojas'); assert.equal(d.telefono, '+573010001122');
  assert.deepEqual(d.mensajes.map(m => m.autor), ['cliente', 'sistema']);
  assert.equal(ok(await api('admin', 'GET', '/whatsapp/resumen')).enEspera, 1);
  // Mismo SID repetido por Twilio: no se duplica
  const gancho = () => fetch(base + `/whatsapp/webhook/${e._id}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'From=whatsapp%3A%2B573010001122&Body=repetido&MessageSid=SMfijo1' });
  for (const r of [await gancho(), await gancho()]) { assert.equal(r.status, 200); assert.match(await r.text(), /<Response>/); }
  assert.equal(await M('Mensaje').countDocuments({ sid: 'SMfijo1' }), 1);

  // Tomar, responder y que otro no pueda tomarla
  ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/tomar`));
  no(await api('sup', 'POST', `/whatsapp/conversaciones/${id}/tomar`), 409);
  const m = ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/mensajes`, { texto: '¡Claro! ¿Qué necesitas?' }));
  assert.equal(m.estado, 'entregado');

  // El cliente comparte ubicación → el asesor crea el pedido desde el chat
  ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3010001122', texto: '', lat: 4.6520, lng: -74.0628, direccion: 'Calle 1' }));
  d = ok(await api('admin', 'GET', '/whatsapp/conversaciones/' + id));
  assert.equal(d.ubicacion.lat, 4.652);
  const leche = ctx.co.p('Leche');
  const ped = ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/pedido`, { items: [{ producto: leche._id, cantidad: 2 }], entrega: { direccion: 'Calle 1', lat: d.ubicacion.lat, lng: d.ubicacion.lng }, medioPago: 'efectivo' }));
  const p = await M('Pedido').findById(ped._id).lean();
  assert.deepEqual([p.canal, p.contacto.telefono, String(p.cliente)], ['whatsapp', '3010001122', d.cliente._id]);
  // Aviso automático dentro de la ventana: texto libre, gratis
  for (let i = 0; i < 40 && !(await M('Mensaje').exists({ conversacion: id, texto: /recibimos tu pedido/i })); i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(await M('Mensaje').exists({ conversacion: id, texto: new RegExp(p.numero) }));
  assert.equal((await M('Empresa').findById(e._id).lean()).mensajeria.saldoWhatsapp, 0);

  // Pasadas 24 h: el asesor ya no puede escribir texto libre
  await M('Conversacion').updateOne({ _id: id }, { ultimaEntrante: new Date(Date.now() - 25 * 3600000) });
  assert.equal(no(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/mensajes`, { texto: 'hola?' }), 409).codigo, 'VENTANA_CERRADA');

  // Bolsa solo para marketing: campaña sin saldo se bloquea; el aviso de pedido con plantilla no la toca
  const wa = require('../utils/whatsapp');
  const emp = await M('Empresa').findById(e._id).lean();
  await assert.rejects(wa.enviarPlantilla({ empresa: emp, telefono: '+573010001122', plantilla: 'HX' + '0'.repeat(32), tipo: 'marketing' }), /agotada/);
  no(await api('admin', 'POST', '/whatsapp/bolsa', { whatsapp: 10 }), 403);
  assert.equal(ok(await api('super', 'POST', '/whatsapp/bolsa', { whatsapp: 10, motivo: 'Recarga inicial' }, H)).saldoWhatsapp, 10);
  ok(await api('super', 'PUT', '/whatsapp/numero', { plantillas: { preparando: 'x', en_camino: 'HX' + 'a'.repeat(32) } }, H));
  no(await api('super', 'PUT', '/whatsapp/numero', { plantillas: { entregado: 'no-es-sid' } }, H), 400);
  ok(await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: 'preparando' }));
  ok(await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: 'listo' }));
  const dom = await M('Usuario').findOne({ correo: 'domi@orbita.demo' }).lean();
  ok(await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: 'en_camino', domiciliario: dom._id }));
  for (let i = 0; i < 40 && !(await M('Mensaje').exists({ conversacion: id, plantilla: 'HX' + 'a'.repeat(32) })); i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(await M('Mensaje').exists({ conversacion: id, plantilla: 'HX' + 'a'.repeat(32) }));
  const tras = (await M('Empresa').findById(e._id).lean()).mensajeria;
  assert.deepEqual([tras.saldoWhatsapp, tras.avisosIncluidos], [10, 1]);
  assert.equal(ok(await api('admin', 'GET', '/whatsapp/movimientos')).length, 1, 'solo la recarga');

  // Otra empresa no ve nada
  no(await api('mx', 'GET', '/whatsapp/conversaciones/' + id), 403);
  ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/cerrar`));
});

test('WhatsApp bot: usa herramientas reales, arma el carrito, crea el pedido y pasa al asesor', async () => {
  // OpenRouter simulado: responde según el último mensaje (guion de herramientas)
  const llamadas = [];
  const ia = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      const body = JSON.parse(b); llamadas.push(body);
      const ult = body.messages.at(-1), ultUser = [...body.messages].reverse().find(m => m.role === 'user')?.content || '';
      const llamar = (name, args) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c' + llamadas.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
      const texto = t => ({ choices: [{ message: { content: t } }] });
      let r;
      if (/reclamo/i.test(ultUser)) r = ult.role === 'tool' ? texto('Te comunico con un asesor.') : llamar('pasar_a_asesor', { motivo: 'Reclamo' });
      else if (/confirmo/i.test(ultUser)) r = ult.role === 'tool' ? texto('¡Listo, gracias!') : llamar('confirmar_pedido', { nombre: 'Vale', tipo: 'domicilio', direccion: 'Calle 1', medio_pago: 'efectivo' });
      else if (ult.role === 'user') r = llamar('buscar_productos', { consulta: 'leche' });
      else if (ult.role === 'tool' && JSON.parse(ult.content).resultados) r = llamar('actualizar_carrito', { producto_id: JSON.parse(ult.content).resultados[0].producto_id, cantidad: 2 });
      else r = texto('Agregué 2 leches. ¿Me compartes tu ubicación?');
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r));
    });
  });
  await new Promise(r => ia.listen(0, r));
  Object.assign(process.env, { OPENROUTER_URL: `http://127.0.0.1:${ia.address().port}`, OPENROUTER_API_KEY: 'prueba' });
  try {
    const e = await M('Empresa').findOne({ slug: 'orbita' });
    ok(await api('admin', 'PUT', '/whatsapp/config', { bot: { activo: true, instrucciones: 'Trata de usted' } }));
    const espera = async f => { for (let i = 0; i < 80; i++) { const x = await f(); if (x) return x; await new Promise(r => setTimeout(r, 50)); } assert.fail('tiempo'); };
    const { conversacion: id } = ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550001', nombre: 'Nuevo', texto: 'Hola, quiero leche' }));
    assert.equal((await M('Conversacion').findById(id).lean()).estado, 'bot');
    await espera(() => M('Mensaje').exists({ conversacion: id, autor: 'bot' }));
    const c1 = await M('Conversacion').findById(id).lean();
    assert.equal(c1.ia.carrito[0].cantidad, 2); assert.match(c1.ia.carrito[0].nombre, /Leche/);
    assert.match(llamadas[0].messages[0].content, /Trata de usted/);
    assert.ok(llamadas[0].tools.some(t => t.function.name === 'confirmar_pedido'));
    // El precio que vio el modelo salió de la base de datos
    assert.match(llamadas[1].messages.at(-1).content, /4\.600/);

    // Comparte ubicación y confirma → pedido real, canal whatsapp, carrito vacío
    ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550001', texto: '', lat: 4.6520, lng: -74.0628 }));
    await espera(async () => (await M('Mensaje').countDocuments({ conversacion: id, autor: 'bot' })) >= 2);
    ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550001', texto: 'Sí, confirmo' }));
    const p = await espera(() => M('Pedido').findOne({ 'contacto.telefono': '3015550001' }).lean());
    assert.deepEqual([p.canal, p.items[0].cantidad, p.historial[0].por], ['whatsapp', 2, 'Asistente de WhatsApp']);
    await espera(async () => (await M('Conversacion').findById(id).lean()).ia.carrito?.length === 0);

    // Reclamo → pasa a la cola del asesor
    ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550001', texto: 'Tengo un reclamo' }));
    await espera(async () => (await M('Conversacion').findById(id).lean()).estado === 'espera');
    assert.ok(await M('Mensaje').exists({ conversacion: id, autor: 'bot', texto: /asesor/ }));
    // Mientras la atiende un asesor, el bot no responde
    ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/tomar`));
    const n = llamadas.length;
    ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550001', texto: 'hola?' }));
    await new Promise(r => setTimeout(r, 200));
    assert.equal(llamadas.length, n);
    // Devolver al bot
    ok(await api('admin', 'POST', `/whatsapp/conversaciones/${id}/bot`));
    assert.equal((await M('Conversacion').findById(id).lean()).estado, 'bot');

    // IA caída → pasa al asesor sin dejar al cliente sin respuesta
    process.env.OPENROUTER_URL = 'http://127.0.0.1:1';
    ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3015550002', texto: 'Hola' }));
    const c2 = await M('Conversacion').findOne({ telefono: '+573015550002' }).lean();
    await espera(async () => (await M('Conversacion').findById(c2._id).lean()).estado === 'espera');
    assert.ok(await M('Mensaje').exists({ conversacion: c2._id, autor: 'bot', texto: /asesor/ }));
    ok(await api('admin', 'PUT', '/whatsapp/config', { bot: { activo: false } }));
  } finally {
    ia.close(); delete process.env.OPENROUTER_URL; delete process.env.OPENROUTER_API_KEY;
  }
});

test('marketing: autorización por canal, plantillas, campañas por lotes, bolsa, bajas y atribución', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' });
  const H = { 'x-empresa': String(e._id) };
  const mk = require('../utils/marketing');
  assert.equal(no(await api('admin', 'GET', '/marketing/resumen'), 403).codigo, 'MODULO_INACTIVO');
  ok(await api('super', 'PUT', `/empresas/${e._id}`, { modulos: { marketing: true } }, H));

  // Solo cuenta quien autorizó ese canal
  const [vale, andres] = await Promise.all(['1010101010', '2020202020'].map(async d => (await M('Cliente').findOne({ empresa: e._id, documento: d }).lean())));
  ok(await api('caja', 'PUT', `/clientes/${vale._id}`, { correo: 'vale@ejemplo.co', aceptaDatos: true, marketing: { whatsapp: true, correo: true } }));
  ok(await api('admin', 'PUT', `/clientes/${andres._id}`, { correo: 'andres@ejemplo.co', aceptaDatos: true, marketing: { whatsapp: false, correo: true } }));
  assert.equal((await M('Cliente').findById(vale._id).lean()).marketing.origen, 'caja');
  const seg = (canal, segmento = { tipo: 'todos' }) => api('admin', 'POST', '/marketing/segmento', { canal, segmento }).then(r => ok(r).total);
  assert.equal(await seg('whatsapp'), 1); assert.equal(await seg('correo'), 2);
  assert.equal(await seg('correo', { tipo: 'frecuentes', compras: 100000 }), 0);

  // Plantilla: se le agrega la forma de darse de baja (simulador: queda aprobada)
  const pl = ok(await api('admin', 'POST', '/marketing/plantillas', { nombre: 'Promo Fin de Semana', cuerpo: 'Hola {nombre}, este fin de semana 20% en frutas.' }));
  assert.equal(pl.nombre, 'promo_fin_de_semana'); assert.match(pl.cuerpo, /\{\{1\}\}/); assert.match(pl.cuerpo, /BAJA/);
  no(await api('sup', 'POST', '/marketing/plantillas', { nombre: 'x', cuerpo: 'yyyyyyyyyyyy' }), 403);

  // Campaña de WhatsApp: consume 1 por mensaje
  const saldoW = (await M('Empresa').findById(e._id).lean()).mensajeria.saldoWhatsapp;
  const cw = ok(await api('admin', 'POST', '/marketing/campanas', { nombre: 'Frutas', canal: 'whatsapp', plantilla: pl.contentSid, segmento: { tipo: 'todos' } }));
  assert.equal(ok(await api('admin', 'POST', `/marketing/campanas/${cw._id}/programar`)).destinatarios, 1);
  await mk.procesar(); await mk.procesar();
  let d = ok(await api('admin', 'GET', '/marketing/campanas/' + cw._id));
  assert.deepEqual([d.estado, d.totales.enviados], ['enviada', 1]);
  assert.equal((await M('Empresa').findById(e._id).lean()).mensajeria.saldoWhatsapp, saldoW - 1);
  assert.equal(d.porEstado.entregado, 1);
  assert.ok(await M('Mensaje').exists({ plantilla: pl.contentSid, texto: /Hola Valentina/ }));

  // Correo: sin bolsa no arranca; con poca, se pausa y se reanuda al recargar
  const cc = ok(await api('admin', 'POST', '/marketing/campanas', { nombre: 'Boletín', canal: 'correo', asunto: '{nombre}, ofertas', cuerpo: 'Hola {nombre}:\n\nTenemos *descuentos* esta semana.', segmento: { tipo: 'todos' } }));
  assert.match(no(await api('admin', 'POST', `/marketing/campanas/${cc._id}/programar`), 409).error, /agotada/);
  ok(await api('super', 'POST', '/whatsapp/bolsa', { correo: 1 }, H));
  assert.equal(ok(await api('admin', 'POST', `/marketing/campanas/${cc._id}/programar`)).alcanza, false);
  await mk.procesar(); await mk.procesar();
  d = ok(await api('admin', 'GET', '/marketing/campanas/' + cc._id));
  assert.deepEqual([d.estado, d.totales.enviados], ['pausada', 1]); assert.match(d.motivoPausa, /agotada/);
  ok(await api('super', 'POST', '/whatsapp/bolsa', { correo: 5 }, H));
  ok(await api('admin', 'POST', `/marketing/campanas/${cc._id}/reanudar`));
  await mk.procesar(); await mk.procesar();
  d = ok(await api('admin', 'GET', '/marketing/campanas/' + cc._id));
  assert.deepEqual([d.estado, d.totales.enviados, d.porEstado.enviado], ['enviada', 2, 2]); // correo: sin aviso de entrega
  const correo = mk.armarCorreo(await M('Empresa').findById(e._id).lean(), cc, vale);
  assert.equal(correo.asunto, 'Valentina, ofertas'); assert.match(correo.html, /<b>descuentos<\/b>/); assert.match(correo.html, /Darme de baja/);

  // Baja por WhatsApp
  ok(await api('admin', 'POST', '/whatsapp/simular', { telefono: '3010001122', texto: 'BAJA' }));
  assert.equal((await M('Cliente').findById(vale._id).lean()).marketing.whatsapp, false);
  assert.equal(await seg('whatsapp'), 0);
  assert.ok(await M('Mensaje').exists({ texto: /no te enviaremos más promociones/ }));
  // Baja por el enlace del correo (firma obligatoria)
  const u = new URL(mk.enlaceBaja(andres._id));
  const mala = await fetch(`${base}/marketing/baja?c=${andres._id}&f=${'0'.repeat(32)}`); assert.match(await mala.text(), /no válido/);
  assert.equal((await M('Cliente').findById(andres._id).lean()).marketing.correo, true);
  const buena = await fetch(`${base}/marketing/baja${u.search}`); assert.match(await buena.text(), /Ya no recibirás/);
  assert.equal((await M('Cliente').findById(andres._id).lean()).marketing.correo, false);

  // Atribución: compra de un destinatario después del envío
  const v = { total: 4900 };
  await M('Venta').collection.insertOne({ empresa: e._id, cliente: vale._id, fecha: new Date(Date.now() + 1000), total: v.total, estado: 'completada', uuid: uuid(), numero: 'V-ATRIB' });
  d = ok(await api('admin', 'GET', '/marketing/campanas/' + cw._id));
  assert.equal(d.atribucion.compradores, 1); assert.ok(d.atribucion.total >= v.total);
  no(await api('mx', 'GET', '/marketing/campanas/' + cw._id), 403);
});

test('marketing: promoción del día (con imagen), correo con diseño y HTML propio, límite por cliente', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
  const H = { 'x-empresa': String(e._id) };
  const mk = require('../utils/marketing');
  const vale = await M('Cliente').findOne({ empresa: e._id, documento: '1010101010' }).lean();
  ok(await api('admin', 'PUT', `/clientes/${vale._id}`, { aceptaDatos: true, marketing: { whatsapp: true, correo: true } }));
  ok(await api('super', 'POST', '/whatsapp/bolsa', { whatsapp: 20, correo: 20, motivo: 'Pruebas promo' }, H));
  const [p1, p2] = await M('Producto').find({ empresa: e._id, activo: true, precio: { $gt: 1000 } }).sort({ nombre: 1 }).limit(2).lean();
  await M('Producto').updateOne({ _id: p1._id }, { imagenUrl: 'https://imagenes.katupos.test/leche.jpg' });

  // Plantillas reutilizables (texto y con imagen): se aprueban una vez
  assert.equal(ok(await api('admin', 'GET', '/marketing/promo-dia')).plantilla, null);
  no(await api('sup', 'POST', '/marketing/promo-dia/plantilla', {}), 403);
  ok(await api('admin', 'POST', '/marketing/promo-dia/plantilla', {}));
  ok(await api('admin', 'POST', '/marketing/promo-dia/plantilla', { imagen: true }));
  const P = ok(await api('admin', 'GET', '/marketing/promo-dia'));
  assert.deepEqual([P.plantilla.estado, P.plantillaImagen.estado], ['aprobada', 'aprobada']);

  // Vista previa: oferta con precio del país, foto y correo armado
  const items = [{ producto: p1._id, tipo: 'porcentaje', valor: 10 }, { producto: p2._id, tipo: 'precio', valor: p2.precio - 500 }];
  no(await api('admin', 'POST', '/marketing/promo-dia/vista', { items: [{ producto: p1._id, tipo: 'precio', valor: p1.precio }] }), 400);
  const v = ok(await api('admin', 'POST', '/marketing/promo-dia/vista', { items, segmento: { tipo: 'todos' } }));
  assert.match(v.texto, new RegExp(`${p1.nombre}.*antes.* y ${p2.nombre}`));
  assert.equal(v.whatsappImagen, 'https://imagenes.katupos.test/leche.jpg');
  assert.ok(v.correo.html.includes(p1.nombre) && /Darme de baja/.test(v.correo.html) && /Valentina/.test(v.correo.html));

  // Programar: descuento real solo hoy + campañas por WhatsApp (con imagen) y correo
  const r = ok(await api('admin', 'POST', '/marketing/promo-dia', { items, canales: ['whatsapp', 'correo'], crearDescuento: true }));
  assert.deepEqual([r.campanas.length, r.descuentos], [2, 2]);
  const pr = await M('Promocion').findOne({ empresa: e._id, objetivos: p1._id }).sort({ createdAt: -1 }).lean();
  assert.ok(pr.desde && pr.desde === pr.hasta && pr.tipo === 'precio' && pr.valor < p1.precio);
  await mk.procesar(); await mk.procesar();
  const cw = await M('Campana').findOne({ _id: r.campanas.find(c => c.canal === 'whatsapp')._id }).lean();
  assert.deepEqual([cw.estado, cw.totales.enviados, cw.variables[4]], ['enviada', 1, `${e._id}-${p1._id}`]);
  assert.equal(cw.plantilla, (await M('Empresa').findById(e._id).lean()).whatsapp.plantillasMarketing.find(x => x.sistema === 'promo_dia_img').contentSid);
  assert.ok(await M('Mensaje').exists({ plantilla: cw.plantilla, texto: new RegExp(p2.nombre) }));
  assert.equal((await M('Campana').findById(r.campanas.find(c => c.canal === 'correo')._id).lean()).estado, 'enviada');

  // Otra promoción el mismo día: el cliente ya recibió la suya (no se satura)
  const r2 = ok(await api('admin', 'POST', '/marketing/promo-dia', { items: [items[1]], canales: ['whatsapp'], crearDescuento: false }));
  await mk.procesar(); await mk.procesar();
  const omit = await M('EnvioCampana').findOne({ campana: r2.campanas[0]._id }).lean();
  assert.deepEqual([omit.estado, omit.motivo], ['omitido', 'Ya recibió la promoción del día']);
  no(await api('admin', 'PUT', '/marketing/config', { limiteSemanal: 20 }), 400);
  assert.equal(ok(await api('admin', 'PUT', '/marketing/config', { limiteSemanal: 1 })).limiteSemanal, 1);
  assert.equal(await mk.omitirPorLimite(await M('Empresa').findById(e._id).lean(), { canal: 'correo', tipo: 'normal' }, vale._id), 'Límite de 1 mensajes por semana');
  ok(await api('admin', 'PUT', '/marketing/config', { limiteSemanal: 2 }));

  // Correo con diseño: los bloques se limpian; los productos salen con foto y precio
  const cd = ok(await api('admin', 'POST', '/marketing/campanas', { nombre: 'Diseño', canal: 'correo', formato: 'diseno', asunto: 'Hola {nombre}', bloques: [{ tipo: 'titulo', texto: 'Hola {nombre}' }, { tipo: 'productos', productos: [String(p1._id)] }, { tipo: 'boton', texto: 'Ir', enlace: 'https://orbita.katupos.test' }, { tipo: 'script', texto: 'x' }, { tipo: 'imagen', url: 'javascript:alert(1)' }] }));
  assert.deepEqual(cd.bloques.map(b => b.tipo), ['titulo', 'productos', 'boton', 'imagen']);
  assert.equal(cd.bloques[3].url, '');
  const vd = ok(await api('admin', 'POST', '/marketing/vista-correo', { formato: 'diseno', asunto: 'x', bloques: cd.bloques }));
  assert.ok(vd.html.includes('Hola Valentina') && vd.html.includes(p1.nombre) && vd.html.includes('leche.jpg'));

  // HTML propio: sin scripts, eventos ni javascript:; con el pie de baja
  const vh = ok(await api('admin', 'POST', '/marketing/vista-correo', { formato: 'html', asunto: 'x', html: '<html><body><h1>Hola {nombre}</h1><script>alert(1)</script><a href="javascript:robar()" onclick="x()">ver</a><iframe src="https://x"></iframe></body></html>' }));
  assert.ok(vh.html.includes('Hola Valentina') && /Darme de baja/.test(vh.html));
  assert.ok(!/<script|onclick|javascript:|<iframe/i.test(vh.html));

  // Plantillas propias: ejemplos válidos y revisión de las reglas de Meta
  const ay = ok(await api('admin', 'GET', '/marketing/plantillas/ayuda'));
  assert.ok(ay.ejemplos.length >= 5 && !ay.ejemplos.some(x => /{negocio}/.test(x.texto)));
  for (const x of ay.ejemplos) assert.deepEqual(ok(await api('admin', 'POST', '/marketing/plantillas/revisar', { cuerpo: x.texto })).errores, [], x.titulo);
  const rv = ok(await api('admin', 'POST', '/marketing/plantillas/revisar', { cuerpo: '{nombre} mira las ofertas en bit.ly/abc, hola' }));
  assert.ok(rv.errores.some(x => /empezar/.test(x)) && rv.errores.some(x => /acortadores/.test(x)));
  assert.match(no(await api('admin', 'POST', '/marketing/plantillas', { nombre: 'mala', cuerpo: 'Hola, compra hoy en {negocio} con descuento. Responde BAJA {nombre}' }), 400).error, /terminar/);

  // La imagen de la plantilla la sirve Katú; nunca descarga direcciones internas
  const img = await fetch(base + '/publico/promo-img/muestra');
  assert.deepEqual([img.status, img.headers.get('content-type')], [200, 'image/png']);
  const ip = require('../utils/imagenPromo').ipPrivada;
  assert.deepEqual(['10.0.0.3', '127.0.0.1', '192.168.1.5', '8.8.8.8'].map(ip), [true, true, true, false]);
});

test('suscripción: landing → Stripe → alta automática, subdominio, mora, suspensión y bloqueos', async () => {
  const recibidosStripe = [];
  const st = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      recibidosStripe.push({ u: req.url, body: new URLSearchParams(b), llave: req.headers['idempotency-key'] });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/checkout/sessions') return res.end(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' }));
      if (req.url === '/billing_portal/sessions') return res.end(JSON.stringify({ url: 'https://billing.stripe.test/p1' }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => st.listen(0, r));
  Object.assign(process.env, { STRIPE_URL: `http://127.0.0.1:${st.address().port}`, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_prueba', DOMINIO_BASE: 'katupos.test' });
  const firmar = cuerpo => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${crypto.createHmac('sha256', 'whsec_prueba').update(`${t}.${cuerpo}`).digest('hex')}`; };
  const evento = async (type, object, firma) => { const cuerpo = JSON.stringify({ id: 'evt_' + uuid(), type, data: { object } }); return fetch(base + '/registro/stripe', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': firma || firmar(cuerpo) }, body: cuerpo }); };
  try {
    const { planes, modoPrueba } = ok(await api('', 'GET', '/registro/planes'));
    assert.deepEqual(planes.map(p => p.codigo), ['basico', 'pro', 'premium']); assert.equal(modoPrueba, true);
    // Países del registro: la facturación electrónica solo donde Katú la ofrece
    const ps = ok(await api('', 'GET', '/registro/paises'));
    assert.equal(ps.find(p => p.codigo === 'CO').facturacion.ofrecida, true);
    assert.equal(ps.find(p => p.codigo === 'MX').facturacion.ofrecida, false);
    assert.equal(ok(await api('', 'GET', '/registro/subdominio/orbita')).disponible, false);
    assert.equal(ok(await api('', 'GET', '/registro/subdominio/www')).disponible, false);
    assert.deepEqual(ok(await api('', 'GET', '/registro/subdominio/' + encodeURIComponent('Mi Tiénda'))), { subdominio: 'mi-tienda', disponible: true });

    // Checkout: el precio sale del plan de Katú, no del panel de Stripe
    const datos = { plan: 'pro', periodo: 'anual', negocio: 'Mi Tienda', nombre: 'Ana Gómez', correo: 'ana@mitienda.co', pais: 'CO', subdominio: 'mi-tienda' };
    no(await api('', 'POST', '/registro/checkout', { ...datos, correo: 'admin@orbita.demo' }), 409);
    const ck = ok(await api('', 'POST', '/registro/checkout', datos));
    assert.equal(ck.url, 'https://checkout.stripe.test/cs_test_1');
    const p = recibidosStripe.find(r => r.u === '/checkout/sessions').body;
    assert.deepEqual([p.get('mode'), p.get('line_items[0][price_data][unit_amount]'), p.get('line_items[0][price_data][recurring][interval]'), p.get('metadata[registro]')], ['subscription', String(590 * 100), 'year', String(ck.registro)]);
    assert.equal(ok(await api('', 'GET', '/registro/subdominio/mi-tienda')).disponible, false, 'reservado mientras paga');
    assert.equal(ok(await api('', 'GET', '/registro/estado/' + ck.registro)).estado, 'pendiente');

    // Webhook: firma obligatoria; el alta es idempotente
    assert.equal((await evento('checkout.session.completed', {}, 't=1,v1=malo')).status, 400);
    const sesion = { mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', client_reference_id: String(ck.registro), metadata: { registro: String(ck.registro) } };
    for (let i = 0; i < 2; i++) assert.equal((await evento('checkout.session.completed', sesion)).status, 200);
    assert.equal(await M('Empresa').countDocuments({ slug: 'mi-tienda' }), 1);
    const emp = await M('Empresa').findOne({ slug: 'mi-tienda' }).lean();
    assert.deepEqual([emp.modulos.whatsapp, emp.modulos.domicilios, emp.modulos.marketing, emp.modulos.kiosco], [true, true, false, false]);
    assert.deepEqual([emp.suscripcion.plan, emp.suscripcion.estado, emp.suscripcion.stripeSuscripcion], ['pro', 'activa', 'sub_1']);
    assert.equal((await M('NumeroWhatsapp').findOne({ empresa: emp._id }).lean())?.estado, 'asignado', 'Pro incluye número: se asigna solo al pagar');
    const est = ok(await api('', 'GET', '/registro/estado/' + ck.registro));
    assert.deepEqual([est.estado, est.url], ['listo', 'https://mi-tienda.katupos.test/admin/']);

    // El administrador crea su contraseña con el enlace y entra solo por su subdominio
    const ana = await M('Usuario').findOne({ correo: 'ana@mitienda.co' }).lean();
    const token = await require('../utils/empresas').enlaceClave(ana._id);
    no(await api('', 'POST', '/auth/crear-clave', { token: 'falso', password: 'ClaveNueva123' }), 400);
    ok(await api('', 'POST', '/auth/crear-clave', { token, password: 'ClaveNueva123' }));
    no(await api('', 'POST', '/auth/crear-clave', { token, password: 'OtraClave123' }), 400); // un solo uso
    const login = host => api('', 'POST', '/auth/login', { correo: 'ana@mitienda.co', password: 'ClaveNueva123' }, { 'X-Forwarded-Host': host });
    assert.equal(no(await login('orbita.katupos.test'), 403).codigo, 'OTRO_NEGOCIO');
    tk.ana = ok(await login('mi-tienda.katupos.test')).token;
    ok(await api('', 'POST', '/auth/olvide', { correo: 'noexiste@x.co' }));
    const raiz = await (await fetch(base.replace('/api/v1', '/'), { headers: { 'X-Forwarded-Host': 'mi-tienda.katupos.test' } })).text();
    assert.match(raiz, /tienda\.js/);
    const susc = ok(await api('ana', 'GET', '/cuenta/suscripcion'));
    assert.deepEqual([susc.plan.codigo, susc.administradaPorKatu], ['pro', false]);
    assert.equal(ok(await api('ana', 'POST', '/cuenta/suscripcion/portal')).url, 'https://billing.stripe.test/p1');
    no(await api('ana', 'GET', '/cuenta/planes'), 403);
    assert.equal(ok(await api('super', 'GET', '/cuenta/planes')).length, 3);

    // Cobro fallido → mora → suspensión al vencer la gracia → pago → reactivación
    await evento('invoice.payment_failed', { subscription: 'sub_1' });
    assert.equal((await M('Empresa').findById(emp._id).lean()).suscripcion.estado, 'mora');
    const sus = require('../utils/suscripciones');
    assert.equal(await sus.suspenderVencidas(), 0);
    await M('Empresa').updateOne({ _id: emp._id }, { 'suscripcion.moraDesde': new Date(Date.now() - 30 * 86400000) });
    assert.equal(await sus.suspenderVencidas(), 1);
    assert.match(no(await login('mi-tienda.katupos.test'), 403).error, /falta de pago/);
    no(await api('ana', 'GET', '/cuenta/suscripcion'), 403);
    await evento('invoice.paid', { subscription: 'sub_1', lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 30 * 86400 } }] } });
    const re = await M('Empresa').findById(emp._id).lean();
    assert.deepEqual([re.estado, re.suscripcion.estado, re.suscripcion.moraDesde], [true, 'activa', undefined]);
    ok(await login('mi-tienda.katupos.test'));
    await evento('customer.subscription.deleted', { id: 'sub_1' });
    assert.deepEqual(await M('Empresa').findById(emp._id).lean().then(x => [x.estado, x.suscripcion.estado]), [false, 'cancelada']);

    // Prueba gratis sin tarjeta: Premium 15 días → avisos → bloqueo → pago → activa
    const info = ok(await api('', 'GET', '/registro/planes')).prueba;
    assert.deepEqual([info.dias, info.plan], [15, 'premium']);
    const dp = { negocio: 'Tienda Prueba', nombre: 'Luis Prieto', correo: 'luis@prueba.co', telefono: '300 111 2233', pais: 'CO', subdominio: 'tienda-prueba' };
    no(await api('', 'POST', '/registro/prueba', { ...dp, telefono: '' }), 400);
    const pr = ok(await api('', 'POST', '/registro/prueba', dp));
    const ep = ok(await api('', 'GET', '/registro/estado/' + pr.registro));
    assert.deepEqual([ep.estado, ep.prueba, ep.diasPrueba], ['listo', true, 15]);
    assert.equal(no(await api('', 'POST', '/registro/prueba', { ...dp, correo: 'otro@prueba.co', subdominio: 'otra-prueba', telefono: '(300) 111-2233' }), 409).codigo, 'PRUEBA_USADA');
    let tp = await M('Empresa').findOne({ slug: 'tienda-prueba' }).lean();
    assert.deepEqual([tp.suscripcion.estado, tp.suscripcion.plan, tp.modulos.kiosco, tp.modulos.marketing, tp.modulos.facturacion], ['prueba', 'premium', true, true, true]);
    assert.ok(Math.abs(new Date(tp.suscripcion.pruebaHasta) - Date.now() - 15 * 86400000) < 60000);
    const fact = require('../utils/facturacion'), paisCo = await require('../utils/contexto').paisPorCodigo('CO');
    assert.equal(fact.activa({ ...tp, facturacion: { activa: true, empresaProveedorId: 'x' } }, paisCo), false, 'sin facturas reales en la prueba');
    const luis = await M('Usuario').findOne({ correo: 'luis@prueba.co' }).lean();
    ok(await api('', 'POST', '/auth/crear-clave', { token: await require('../utils/empresas').enlaceClave(luis._id), password: 'ClaveLuis123' }));
    tk.luis = ok(await api('', 'POST', '/auth/login', { correo: 'luis@prueba.co', password: 'ClaveLuis123' }, { 'X-Forwarded-Host': 'tienda-prueba.katupos.test' })).token;
    const sp = ok(await api('luis', 'GET', '/cuenta/suscripcion'));
    assert.equal(await M('NumeroWhatsapp').exists({ empresa: tp._id }), null, 'la prueba gratis no recibe número');
    assert.match(no(await api('super', 'POST', '/numeros/asignar', { empresa: tp._id }), 409).error, /prueba gratis/);
    process.env.TWILIO_ACCOUNT_SID = 'ACfalso'; // como en producción: sin simulador, el chat de prueba no toca Twilio
    try {
      assert.equal(ok(await api('luis', 'GET', '/whatsapp/resumen')).chatPrueba, true);
      const cp = ok(await api('luis', 'POST', '/whatsapp/simular', { texto: 'Hola, ¿tienen leche?', reiniciar: true }));
      const conv = await M('Conversacion').findById(cp.conversacion).lean();
      assert.deepEqual([conv.prueba, conv.telefono], [true, '+570000000000']);
      ok(await api('luis', 'POST', `/whatsapp/conversaciones/${conv._id}/tomar`));
      const m = ok(await api('luis', 'POST', `/whatsapp/conversaciones/${conv._id}/mensajes`, { texto: 'Sí, tenemos' }));
      const enviado = await M('Mensaje').findById(m._id).lean();
      assert.ok(enviado.estado === 'entregado' && /^prueba/.test(enviado.sid), 'no sale por WhatsApp');
    } finally { process.env.TWILIO_ACCOUNT_SID = ''; }
    assert.deepEqual([sp.enPrueba, sp.diasRestantes, sp.vencida, sp.planes.length], [true, 15, false, 3]);
    assert.equal(await sus.revisarPruebas(), 0);
    // Faltan 4 días → aviso de 5 días (una sola vez)
    await M('Empresa').updateOne({ _id: tp._id }, { 'suscripcion.pruebaHasta': new Date(Date.now() + 4 * 86400000) });
    assert.equal(await sus.revisarPruebas(), 1); assert.equal(await sus.revisarPruebas(), 0);
    // Vence: aviso final y la cuenta queda en pausa (menos el panel para suscribirse); la tienda se oculta
    await M('Empresa').updateOne({ _id: tp._id }, { 'suscripcion.pruebaHasta': new Date(Date.now() - 1000) });
    assert.equal(await sus.revisarPruebas(), 1);
    tp = await M('Empresa').findById(tp._id).lean();
    assert.deepEqual([tp.suscripcion.estado, tp.suscripcion.avisosPrueba], ['vencida', ['d5', 'fin']]);
    assert.equal(no(await api('luis', 'GET', '/productos'), 402).codigo, 'PRUEBA_VENCIDA');
    ok(await api('luis', 'GET', '/configuracion'));
    assert.equal(ok(await api('luis', 'GET', '/cuenta/suscripcion')).vencida, true);
    no(await api('', 'GET', '/tienda/t/tienda-prueba/catalogo'), 404);
    // Elige plan → Stripe (sin prueba de Stripe) → webhook → activa con los módulos del plan elegido
    assert.equal(ok(await api('luis', 'POST', '/cuenta/suscripcion/checkout', { plan: 'basico', periodo: 'mensual' })).url, 'https://checkout.stripe.test/cs_test_1');
    const pc = recibidosStripe.filter(r => r.u === '/checkout/sessions').pop().body;
    assert.deepEqual([pc.get('metadata[empresa]'), pc.get('metadata[plan]'), pc.get('subscription_data[trial_period_days]')], [String(tp._id), 'basico', null]);
    assert.equal((await evento('checkout.session.completed', { mode: 'subscription', customer: 'cus_2', subscription: 'sub_2', metadata: { empresa: String(tp._id), plan: 'basico', periodo: 'mensual' } })).status, 200);
    tp = await M('Empresa').findById(tp._id).lean();
    assert.deepEqual([tp.suscripcion.estado, tp.suscripcion.plan, tp.suscripcion.stripeSuscripcion, tp.suscripcion.pruebaHasta, tp.modulos.kiosco, tp.modulos.facturacion], ['activa', 'basico', 'sub_2', undefined, false, true]);
    ok(await api('luis', 'GET', '/productos'));
    no(await api('luis', 'POST', '/cuenta/suscripcion/checkout', { plan: 'pro' }), 409);

    // Bolsas de mensajes: paquetes por país (múltiplos de 1.000), compra con Stripe y saldo sin vencimiento
    const co = ok(await api('super', 'GET', '/paises')).paises.find(p => p.codigo === 'CO');
    no(await api('super', 'PUT', '/paises/' + co._id, { bolsas: { moneda: 'USD', paquetes: [{ canal: 'whatsapp', cantidad: 1500, precio: 10 }] } }), 400);
    ok(await api('super', 'PUT', '/paises/' + co._id, { bolsas: { moneda: 'USD', paquetes: [{ canal: 'whatsapp', cantidad: 1000, precio: 12 }, { canal: 'correo', cantidad: 5000, precio: 8 }] } }));
    const cat = ok(await api('luis', 'GET', '/cuenta/bolsas'));
    assert.deepEqual(cat.paquetes.map(p => `${p.canal}-${p.cantidad}`), ['correo-5000', 'whatsapp-1000']);
    no(await api('luis', 'POST', '/cuenta/bolsas/comprar', { canal: 'whatsapp', cantidad: 2000 }), 404);
    const cb = ok(await api('luis', 'POST', '/cuenta/bolsas/comprar', { canal: 'whatsapp', cantidad: 1000, origen: 'https://app.katupos.test' }));
    const pb = recibidosStripe.filter(x => x.u === '/checkout/sessions').pop().body;
    assert.ok(pb.get('success_url').startsWith('https://app.katupos.test/admin/whatsapp-config.html'), 'vuelve a donde se compró');
    const { volverA } = require('../utils/empresas');
    assert.deepEqual([volverA('https://otra.katupos.test', 'x'), volverA('https://malo.com', 'x'), volverA('basura', 'x')], ['https://otra.katupos.test', 'https://x.katupos.test', 'https://x.katupos.test']);
    assert.deepEqual([pb.get('mode'), pb.get('line_items[0][price_data][unit_amount]'), pb.get('metadata[tipo]')], ['payment', '1200', 'bolsa']);
    const antesB = (await M('Empresa').findById(tp._id).lean()).mensajeria?.saldoWhatsapp || 0;
    const sesB = { mode: 'payment', payment_status: 'paid', payment_intent: 'pi_1', metadata: { tipo: 'bolsa', compra: String(cb.compra), empresa: String(tp._id), canal: 'whatsapp', cantidad: '1000' } };
    for (let i = 0; i < 2; i++) assert.equal((await evento('checkout.session.completed', sesB)).status, 200);
    assert.equal((await M('Empresa').findById(tp._id).lean()).mensajeria.saldoWhatsapp, antesB + 1000, 'se suma una sola vez');
    assert.equal((await M('CompraBolsa').findById(cb.compra).lean()).estado, 'pagada');

    // Bloqueos: con dos contenedores, una tarea corre una sola vez
    const { conBloqueo } = require('../utils/bloqueo');
    let corridas = 0;
    const tarea = () => conBloqueo('prueba', 5000, async () => { corridas++; await new Promise(r => setTimeout(r, 50)); });
    const rs = await Promise.all([tarea(), tarea(), tarea()]);
    assert.equal(corridas, 1); assert.equal(rs.filter(Boolean).length, 1);
    assert.equal(await tarea(), true, 'se libera al terminar');
  } finally {
    st.close(); ['STRIPE_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'DOMINIO_BASE'].forEach(k => { process.env[k] = ''; });
  }
});

test('números de WhatsApp de Katú: comprar, asignar (solo Pro/Premium), activar con plantillas y liberar', async () => {
  const { crearEmpresa } = require('../utils/empresas');
  const nueva = async (slug, whatsapp) => (await crearEmpresa({ nombre: slug === 'con-wa' ? 'Con WA' : slug, slug, pais: 'CO', modulos: { whatsapp, domicilios: true } }, { admin: { nombre: 'Admin ' + slug, correo: `admin@${slug}.co` } })).empresa;
  no(await api('admin', 'GET', '/numeros'), 403);
  const disp = ok(await api('super', 'GET', '/numeros/disponibles'));
  assert.ok(disp.length && /^\+1\d{10}$/.test(disp[0].numero));
  const n1 = ok(await api('super', 'POST', '/numeros', { numero: disp[0].numero }));
  no(await api('super', 'POST', '/numeros', { numero: disp[0].numero }), 409);
  no(await api('super', 'POST', '/numeros', { numero: '+573001112233' }), 400);

  const sinWa = await nueva('sin-wa', false), conWa = await nueva('con-wa', true), otra = await nueva('otra-wa', true);
  assert.match(no(await api('super', 'POST', '/numeros/asignar', { empresa: sinWa._id }), 409).error, /Pro y Premium/);
  const lista = ok(await api('super', 'GET', '/numeros'));
  assert.ok(lista.empresas.some(e => String(e._id) === String(conWa._id)));
  assert.ok(!lista.empresas.some(e => String(e._id) === String(sinWa._id)));

  // Un clic: subcuenta + número del inventario + guía de registro
  const a = ok(await api('super', 'POST', '/numeros/asignar', { empresa: conWa._id }));
  assert.deepEqual([a.numero, a.guia.nombreVisible], [n1.numero, 'Con Wa']);
  no(await api('super', 'POST', '/numeros/asignar', { empresa: conWa._id }), 409);
  assert.ok((await M('Empresa').findById(conWa._id).lean()).whatsapp.subcuentaSid);

  // Verificado en Twilio → activo, saludo por defecto, plantillas de avisos (aprobadas por el job)
  assert.deepEqual(ok(await api('super', 'POST', `/numeros/${n1._id}/verificar`)), { activo: true, numero: n1.numero });
  let ew = await M('Empresa').findById(conWa._id).lean();
  assert.deepEqual([ew.whatsapp.numero, ew.whatsapp.estado, ew.whatsapp.plantillasAuto.length], [n1.numero, 'activo', 5]);
  assert.match(ew.whatsapp.bienvenida, /Con Wa/);
  await require('../utils/whatsapp/numeros').revisar();
  ew = await M('Empresa').findById(conWa._id).lean();
  assert.ok(/^HX/.test(ew.whatsapp.plantillas.en_camino) && ew.whatsapp.plantillasAuto.every(p => p.estado === 'aprobada'));

  // Sin números libres: solo compra si se autoriza
  no(await api('super', 'POST', '/numeros/asignar', { empresa: otra._id }), 409);
  const a2 = ok(await api('super', 'POST', '/numeros/asignar', { empresa: otra._id, comprarSiFalta: true }));
  assert.notEqual(a2.numero, n1.numero);
  const n2 = await M('NumeroWhatsapp').findOne({ numero: a2.numero }).lean();
  assert.equal(n2.estado, 'asignado');

  // Liberar: la empresa queda sin número y el número vuelve al inventario; dar de baja solo si está libre
  ok(await api('super', 'POST', `/numeros/${n1._id}/liberar`));
  ew = await M('Empresa').findById(conWa._id).lean();
  assert.deepEqual([ew.whatsapp.numero, ew.whatsapp.estado], ['', 'subcuenta']);
  assert.equal((await M('NumeroWhatsapp').findById(n1._id).lean()).estado, 'disponible');
  no(await api('super', 'DELETE', `/numeros/${n2._id}`), 409);
  ok(await api('super', 'DELETE', `/numeros/${n1._id}`));
  assert.equal(await M('NumeroWhatsapp').countDocuments({ _id: n1._id }), 0);

  // Cuenta de Katú sin cobro (demo): sale de la prueba gratis y no vence
  await M('Empresa').updateOne({ _id: otra._id }, { suscripcion: { plan: 'premium', estado: 'prueba', pruebaHasta: new Date(Date.now() + 3 * 86400000) } });
  no(await api('admin', 'PUT', `/empresas/${otra._id}/cortesia`, { activa: true }), 403);
  const c = ok(await api('super', 'PUT', `/empresas/${otra._id}/cortesia`, { activa: true }));
  assert.deepEqual([c.suscripcion.estado, c.suscripcion.cortesia, c.suscripcion.pruebaHasta, c.estado], ['activa', true, undefined, true]);
  assert.equal(require('../utils/prueba').enPrueba(c), false);
});

test('fotos de productos: se suben preparadas (JPG cuadrado + miniatura), se sirven con caché y se reemplazan', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
  const p = await M('Producto').findOne({ empresa: e._id, activo: true, codigo: { $nin: [null, ''] } }).lean();
  // JPG mínimo con las medidas en su marcador SOF0 (el servidor no decodifica la imagen)
  const jpg = (w, h, relleno = 2000) => Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]), Buffer.from([0xFF, 0xC0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]), Buffer.alloc(relleno, 0x11), Buffer.from([0xFF, 0xD9])]);
  const subir = (quien, grande, mini) => { const fd = new FormData(); fd.append('imagen', new Blob([grande], { type: 'image/jpeg' }), 'foto.jpg'); fd.append('mini', new Blob([mini], { type: 'image/jpeg' }), 'mini.jpg'); return fetch(`${base}/productos/${p._id}/imagen`, { method: 'POST', headers: { Authorization: 'Bearer ' + tk[quien] }, body: fd }).then(async r => ({ s: r.status, ...(await r.json()) })); };
  const ids = u => u.match(/img\/([a-f\d]{24})\.jpg$/)[1];

  assert.equal((await subir('caja', jpg(800, 800), jpg(320, 320))).s, 403);
  assert.equal((await subir('admin', jpg(800, 600), jpg(320, 320))).s, 400, 'debe ser cuadrada');
  assert.equal((await subir('admin', Buffer.from('\x89PNG falso'), jpg(320, 320))).s, 400, 'debe ser JPG');
  const r1 = ok(await subir('admin', jpg(800, 800), jpg(320, 320)));
  assert.match(r1.imagenUrl, /\/api\/v1\/publico\/img\/[a-f\d]{24}\.jpg$/);
  const img = await fetch(`${base}/publico/img/${ids(r1.imagenUrl)}.jpg`);
  assert.deepEqual([img.status, img.headers.get('content-type'), /immutable/.test(img.headers.get('cache-control'))], [200, 'image/jpeg', true]);
  assert.equal((await M('Producto').findById(p._id).lean()).imagenMini, r1.imagenMini);

  // Reemplazar borra la anterior; la promo de WhatsApp la lee directo
  const r2 = ok(await subir('admin', jpg(1000, 1000), jpg(320, 320)));
  assert.equal((await fetch(`${base}/publico/img/${ids(r1.imagenUrl)}.jpg`)).status, 404);
  const promo = await require('../utils/imagenPromo').obtener(`${e._id}-${p._id}`);
  assert.equal(promo.tipo, 'image/jpeg');

  // Carga masiva: el nombre del archivo es el código de barras
  const mapa = ok(await api('admin', 'POST', '/productos/codigos', { codigos: [p.codigo, 'no-existe'] }));
  assert.deepEqual([String(mapa[p.codigo]._id), mapa[p.codigo].tieneImagen, mapa['no-existe']], [String(p._id), true, undefined]);

  // Quitar
  ok(await api('admin', 'DELETE', `/productos/${p._id}/imagen`));
  assert.equal((await M('Producto').findById(p._id).lean()).imagenUrl, '');
  assert.equal((await fetch(`${base}/publico/img/${ids(r2.imagenUrl)}.jpg`)).status, 404);
});

test('informes con IA: datos exactos del sistema, IA que interpreta, privacidad, caché, límite y correo semanal', async () => {
  const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
  assert.equal(no(await api('admin', 'POST', '/reportes/ia', { tipo: 'resumen' }), 503).success, false);
  const llamadas = [];
  const ia = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      llamadas.push(JSON.parse(b));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'Aquí va: ' + JSON.stringify({ titular: 'C1 lideró la semana', resumen: 'Vendiste bien.', hallazgos: [{ titulo: 'C1 vende más', detalle: 'Mantén el ritmo', tipo: 'positivo' }, { titulo: 'x', detalle: 'y', tipo: 'raro' }], acciones: [{ titulo: 'Pedir leche', detalle: 'Se agota en 2 días', prioridad: 'alta' }] }) } }], usage: { total_tokens: 900 } }));
    });
  });
  await new Promise(r => ia.listen(0, r));
  Object.assign(process.env, { OPENROUTER_URL: `http://127.0.0.1:${ia.address().port}`, OPENROUTER_API_KEY: 'prueba' });
  try {
    const D = ok(await api('admin', 'GET', '/reportes/ia'));
    assert.ok(D.disponible && D.tipos.length === 7);
    no(await api('caja', 'POST', '/reportes/ia', { tipo: 'resumen' }), 403);
    for (const tipo of ['resumen', 'inventario', 'rentabilidad', 'vencimientos', 'clientes', 'equipo']) {
      const r = ok(await api('admin', 'POST', '/reportes/ia', { tipo, periodo: '30d' }));
      assert.ok(r.analisis.titular && r.datos, tipo);
    }
    // El análisis se limpia y los alias de cajeros vuelven a su nombre
    const eq = await M('InformeIA').findOne({ empresa: e._id, tipo: 'equipo' }).lean();
    assert.ok(!/\bC1\b/.test(eq.analisis.titular) || !eq.tablas.cajeros.length, 'alias reemplazado');
    assert.equal(eq.analisis.hallazgos[1].tipo, 'info');
    // A la IA no le llegan nombres ni teléfonos de clientes
    const cli = llamadas.find(x => /Informe: Clientes/.test(x.messages[1].content)).messages[1].content;
    const algunos = await M('Cliente').find({ empresa: e._id }).limit(5).lean();
    for (const c of algunos) { assert.ok(!cli.includes(c.nombre), 'sin nombres'); if (c.telefono) assert.ok(!cli.includes(c.telefono), 'sin teléfonos'); }
    assert.match(llamadas[0].messages[0].content, /No inventes cifras/);
    // Caché, regenerar y preguntas
    const n = llamadas.length;
    assert.equal(ok(await api('admin', 'POST', '/reportes/ia', { tipo: 'resumen', periodo: '30d' })).cache, true);
    assert.equal(llamadas.length, n);
    ok(await api('admin', 'POST', '/reportes/ia', { tipo: 'resumen', periodo: '30d', regenerar: true }));
    no(await api('admin', 'POST', '/reportes/ia', { tipo: 'pregunta', pregunta: '¿?' }), 400);
    const p = ok(await api('admin', 'POST', '/reportes/ia', { tipo: 'pregunta', pregunta: '¿Qué debería poner en promoción?' }));
    assert.ok(p.datos.resumen && p.datos.inventario);
    no(await api('mx', 'GET', `/reportes/ia/${p._id}`), 404);
    assert.equal(ok(await api('admin', 'GET', `/reportes/ia/${p._id}`)).pregunta, '¿Qué debería poner en promoción?');
    // Correo semanal: lunes 7 a. m. de Bogotá, una sola vez
    const inf = require('../utils/informesIA');
    const lunes = new Date('2026-11-30T12:30:00Z');
    assert.ok(await inf.semanal(lunes) >= 1);
    assert.ok((await M('Empresa').findById(e._id).lean()).informes.ultimoSemanal);
    assert.equal(await inf.semanal(lunes), 0);
    assert.equal(await inf.semanal(new Date('2026-12-01T12:30:00Z')), 0, 'martes no');
    ok(await api('admin', 'PUT', '/reportes/ia/config', { semanal: false }));
    assert.equal((await M('Empresa').findById(e._id).lean()).informes.semanal, false);
  } finally { ia.close(); delete process.env.OPENROUTER_URL; delete process.env.OPENROUTER_API_KEY; }
});

test('facturación: cada empresa usa su ambiente (producción por defecto, pruebas = sandbox)', async () => {
  const alanube = require('../utils/facturacion/alanubeCo');
  const e = await M('Empresa').findOne({ slug: 'orbita' });
  const H = { 'x-empresa': String(e._id) };
  const previo = e.facturacion;
  const cajas = ok(await api('caja', 'GET', '/pos/cajas'));
  ctx.co.t = ok(await api('caja', 'POST', '/turnos', { caja: cajas[0]._id, base: 100000 }))._id;
  process.env.ALANUBE_SANDBOX_URL = process.env.ALANUBE_API_URL;
  process.env.ALANUBE_SANDBOX_TOKEN = 'token-sandbox';
  try {
    assert.equal(alanube.config(e).ambiente, 'produccion', 'por defecto, producción');
    assert.equal(alanube.config({ facturacion: { ambiente: 'pruebas' } }).token, 'token-sandbox');
    delete process.env.ALANUBE_SANDBOX_URL;
    assert.match(alanube.config('pruebas').url, /sandbox-api/, 'sin URL, el sandbox oficial');
    process.env.ALANUBE_SANDBOX_URL = process.env.ALANUBE_API_URL;

    // Producción: token de producción
    recibidos = [];
    const espera = async (id, f) => { for (let i = 0; i < 40; i++) { const v = await M('Venta').findById(id).lean(); if (f(v)) return v; await new Promise(r => setTimeout(r, 50)); } assert.fail('tiempo'); };
    const v1 = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 4900 }])).venta;
    await espera(v1._id, x => x.documento.estado === 'aceptada');
    assert.equal(recibidos.find(r => r.u === '/invoices').auth, 'Bearer token-prueba');

    // Cambiar a pruebas: solo Katú, desvincula el emisor y apaga la facturación
    no(await api('admin', 'PUT', '/facturacion/activar', { ambiente: 'pruebas' }), 403);
    const r = ok(await api('super', 'PUT', '/facturacion/activar', { ambiente: 'pruebas', activa: true }, H));
    assert.deepEqual([r.ambiente, r.activa, r.desvinculada], ['pruebas', false, true]);
    const tras = (await M('Empresa').findById(e._id).lean()).facturacion;
    assert.equal(tras.empresaProveedorId, ''); assert.equal(tras.activa, false);
    const est = ok(await api('admin', 'GET', '/facturacion'));
    assert.equal(est.ambiente, 'pruebas'); assert.equal(est.sandbox, true);

    // Vinculada en el sandbox: emite con el token de sandbox
    await M('Empresa').updateOne({ _id: e._id }, { 'facturacion.empresaProveedorId': 'emp-sbx' });
    ok(await api('super', 'PUT', '/facturacion/activar', { activa: true }, H));
    recibidos = [];
    const v2 = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Arroz')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 4900 }])).venta;
    await espera(v2._id, x => x.documento.estado === 'aceptada');
    const inv = recibidos.find(x => x.u === '/invoices');
    assert.equal(inv.auth, 'Bearer token-sandbox'); assert.equal(inv.body.company.id, 'emp-sbx');
  } finally {
    await M('Empresa').updateOne({ _id: e._id }, { 'facturacion.ambiente': 'produccion', 'facturacion.empresaProveedorId': previo.empresaProveedorId, 'facturacion.activa': previo.activa });
    delete process.env.ALANUBE_SANDBOX_URL; delete process.env.ALANUBE_SANDBOX_TOKEN;
  }
});

test('usuarios: invitación por correo, restablecer contraseña y olvidé sin plantilla', async () => {
  const sg = require('../utils/correo/sendgrid');
  const original = sg.enviar, enviados = [];
  sg.enviar = async m => { enviados.push(m); return { id: 'x' }; };
  const token = m => new URL(m.texto.match(/https?:\/\/\S+/)[0]).searchParams.get('t');
  try {
    // Crear sin contraseña: se invita sola y la contraseña no viaja en el correo
    const u = ok(await api('admin', 'POST', '/usuarios', { nombre: 'Pedro Cajero', correo: 'pedro@orbita.demo', rol: 'cajero' }));
    assert.equal(u.invitacion, 'enviada');
    assert.equal(enviados.length, 1);
    assert.match(enviados[0].asunto, /te invitó/); assert.equal(enviados[0].datos.tipo, 'invitacion');
    assert.match(enviados[0].html, /Crear mi contraseña/); assert.doesNotMatch(enviados[0].texto, /tu contraseña es|password/i); assert.match(enviados[0].texto, /Crear mi contraseña: https?:\/\//);
    no(await api('', 'POST', '/auth/login', { correo: 'pedro@orbita.demo', password: 'Cualquiera1' }), 401);
    ok(await api('', 'POST', '/auth/crear-clave', { token: token(enviados[0]), password: 'PedroClave1' }));
    ok(await api('', 'POST', '/auth/login', { correo: 'pedro@orbita.demo', password: 'PedroClave1' }));

    // Sin contraseña ni invitación: no se puede
    no(await api('admin', 'POST', '/usuarios', { nombre: 'X', correo: 'x@orbita.demo', rol: 'cajero', invitar: false }), 400);

    // Ya entró: el administrador le envía restablecer; la clave actual sigue sirviendo
    no(await api('caja', 'POST', `/usuarios/${u._id}/enlace-clave`), 403);
    const r = ok(await api('admin', 'POST', `/usuarios/${u._id}/enlace-clave`));
    assert.equal(r.tipo, 'restablecer');
    assert.match(enviados[1].asunto, /Restablece/);
    ok(await api('', 'POST', '/auth/login', { correo: 'pedro@orbita.demo', password: 'PedroClave1' }));
    ok(await api('', 'POST', '/auth/crear-clave', { token: token(enviados[1]), password: 'PedroNueva2' }));
    ok(await api('', 'POST', '/auth/login', { correo: 'pedro@orbita.demo', password: 'PedroNueva2' }));

    // Olvidé mi contraseña sin plantilla de SendGrid: usa el correo propio
    ok(await api('', 'POST', '/auth/olvide', { correo: 'pedro@orbita.demo' }));
    assert.equal(enviados[2].datos.tipo, 'olvide'); assert.match(enviados[2].texto, /2 horas/);
    ok(await api('', 'POST', '/auth/crear-clave', { token: token(enviados[2]), password: 'PedroOtra33' }));
    ok(await api('', 'POST', '/auth/login', { correo: 'pedro@orbita.demo', password: 'PedroOtra33' }));
  } finally { sg.enviar = original; }
});

test('nombres: se ordenan al guardar, se buscan sin tildes y el script corrige los viejos', async () => {
  const { ordenar } = require('../utils/texto');
  assert.equal(ordenar('PAN DE QUESO'), 'Pan de queso');
  assert.equal(ordenar('café molido x 500 GR'), 'Café molido x 500 gr');
  assert.equal(ordenar('iPhone 15'), 'iPhone 15', 'mayúsculas a propósito se respetan');
  assert.equal(ordenar('maria de los angeles', 'propio'), 'Maria de los Angeles');

  // Al guardar por la API
  const cat = ok(await api('admin', 'POST', '/categorias', { nombre: 'FRUTAS Y VERDURAS' }));
  assert.equal(cat.nombre, 'Frutas y verduras');
  const p = ok(await api('admin', 'POST', '/productos', { nombre: 'café de origen 500 GR', precio: 18000, categoria: cat._id }));
  assert.equal(p.nombre, 'Café de origen 500 gr');
  const p2 = ok(await api('admin', 'POST', '/productos', { nombre: 'iPad Funda', precio: 50000 }));
  assert.equal(p2.nombre, 'iPad Funda');
  const ed = ok(await api('admin', 'PUT', `/productos/${p2._id}`, { nombre: 'FUNDA PARA TABLET' }));
  assert.equal(ed.nombre, 'Funda para tablet');

  // Búsqueda sin tildes, en los dos sentidos
  const busca = async q => (ok(await api('admin', 'GET', `/productos?q=${encodeURIComponent(q)}`)).items || []).map(x => x.nombre);
  assert.ok((await busca('cafe de origen')).includes('Café de origen 500 gr'));
  assert.ok((await busca('CAFÉ DE ORIGEN')).includes('Café de origen 500 gr'));

  // Registros viejos guardados sin la regla (directo en la colección)
  const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
  const { insertedId } = await M('Producto').collection.insertOne({ empresa: e._id, nombre: 'LECHE ENTERA 1 LT', precio: 3000, activo: true, codigos: [], createdAt: new Date() });
  const { revisar } = require('../scripts/ordenar-nombres');
  const previa = await revisar({ empresa: 'orbita' });
  const pr = previa.find(x => x.modelo === 'Producto');
  assert.ok(pr.ejemplos.includes('LECHE ENTERA 1 LT  →  Leche entera 1 lt'));
  assert.equal((await M('Producto').collection.findOne({ _id: insertedId })).nombre, 'LECHE ENTERA 1 LT', 'la vista previa no cambia nada');
  await revisar({ empresa: 'orbita', aplicar: true });
  const cor = await M('Producto').collection.findOne({ _id: insertedId });
  assert.equal(cor.nombre, 'Leche entera 1 lt'); assert.equal(cor.nombreBusqueda, 'leche entera 1 lt');
  assert.equal((await revisar({ empresa: 'orbita' })).find(x => x.modelo === 'Producto').registrosActualizados, 0, 'segunda pasada: nada pendiente');
});

test('medios de pago: efectivo, tarjeta (datáfono) y fiado; Nequi pendiente; pagos combinados', async () => {
  const { PAISES } = require('../utils/paises');
  assert.deepEqual(PAISES.CO.mediosPago.map(m => m.codigo), ['efectivo', 'datafono', 'qr_nequi', 'fiado']);
  assert.equal(PAISES.CO.mediosPago.find(m => m.codigo === 'qr_nequi').estado, 'proximamente');
  assert.deepEqual(PAISES.MX.mediosPago.map(m => m.codigo), ['efectivo', 'datafono', 'fiado']);

  // Pendiente: no se ofrece en la caja
  await M('Pais').updateOne({ codigo: 'CO', 'mediosPago.codigo': 'qr_nequi' }, { $set: { 'mediosPago.$.estado': 'proximamente' } });
  require('../utils/contexto').limpiarCachePaises();
  try {
    const cajas = ok(await api('caja', 'GET', '/pos/cajas'));
    const arr = ok(await api('caja', 'GET', '/pos/arranque/' + cajas[0]._id));
    assert.ok(!arr.medios.some(m => m.codigo === 'qr_nequi'), 'Nequi pendiente no aparece en el POS');
    assert.ok(arr.medios.some(m => m.codigo === 'datafono' && m.nombre === 'Tarjeta (datáfono)'));
  } finally {
    await M('Pais').updateOne({ codigo: 'CO', 'mediosPago.codigo': 'qr_nequi' }, { $set: { 'mediosPago.$.estado': 'activo' } });
    require('../utils/contexto').limpiarCachePaises();
  }

  // Migración de países viejos: quita QR tarjeta y transferencia, renombra el datáfono y deja Nequi pendiente
  await M('Pais').collection.insertOne({ codigo: 'ZZ', nombre: 'Prueba', versionMedios: 0, mediosPago: [{ codigo: 'efectivo', nombre: 'Efectivo', tipo: 'efectivo' }, { codigo: 'qr_tarjeta', nombre: 'QR Tarjeta', tipo: 'qr' }, { codigo: 'datafono', nombre: 'Datáfono', tipo: 'datafono' }, { codigo: 'transferencia', nombre: 'Transferencia', tipo: 'manual' }, { codigo: 'qr_nequi', nombre: 'QR Nequi', tipo: 'qr' }] });
  await require('../config/inicializar')();
  const zz = await M('Pais').findOne({ codigo: 'ZZ' }).lean();
  assert.deepEqual(zz.mediosPago.map(m => [m.codigo, m.nombre, m.estado]), [['efectivo', 'Efectivo', 'activo'], ['datafono', 'Tarjeta (datáfono)', 'activo'], ['qr_nequi', 'Nequi', 'proximamente']]);
  assert.equal(zz.versionMedios, 2);
  await M('Pais').deleteOne({ codigo: 'ZZ' });

  // Pago combinado: dos tarjetas distintas + efectivo en la misma venta
  const caja1 = (ok(await api('caja', 'GET', '/pos/cajas')))[0]._id;
  const abierto = ok(await api('caja', 'GET', '/pos/arranque/' + caja1)).turno;
  ctx.co.t = abierto?._id || ok(await api('caja', 'POST', '/turnos', { caja: caja1, base: 100000 }))._id;
  const p = ctx.co.p('Arroz');
  const v = ok(await vender('co', 'caja', [{ producto: p._id, cantidad: 3 }], [
    { medio: 'datafono', monto: 5000, referencia: 'AUT-111' }, { medio: 'datafono', monto: 5000, referencia: 'AUT-222' },
    { medio: 'efectivo', monto: 3 * p.precio - 10000, recibido: 10000 },
  ])).venta;
  assert.equal(v.pagos.length, 3);
  assert.deepEqual(v.pagos.filter(x => x.medio === 'datafono').map(x => x.referencia), ['AUT-111', 'AUT-222']);
  no(await vender('co', 'caja', [{ producto: p._id, cantidad: 1 }], [{ medio: 'datafono', monto: 1000 }, { medio: 'efectivo', monto: 1000 }]), 409); // no cuadra
});

test('cajas: impresión con el plugin de Windows exige el nombre de la impresora y un plugin local', async () => {
  const caja = (ok(await api('admin', 'GET', '/cajas')))[0];
  no(await api('admin', 'PUT', `/cajas/${caja._id}`, { impresora: { modo: 'plugin' } }), 400);
  no(await api('admin', 'PUT', `/cajas/${caja._id}`, { impresora: { modo: 'plugin', nombre: 'POS_PRINTER', pluginUrl: 'http://otro-servidor.com:4567' } }), 400);
  const r = ok(await api('admin', 'PUT', `/cajas/${caja._id}`, { impresora: { modo: 'plugin', nombre: 'POS_PRINTER', pluginUrl: 'http://localhost:4567', abrirCajon: true, automatica: false } }));
  assert.equal(r.impresora.modo, 'plugin'); assert.equal(r.impresora.nombre, 'POS_PRINTER'); assert.equal(r.impresora.automatica, false); assert.equal(r.impresora.abrirCajon, true);
  ok(await api('admin', 'PUT', `/cajas/${caja._id}`, { impresora: { modo: 'navegador', automatica: true } }));
});

test('promociones: exclusiones, protección del margen y resultados', async () => {
  const Motor = require('../../frontend/assets/js/motor');
  const ahora = { fecha: '2026-12-01', hora: '14:30', dia: 2 }; // martes 2:30 p. m.
  const feliz = { _id: 'f1', nombre: 'Hora feliz', tipo: 'porcentaje', valor: 10, alcance: 'todo', horaDesde: '14:00', horaHasta: '15:00', excluirCategorias: ['cig'], activo: true };
  const martes = { _id: 'm1', nombre: 'Martes de verduras', tipo: 'porcentaje', valor: 20, alcance: 'categoria', objetivos: ['ver'], excluirProductos: ['papa'], dias: [2], activo: true };
  const lin = (producto, categoria) => ({ producto, categoria, nombre: producto, cantidad: 1, precioUnitario: 1000, impuestoTipo: 'excluido' });
  const c = Motor.calcular([lin('tomate', 'ver'), lin('papa', 'ver'), lin('marlboro', 'cig'), lin('arroz', 'gra')], { decimales: 0, promociones: [feliz, martes], ahora });
  const d = Object.fromEntries(c.lineas.map(l => [l.producto, [l.descuento, l.promocion?.nombre || '']]));
  assert.deepEqual(d.tomate, [200, 'Martes de verduras'], 'gana la mejor: 20% del martes');
  assert.deepEqual(d.papa, [100, 'Hora feliz'], 'excluida del martes, le aplica la hora feliz');
  assert.deepEqual(d.marlboro, [0, ''], 'cigarrillos excluidos de la hora feliz');
  assert.deepEqual(d.arroz, [100, 'Hora feliz']);
  assert.equal(Motor.calcular([lin('arroz', 'gra')], { decimales: 0, promociones: [feliz], ahora: { ...ahora, hora: '15:01' } }).lineas[0].descuento, 0, 'fuera de la hora feliz');

  // Protección del margen (en la demo el costo es el 70% del precio)
  const r40 = ok(await api('admin', 'POST', '/promociones/revisar', { tipo: 'porcentaje', valor: 40, alcance: 'todo' }));
  assert.ok(r40.productos > 0 && r40.totalBajoCosto > 0 && r40.bajoCosto[0].precioPromo < r40.bajoCosto[0].costo);
  const r10 = ok(await api('admin', 'POST', '/promociones/revisar', { tipo: 'porcentaje', valor: 10, alcance: 'todo' }));
  assert.equal(r10.totalBajoCosto, 0);
  const gas = ctx.co.p('Gaseosa');
  const rEx = ok(await api('admin', 'POST', '/promociones/revisar', { tipo: 'porcentaje', valor: 40, alcance: 'todo', excluirCategorias: [gas.categoria] }));
  assert.ok(rEx.productos < r40.productos, 'las exclusiones bajan los productos tocados');

  // Guardar con exclusiones y ver resultados
  const p = ok(await api('admin', 'POST', '/promociones', { nombre: 'Hora feliz prueba', tipo: 'porcentaje', valor: 10, alcance: 'todo', excluirCategorias: [gas.categoria], horaDesde: '14:00', horaHasta: '15:00', activo: false }));
  assert.equal(String(p.excluirCategorias[0]), String(gas.categoria));
  no(await api('admin', 'POST', '/promociones', { nombre: 'Mal', tipo: 'porcentaje', valor: 10, alcance: 'todo', horaDesde: '15:00', horaHasta: '14:00' }), 400);
  const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
  await M('Venta').collection.insertOne({ empresa: e._id, numero: 'V-PROMO1', estado: 'completada', fecha: new Date(), total: 1800,
    items: [{ producto: gas._id, nombre: 'X', cantidad: 2, total: 1800, base: 1800, costo: 1400, descuento: 200, descuentoPromo: 200, promocion: 'Hora feliz prueba', promocionId: new (require('mongoose').Types.ObjectId)(p._id) }, { producto: gas._id, nombre: 'Sin promo', cantidad: 1, total: 1000, base: 1000, costo: 700 }] });
  const res = ok(await api('admin', 'GET', `/promociones/${p._id}/resultados`));
  assert.deepEqual([res.resumen.tiquetes, res.resumen.unidades, res.resumen.total, res.resumen.descuento, res.resumen.utilidad], [1, 2, 1800, 200, 400]);
  assert.equal(res.porDia.length, 1);
  no(await api('caja', 'GET', `/promociones/${p._id}/resultados`), 403);
});

test('datáfono Bold: llave, terminales, cobro al datáfono, webhook firmado, consulta de respaldo y aprobado tarde', async () => {
  const llamadas = []; let notif = [];
  const bold = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      llamadas.push({ m: req.method, u: req.url, auth: req.headers.authorization, body: b ? JSON.parse(b) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.headers.authorization !== 'x-api-key llave-prueba') { res.statusCode = 401; return res.end('{}'); }
      if (req.url === '/payments/binded-terminals') return res.end(JSON.stringify({ payload: { available_terminals: [{ terminal_model: 'N86', terminal_serial: 'N860W000001', status: 'BINDED', name: 'SPRO0001' }] }, errors: [] }));
      if (req.url === '/payments/payment-methods') return res.end(JSON.stringify({ payload: { payment_methods: [{ name: 'POS', enabled: true }] }, errors: [] }));
      if (req.url === '/payments/app-checkout') { res.statusCode = 201; return res.end(JSON.stringify({ payload: { integration_id: 'int-1' }, errors: [] })); }
      if (req.url.startsWith('/payments/webhook/notifications/')) return res.end(JSON.stringify({ notifications: notif }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => bold.listen(0, r));
  process.env.BOLD_API_URL = `http://127.0.0.1:${bold.address().port}`;
  try {
    const raiz = base.replace('/api/v1', '');
    const e = await M('Empresa').findOne({ slug: 'orbita' }).lean();
    no(await api('mx', 'PUT', '/dispositivos/bold', { llave: 'x' }), 400);                 // solo Colombia
    no(await api('admin', 'PUT', '/dispositivos/bold', { correo: 'sin-arroba.com' }), 400);
    ok(await api('admin', 'PUT', '/dispositivos/bold', { correo: 'ventas.sistemas@soluciones.co' })); // con "s" y puntos
    const g = ok(await api('admin', 'PUT', '/dispositivos/bold', { llave: 'llave-prueba', secreto: 'secreto-bold', ambiente: 'pruebas', correo: 'Vendedor@Orbita.demo' }));
    assert.equal(g.terminales[0].serial, 'N860W000001');
    const v = ok(await api('admin', 'GET', '/dispositivos/bold'));
    assert.deepEqual([v.llaveConfigurada, v.secretoConfigurado, v.correo, v.webhook], [true, true, 'vendedor@orbita.demo', `https://app.katupos.test/api/v1/bold/webhook/${e._id}`]);
    assert.ok(!JSON.stringify(v).includes('llave-prueba'));
    const t = ok(await api('admin', 'GET', '/dispositivos/bold/terminales'));
    const d = ok(await api('admin', 'POST', '/dispositivos', { nombre: 'Bold 1', tipo: 'terminal', proveedor: 'bold', serial: t.terminales[0].serial, modelo: 'N86', caja: ctx.co.caja._id }));
    assert.ok(!d.secret);
    no(await api('admin', 'POST', '/dispositivos', { nombre: 'Bold 2', tipo: 'terminal', proveedor: 'bold', serial: 'N860W000001' }), 400);

    // Cobro: va al datáfono con nuestra referencia e impuestos
    const c = ok(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'datafono', monto: 13500, impuestos: { iva: 1900, inc: 0 } }));
    assert.equal(c.cancelableEnEquipo, true);
    const env = llamadas.find(x => x.u === '/payments/app-checkout').body;
    assert.deepEqual([env.amount.total_amount, env.amount.currency, env.amount.taxes, env.terminal_serial, env.reference, env.user_email, env.payment_method], [13500, 'COP', [{ type: 'VAT', value: 1900 }], 'N860W000001', c.referencia, 'vendedor@orbita.demo', 'POS']);
    no(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'datafono', monto: 500 }), 409);   // un cobro a la vez

    // Webhook: firma = HMAC-SHA256 hex del cuerpo en Base64
    const enviar = (n, llave = 'secreto-bold') => { const cuerpo = JSON.stringify(n); return fetch(`${raiz}/api/v1/bold/webhook/${e._id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bold-signature': crypto.createHmac('sha256', llave).update(Buffer.from(cuerpo).toString('base64')).digest('hex') }, body: cuerpo }); };
    const notificacion = (ref, type = 'SALE_APPROVED') => ({ id: uuid(), type, subject: 'PAY1', source: '/payments', spec_version: '1.0', data: { payment_id: 'PAY1', metadata: { reference: ref }, amount: { total: 11900 }, approval_number: '123456', payment_method: 'CARD', card: { brand: 'VISA', masked_pan: '451732******0019' }, integration: 'API_INTEGRATIONS' } });
    assert.equal((await enviar(notificacion(c.referencia), 'otra')).status, 400);
    assert.equal(ok(await api('caja', 'GET', '/cobros/' + c._id)).estado, 'pendiente');
    assert.equal((await enviar(notificacion(c.referencia))).status, 200);
    await new Promise(r => setTimeout(r, 100));
    const a = ok(await api('caja', 'GET', '/cobros/' + c._id));
    assert.deepEqual([a.estado, a.autorizacion, a.detalle], ['aprobado', '123456', 'VISA ****0019']);
    assert.equal((await enviar(notificacion(c.referencia))).status, 200);                    // duplicado: no pasa nada
    const venta = ok(await vender('co', 'caja', [{ producto: ctx.co.p('Café')._id, cantidad: 1 }], [{ medio: 'datafono', monto: 13500, cobro: c._id, referencia: a.autorizacion }])).venta;
    assert.equal(venta.pagos[0].referencia, '123456');

    // Consulta de respaldo (sin webhook): Bold devuelve la notificación por referencia
    const c2 = ok(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'datafono', monto: 5000 }));
    notif = [notificacion(c2.referencia, 'SALE_REJECTED')];
    assert.equal(ok(await api('caja', 'GET', '/cobros/' + c2._id)).estado, 'rechazado');
    assert.ok(llamadas.some(x => x.u.startsWith(`/payments/webhook/notifications/${c2.referencia}`) && x.u.includes('is_external_reference=true')));

    // Cancelado en la caja pero aprobado después en el datáfono: queda para revisar
    const c3 = ok(await api('caja', 'POST', '/cobros', { caja: ctx.co.caja._id, medio: 'datafono', monto: 7000 }));
    notif = [];
    assert.equal(ok(await api('caja', 'POST', `/cobros/${c3._id}/cancelar`)).estado, 'cancelado');
    assert.equal((await enviar(notificacion(c3.referencia))).status, 200);
    await new Promise(r => setTimeout(r, 100));
    const tarde = ok(await api('admin', 'GET', '/dispositivos/bold/aprobados-tarde'));
    assert.deepEqual(tarde.map(x => x.referencia), [c3.referencia]);
    assert.equal(ok(await api('caja', 'GET', '/cobros/' + c3._id)).estado, 'cancelado');
  } finally { bold.close(); delete process.env.BOLD_API_URL; }
});

test('domicilios con datáfono Bold: se toma al iniciar el día, el cliente paga con tarjeta en la puerta y pide factura a su nombre', async () => {
  let notif = [];
  const bold = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }).on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/payments/app-checkout') { res.statusCode = 201; return res.end(JSON.stringify({ payload: { integration_id: 'int-d' }, errors: [] })); }
      if (req.url.startsWith('/payments/webhook/notifications/')) return res.end(JSON.stringify({ notifications: notif }));
      res.end(JSON.stringify({ payload: { available_terminals: [] } }));
    });
  });
  await new Promise(r => bold.listen(0, r));
  process.env.BOLD_API_URL = `http://127.0.0.1:${bold.address().port}`;
  try {
    ok(await api('admin', 'PUT', '/dispositivos/bold', { llave: 'llave-prueba', ambiente: 'pruebas', correo: 'ventas@orbita.demo' }));
    const d = ok(await api('admin', 'POST', '/dispositivos', { nombre: 'Bold moto 1', tipo: 'terminal', proveedor: 'bold', serial: 'N860W000099', modelo: 'N86', domicilios: true }));
    assert.equal((await M('Dispositivo').findById(d._id).lean()).domicilios, true);

    // Pedido en efectivo, en camino
    const leche = ctx.co.p('Leche');
    const p = ok(await api('cli', 'POST', '/tienda/t/orbita/pedidos', { uuid: uuid(), contacto: {}, entrega: { direccion: 'Calle 2', lat: 4.6520, lng: -74.0628 }, medioPago: 'efectivo', items: [{ producto: leche._id, cantidad: 1 }] }));
    for (const e of ['preparando', 'listo']) ok(await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: e }));
    ok(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/tomar`));
    ok(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/salir`));

    // Sin datáfono tomado no puede cobrar; lo toma al iniciar el día
    no(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/cobro`), 400);
    let ini = ok(await api('domi', 'GET', '/domiciliario/inicio'));
    assert.deepEqual([ini.datafono.mio, ini.datafono.libres.map(x => x.nombre)], [null, ['Bold moto 1']]);
    ok(await api('domi', 'POST', '/domiciliario/datafono/tomar', { dispositivo: d._id }));
    ini = ok(await api('domi', 'GET', '/domiciliario/inicio'));
    assert.equal(ini.datafono.mio.nombre, 'Bold moto 1');
    assert.equal(ok(await api('admin', 'GET', '/dispositivos')).find(x => x._id === d._id).usuario.nombre, ini.usuario.nombre);
    // La asignación de ayer ya no vale: queda libre
    await M('Dispositivo').updateOne({ _id: d._id }, { tomadoEn: new Date(Date.now() - 36 * 3600000) });
    assert.equal(ok(await api('domi', 'GET', '/domiciliario/inicio')).datafono.mio, null);
    ok(await api('domi', 'POST', '/domiciliario/datafono/tomar', { dispositivo: d._id }));

    // El cliente iba a pagar en efectivo pero paga con tarjeta
    const c = ok(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/cobro`));
    assert.equal(c.monto, p.total);
    no(await api('domi', 'POST', '/domiciliario/datafono/devolver'), 409);       // cobro en curso
    notif = [{ type: 'SALE_APPROVED', data: { payment_id: 'PD1', metadata: { reference: c.referencia }, approval_number: '777888', card: { brand: 'MASTERCARD', masked_pan: '5555******4444' } } }];
    const a = ok(await api('domi', 'GET', `/domiciliario/cobros/${c._id}`));
    assert.deepEqual([a.estado, a.autorizacion], ['aprobado', '777888']);
    const ped = await M('Pedido').findById(p._id).lean();
    assert.deepEqual([ped.pagado, ped.tipoPago, ped.medioPago], [true, 'datafono', 'datafono']);

    // Entrega con factura a nombre del cliente
    const seg = ok(await api('', 'GET', '/publico/seguimiento/' + p.seguimiento));
    no(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/entregar`, { pin: seg.pin, adquiriente: { tipoDocumento: ctx.co.pais.tiposDocumento[0].codigo, documento: '', nombre: 'X' } }), 400);
    no(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/entregar`, { pin: seg.pin, adquiriente: { tipoDocumento: ctx.co.pais.tiposDocumento[0].codigo, documento: '123', nombre: 'X', correo: 'malo' } }), 400);
    const ad = { tipoDocumento: ctx.co.pais.tiposDocumento[0].codigo, documento: '1010123456', nombre: 'Sofía Gómez', correo: 'sofia.gomez@correo.co' };
    ok(await api('domi', 'POST', `/domiciliario/pedidos/${p._id}/entregar`, { pin: seg.pin, adquiriente: ad }));
    const fin = await M('Pedido').findById(p._id).lean();
    const v = await M('Venta').findById(fin.venta).lean();
    assert.deepEqual([v.pagos[0].medio, v.pagos[0].referencia, String(v.pagos[0].cobro), v.adquiriente.documento, v.adquiriente.correo], ['datafono', '777888', c._id, '1010123456', 'sofia.gomez@correo.co']);
    assert.equal(fin.liquidado, true);                                            // no suma al efectivo del domiciliario
    assert.equal((await M('Cobro').findById(c._id).lean()).ventaUuid, `pedido-${p._id}`);

    ok(await api('domi', 'POST', '/domiciliario/datafono/devolver'));
    assert.equal(ok(await api('domi', 'GET', '/domiciliario/inicio')).datafono.libres.length, 1);
  } finally { bold.close(); delete process.env.BOLD_API_URL; }
});

test('direcciones: limpieza de la nomenclatura colombiana', () => {
  const { normalizar } = require('../utils/geocodificar');
  assert.equal(normalizar('Cra 7 # 45-10'), 'Carrera 7 45-10');
  assert.equal(normalizar('Ak 68 # 22 - 10'), 'Avenida Carrera 68 22-10');
  assert.equal(normalizar('Av. Cll 26 No. 59-51'), 'Avenida Calle 26 59-51');
  assert.equal(normalizar('Dg 82 B # 15 - 30 apto 301'), 'Diagonal 82 B 15-30');
  assert.equal(normalizar('Calle 45 #12-30, Torre 2 apto 504', { conNumeral: true }), 'Calle 45 # 12-30');
  assert.equal(normalizar('Tv 5 Bis # 3-20'), 'Transversal 5 Bis 3-20');
});

test('direcciones: Google vía el servidor (sugerir, lugar, buscar, inversa) sin exponer la llave', async () => {
  const http = require('http'), geo = require('../utils/geocodificar');
  const vistos = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
      vistos.push({ url: req.url, llave: req.headers['x-goog-api-key'], mask: req.headers['x-goog-fieldmask'], body: b ? JSON.parse(b) : null });
      const json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
      if (req.url.startsWith('/places/v1/places:autocomplete')) return json({ suggestions: [{ placePrediction: { placeId: 'ChIJ_lugar_123', text: { text: 'Calle 45 #12-30, Bogotá' }, structuredFormat: { mainText: { text: 'Calle 45 #12-30' }, secondaryText: { text: 'Bogotá, Colombia' } }, types: ['street_address'] } }] });
      if (req.url.startsWith('/places/v1/places/ChIJ_lugar_123')) return json({ location: { latitude: 4.6321, longitude: -74.0662 }, formattedAddress: 'Cl. 45 #12-30, Bogotá, Colombia', shortFormattedAddress: 'Cl. 45 #12-30', types: ['street_address'] });
      const u = new URL(req.url, 'http://x');
      if (u.searchParams.get('latlng')) return json({ status: 'OK', results: [{ formatted_address: 'Cl. 46 #12-10, Bogotá, Colombia', geometry: { location: { lat: 4.6330, lng: -74.0660 }, location_type: 'ROOFTOP' } }] });
      return json({ status: 'OK', results: [{ formatted_address: 'Carrera 7 45-10, Bogotá, Colombia', geometry: { location: { lat: 4.6311, lng: -74.0650 }, location_type: 'RANGE_INTERPOLATED' } }] });
    });
  });
  await new Promise(r => srv.listen(0, r));
  const b = 'http://127.0.0.1:' + srv.address().port;
  Object.assign(process.env, { GOOGLE_MAPS_API_KEY: 'llave-secreta-google', GOOGLE_PLACES_URL: b + '/places/v1', GOOGLE_GEOCODE_URL: b + '/geocode' });
  geo._reiniciar();
  try {
    const sesion = '0b3c8f8e-1f2a-4d5b-9c6d-7e8f9a0b1c2d';
    // Público (tienda / app): sugerencias en Colombia, cerca del cliente
    const s = ok(await api('', 'GET', `/geo/publico/sugerir?q=${encodeURIComponent('Cll 45 # 12-30')}&pais=CO&lat=4.65&lng=-74.06&sesion=${sesion}`));
    assert.deepEqual(s.map(x => [x.id, x.principal, x.precision]), [['ChIJ_lugar_123', 'Calle 45 #12-30', 'exacta']]);
    const ac = vistos.find(v => v.url.includes('autocomplete'));
    assert.equal(ac.llave, 'llave-secreta-google');
    assert.deepEqual([ac.body.input, ac.body.sessionToken, ac.body.includedRegionCodes], ['Calle 45 # 12-30', sesion, ['co']]);
    assert.equal(ac.body.locationBias.circle.center.latitude, 4.65);
    // Detalle del lugar con la misma sesión y solo campos básicos
    const l = ok(await api('', 'GET', `/geo/publico/lugar/ChIJ_lugar_123?sesion=${sesion}`));
    assert.deepEqual([l.lat, l.lng, l.precision, l.corta], [4.6321, -74.0662, 'exacta', 'Cl. 45 #12-30']);
    const de = vistos.find(v => v.url.startsWith('/places/v1/places/ChIJ'));
    assert.ok(de.url.includes('sessionToken=' + sesion)); assert.ok(!/displayName|rating|photos/.test(de.mask));
    // Búsqueda exacta: interpolado sobre la calle → aviso de ajustar el pin
    const [e] = ok(await api('', 'GET', '/geo/publico/buscar?q=' + encodeURIComponent('Cra 7 # 45-10') + '&pais=CO'));
    assert.deepEqual([e.lat, e.precision], [4.6311, 'calle']);
    assert.ok(vistos.some(v => new URL(v.url, 'http://x').searchParams.get('components') === 'country:CO'));
    // Inversa (al mover el pin)
    const inv = ok(await api('', 'GET', '/geo/publico/inversa?lat=4.633&lng=-74.066'));
    assert.equal(inv.corta, 'Cl. 46 #12-10, Bogotá');
    // Caché: repetir no vuelve a llamar a Google
    const n = vistos.length;
    ok(await api('', 'GET', '/geo/publico/buscar?q=' + encodeURIComponent('Cra 7 # 45-10') + '&pais=CO'));
    assert.equal(vistos.length, n);
    // La llave nunca viaja en las respuestas
    assert.ok(!JSON.stringify([s, l, e, inv]).includes('llave-secreta'));
    // Validaciones y permisos
    no(await api('', 'GET', '/geo/publico/sugerir?q=Calle%2045&pais=ZZ'), 400);
    no(await api('', 'GET', '/geo/publico/inversa?lat=abc&lng=1'), 400);
    no(await api('', 'GET', '/geo/sugerir?q=Calle%2045'), 401);           // el panel pide sesión
    assert.deepEqual(ok(await api('admin', 'GET', '/geo/sugerir?q=ab')), []); // muy corta: no consulta
    ok(await api('caja', 'GET', '/geo/buscar?q=' + encodeURIComponent('Cra 7 # 45-10')));
    // Si Google falla, error claro (sin detalles internos)
    process.env.GOOGLE_GEOCODE_URL = b.replace(/:\d+$/, ':1') + '/geocode'; geo._reiniciar();
    const f = await api('admin', 'GET', '/geo/buscar?q=' + encodeURIComponent('Calle 80 # 10-20'));
    assert.equal(f.s, 502); assert.match(f.error, /no respondió/);
  } finally {
    ['GOOGLE_MAPS_API_KEY', 'GOOGLE_PLACES_URL', 'GOOGLE_GEOCODE_URL'].forEach(k => delete process.env[k]);
    geo._reiniciar(); srv.close();
  }
});

test('mapas: la llave web se entrega, la del servidor nunca', async () => {
  process.env.GOOGLE_MAPS_API_KEY = 'llave-servidor-secreta';
  try {
    assert.equal(ok(await api('', 'GET', '/geo/publico/mapa')).google, null);        // sin llave web: OpenStreetMap
    process.env.GOOGLE_MAPS_WEB_KEY = 'llave-web-publica';
    const r = await api('', 'GET', '/geo/publico/mapa');
    assert.equal(ok(r).google, 'llave-web-publica');
    assert.ok(!JSON.stringify(r).includes('llave-servidor-secreta'));
  } finally { delete process.env.GOOGLE_MAPS_API_KEY; delete process.env.GOOGLE_MAPS_WEB_KEY; }
});

test('domicilios: impresora aparte de las cajas y orden con el QR de la ruta', async () => {
  const e = ok(await api('admin', 'PUT', '/configuracion', { domicilios: { impresora: { modo: 'plugin', nombre: 'POS-80 Domicilios', pluginUrl: 'http://localhost:4567', ancho: '58', automatica: false } } }));
  assert.deepEqual(e.domicilios.impresora, { modo: 'plugin', nombre: 'POS-80 Domicilios', pluginUrl: 'http://localhost:4567', ancho: 58, automatica: false });
  assert.equal(e.domicilios.minutosPreparacion, 20);                                    // no pisa lo demás
  no(await api('admin', 'PUT', '/configuracion', { domicilios: { impresora: { pluginUrl: 'http://192.168.1.9:4567' } } }), 400);
  no(await api('admin', 'PUT', '/configuracion', { domicilios: { impresora: { modo: 'agente' } } }), 400);
  ok(await api('admin', 'PUT', '/configuracion', { domicilios: { impresora: { modo: 'navegador', automatica: true } } }));

  const leche = ctx.co.p('Leche');
  const p = ok(await api('cli', 'POST', '/tienda/t/orbita/pedidos', { uuid: uuid(), contacto: {}, entrega: { direccion: 'Calle 3', lat: 4.6521, lng: -74.0629 }, medioPago: 'efectivo', items: [{ producto: leche._id, cantidad: 1 }] }));
  const d = ok(await api('admin', 'GET', '/pedidos/' + p._id));
  assert.ok(d.qrRuta.startsWith('data:image/png;base64,'));
  assert.equal(d.pin, undefined);                                                        // la orden nunca trae el PIN
  ok(await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: 'cancelado', motivo: 'prueba' }));
});

test('cuenta de la app: datos de factura, unión con la ficha de la tienda y edición', async () => {
  const CC = ctx.co.pais.tiposDocumento[0].codigo, leche = ctx.co.p('Leche');
  let nIp = 0;   // cada pedido desde otra IP: el límite de pedidos por IP no es lo que se prueba aquí
  const reg = b => api('', 'POST', '/tienda/cuenta/registro', { pais: 'CO', password: 'clave1234', aceptaDatos: true, tipoDocumento: CC, ...b });
  const pedir = (token, extra = {}) => fetch(base + '/tienda/t/orbita/pedidos', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.9.9.' + (++nIp) }, body: JSON.stringify({ uuid: uuid(), contacto: {}, entrega: { direccion: 'Calle 4', lat: 4.6521, lng: -74.0629 }, medioPago: 'efectivo', items: [{ producto: leche._id, cantidad: 1 }], ...extra }) }).then(r => r.json());
  assert.ok(ok(await api('', 'GET', '/tienda/paises')).find(p => p.codigo === 'CO').tiposDocumento.length);

  // El registro pide los datos de la factura electrónica
  no(await reg({ nombre: 'Ana Gil', telefono: '3150000001', documento: '1020', correo: '' }), 400);

  // 1) Ficha creada en el admin con el mismo celular y sin puntos: el pedido usa esa ficha
  const admin1 = ok(await api('admin', 'POST', '/clientes', { nombre: 'Ana Gil', telefono: '+57 315 000 0001' }));
  const ana = ok(await reg({ nombre: 'ana gil', telefono: '3150000001', documento: '1.020.304', correo: 'Ana@Correo.co' }));
  assert.deepEqual([ana.cuenta.documento, ana.cuenta.correo, ana.cuenta.datosCompletos], ['1020304', 'ana@correo.co', true]);
  const p1 = ok(await pedir(ana.token));
  const pe1 = await M('Pedido').findById(p1._id).lean();
  assert.equal(String(pe1.cliente), admin1._id);
  assert.deepEqual(pe1.adquiriente, { tipoDocumento: CC, documento: '1020304', nombre: 'Ana Gil', correo: 'ana@correo.co' });   // factura a su nombre
  const f1 = await M('Cliente').findById(admin1._id).lean();
  assert.deepEqual([String(f1.cuenta), f1.documento, f1.correo], [ana.cuenta._id, '1020304', 'ana@correo.co']);
  assert.equal((await M('Cliente').find({ empresa: f1.empresa }).lean()).filter(c => c.telefono.replace(/\D/g, '').endsWith('3150000001')).length, 1);                                    // sin duplicado
  // Puede pedir como consumidor final
  assert.equal((await M('Pedido').findById(ok(await pedir(ana.token, { consumidorFinal: true }))._id).lean()).adquiriente, undefined);

  // 2) Mismo celular pero la ficha tiene puntos: no se une sola (se une en la caja con el QR)
  const admin2 = ok(await api('admin', 'POST', '/clientes', { nombre: 'Luis Paz', telefono: '3150000002' }));
  await M('Cliente').updateOne({ _id: admin2._id }, { puntos: 500 });
  const luis = ok(await reg({ nombre: 'Luis Paz', telefono: '3150000002', documento: '7788990', correo: 'luis@correo.co' }));
  const pe2 = await M('Pedido').findById(ok(await pedir(luis.token))._id).lean();
  assert.notEqual(String(pe2.cliente), admin2._id);
  // 3) …salvo que también coincida el documento
  const admin3 = ok(await api('admin', 'POST', '/clientes', { nombre: 'Eva Ríos', telefono: '3150000003', tipoDocumento: CC, documento: '5544332' }));
  await M('Cliente').updateOne({ _id: admin3._id }, { puntos: 900 });
  const eva = ok(await reg({ nombre: 'Eva Ríos', telefono: '3150000003', documento: '5544332', correo: 'eva@correo.co' }));
  assert.equal(String((await M('Pedido').findById(ok(await pedir(eva.token))._id).lean()).cliente), admin3._id);

  // Edita sus datos desde la app: se copian a su ficha en la tienda (el celular no cambia)
  tk.ana = ana.token;
  no(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: 'Ana Gil', tipoDocumento: CC, documento: '1020304', correo: 'malo' }), 400);
  no(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: 'Ana Gil', tipoDocumento: CC, documento: '', correo: 'ana@correo.co' }), 400);
  no(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: 'Ana Gil', tipoDocumento: 'XX', documento: '102030', correo: 'ana@correo.co' }), 400);
  no(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: '', tipoDocumento: CC, documento: '102030', correo: 'ana@correo.co' }), 400);
  const ed = ok(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: 'ana maría gil', tipoDocumento: CC, documento: '1020305', correo: 'ana.gil@correo.co', telefono: '3000000000' }));
  assert.deepEqual([ed.nombre, ed.documento, ed.correo, ed.telefono], ['Ana María Gil', '1020305', 'ana.gil@correo.co', '3150000001']);
  const f1b = await M('Cliente').findById(admin1._id).lean();
  assert.deepEqual([f1b.nombre, f1b.documento, f1b.correo], ['Ana María Gil', '1020305', 'ana.gil@correo.co']);
  // Si ese documento ya es de otro cliente de la tienda, no se lo quita
  const ed2 = ok(await api('ana', 'PUT', '/tienda/cuenta/datos', { nombre: 'Ana María Gil', tipoDocumento: CC, documento: '5544332', correo: 'ana.gil@correo.co' }));
  assert.equal(ed2.documento, '5544332');
  assert.equal((await M('Cliente').findById(admin1._id).lean()).documento, '1020305');
  for (const p of await M('Pedido').find({ telefono: { $exists: false }, 'contacto.telefono': /^3150000/ }).lean()) await api('admin', 'PUT', `/pedidos/${p._id}/estado`, { estado: 'cancelado', motivo: 'prueba' });
});

test('cuenta de la app: olvidé mi contraseña (código al correo)', async () => {
  const datos = { pais: 'CO', telefono: '301 555 7788' };
  const r1 = ok(await api('', 'POST', '/tienda/cuenta/olvide', datos));
  const r2 = ok(await api('', 'POST', '/tienda/cuenta/olvide', { pais: 'CO', telefono: '3009998877' }));   // no existe
  assert.equal(r1.mensaje, r2.mensaje);                                                                       // no revela quién tiene cuenta
  const c = await M('CuentaCliente').findOne({ telefono: '3015557788' }).select('+recuperacion').lean();
  assert.ok(c.recuperacion.hash && c.recuperacion.vence > new Date());
  // El código real no se puede leer: se pone uno conocido con el mismo cálculo
  const hash = require('crypto').createHash('sha256').update(`${c._id}:123456`).digest('hex');
  await M('CuentaCliente').updateOne({ _id: c._id }, { 'recuperacion.hash': hash });
  no(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '654321', password: 'nuevaClave9' }), 400);
  no(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '123456', password: 'corta' }), 400);
  const ok1 = ok(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '123456', password: 'nuevaClave9' }));
  assert.ok(ok1.token && ok1.cuenta.telefono === '3015557788');
  no(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '123456', password: 'otraClave99' }), 400);   // un solo uso
  ok(await api('', 'POST', '/tienda/cuenta/login', { ...datos, password: 'nuevaClave9' }));
  no(await api('', 'POST', '/tienda/cuenta/login', { ...datos, password: 'clave1234' }), 401);
  // 5 intentos fallidos invalidan el código
  ok(await api('', 'POST', '/tienda/cuenta/olvide', datos));
  await M('CuentaCliente').updateOne({ _id: c._id }, { 'recuperacion.hash': hash });
  for (let i = 0; i < 5; i++) no(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '000000', password: 'nuevaClave9' }), 400);
  no(await api('', 'POST', '/tienda/cuenta/restablecer', { ...datos, codigo: '123456', password: 'nuevaClave9' }), 400);
});

test('clientes: unir fichas duplicadas (la del admin y la de la app con compras)', async () => {
  const CC = ctx.co.pais.tiposDocumento[0].codigo;
  const A = ok(await api('admin', 'POST', '/clientes', { nombre: 'Rosa Díaz', telefono: '316 777 8899', tipoDocumento: CC, documento: '39888777' }));
  const cuenta = await M('CuentaCliente').create({ pais: 'CO', nombre: 'Rosa Díaz', telefono: '3167778899', correo: 'rosa@correo.co', password: 'clave1234', codigo: 'KC-ROSA000001' });
  const B = (await M('Cliente').create({ empresa: A.empresa, nombre: 'Rosa Díaz', telefono: '3167778899', correo: 'rosa@correo.co', cuenta: cuenta._id, compras: 2, totalComprado: 50000, puntos: 120, xp: 120 })).toObject();
  await M('MovimientoPuntos').create({ empresa: A.empresa, cliente: B._id, puntos: 120, tipo: 'compra', detalle: 'Compra por la app' });
  // Vincular app no sirve: la ficha de la app ya tiene compras
  assert.match(no(await api('admin', 'POST', `/clientes/${A._id}/vincular-app`, { codigo: 'KC-ROSA000001' }), 409).error, /Unir con otro cliente/);
  // La ficha muestra el posible duplicado
  assert.deepEqual(ok(await api('admin', 'GET', '/clientes/' + A._id)).duplicados.map(x => String(x._id)), [String(B._id)]);
  no(await api('caja', 'POST', `/clientes/${A._id}/unir`, { otro: B._id }), 403);       // solo el administrador
  const U = ok(await api('admin', 'POST', `/clientes/${A._id}/unir`, { otro: B._id }));
  assert.deepEqual([String(U.cuenta), U.compras, U.totalComprado, U.puntos, U.correo, U.documento], [String(cuenta._id), 2, 50000, 120, 'rosa@correo.co', '39888777']);
  const b = await M('Cliente').findById(B._id).lean();
  assert.deepEqual([b.activo, String(b.unidoA), b.cuenta], [false, A._id, undefined]);
  assert.equal(await M('MovimientoPuntos').countDocuments({ cliente: A._id }), 1);
  assert.ok(!ok(await api('admin', 'GET', '/clientes?q=Rosa')).items.some(x => String(x._id) === String(B._id)));   // ya no se lista
  // Desde ahora la app pide con la ficha que quedó
  const p = await require('../utils/pedidos').clienteDeCuenta({ _id: A.empresa }, cuenta.toObject());
  assert.equal(String(p._id), A._id);
  // Documentos distintos: no son la misma persona
  const C = ok(await api('admin', 'POST', '/clientes', { nombre: 'Rosa D.', telefono: '3167778899', tipoDocumento: CC, documento: '11111111' }));
  no(await api('admin', 'POST', `/clientes/${A._id}/unir`, { otro: C._id }), 409);
});

test('clientes: la caja ofrece unir la app con la ficha que ya tenía el mismo celular', async () => {
  const viejo = ok(await api('caja', 'POST', '/clientes', { nombre: 'Marta Ruiz', telefono: '+57 312 444 5566' }));
  await M('Cliente').updateOne({ _id: viejo._id }, { compras: 7, puntos: 1200 });
  const reg = ok(await api('', 'POST', '/tienda/cuenta/registro', { pais: 'CO', nombre: 'marta ruiz', telefono: '3124445566', tipoDocumento: ctx.co.pais.tiposDocumento[0].codigo, documento: '52444555', correo: 'marta@correo.co', password: 'clave1234', aceptaDatos: true }));
  const codigo = ok(await fetch(base + '/tienda/cuenta/qr', { headers: { Authorization: 'Bearer ' + reg.token } }).then(r => r.json())).codigo;

  // Primera vez que muestra la app: ficha nueva + sugerencia de la vieja (mismo celular con otro formato)
  const [c] = ok(await api('caja', 'GET', '/clientes/buscar?q=' + codigo));
  assert.notEqual(c._id, viejo._id);
  assert.deepEqual([c.codigoApp, c.posiblesDuplicados.map(x => x._id)], [codigo, [viejo._id]]);
  // El cajero confirma: la app queda en la ficha vieja y la nueva (sin compras) se desactiva
  const u = ok(await api('caja', 'POST', `/clientes/${viejo._id}/vincular-app`, { codigo }));
  assert.equal(u.puntos, 1200);
  assert.equal((await M('Cliente').findById(c._id).lean()).activo, false);
  const [d] = ok(await api('caja', 'GET', '/clientes/buscar?q=' + codigo));
  assert.deepEqual([d._id, d.posiblesDuplicados.length], [viejo._id, 0]);
});
