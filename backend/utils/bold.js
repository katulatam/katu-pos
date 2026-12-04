// Datáfonos Bold (Colombia) por "API Integrations".
// Docs: https://developers.bold.co/api-integrations/integration y /webhook
//
// - El mismo host sirve pruebas y producción: lo decide la llave que se envía.
// - Katú envía el cobro al datáfono (POST /payments/app-checkout) con nuestra
//   referencia; el resultado llega por webhook (SALE_APPROVED / SALE_REJECTED)
//   y, de respaldo, por la consulta de notificaciones (con moderación: Bold
//   bloquea integraciones que consultan demasiado).
// - Bold no permite cancelar a distancia un cobro ya enviado al datáfono.
const crypto = require('crypto');
const axios = require('axios');
const Empresa = require('../models/Empresa');
const Cobro = require('../models/Cobro');
const { ErrorApi } = require('./contexto');

const urlBase = () => (process.env.BOLD_API_URL || 'https://integrations.api.bold.co').replace(/\/+$/, '');
const CONSULTA_CADA_MS = 8000;       // respaldo del webhook: máximo una consulta cada 8 s por cobro

async function config(empresaId) {
  const e = await Empresa.findById(empresaId).select('+bold.llave +bold.secreto').lean();
  return e?.bold || {};
}
function cliente(cfg) {
  if (!cfg.llave) throw new ErrorApi('Falta la llave de Bold (API Datáfono) en Kioscos y datáfonos', 400);
  return axios.create({ baseURL: urlBase(), timeout: 20000, headers: { Authorization: `x-api-key ${cfg.llave}`, 'Content-Type': 'application/json' } });
}
// Errores de Bold: { errors: [{ code: 'AP004', message: '...' }] }
function errorBold(e) {
  const err = e.response?.data?.errors?.[0];
  const textos = { AP003: 'Ese medio de pago no está activo en tu cuenta Bold', AP004: 'El datáfono no está vinculado a la cuenta Bold o no tiene activas las Conexiones API', AP005: 'Faltan datos para Bold', AP006: 'Bold rechazó el formato del cobro', AP002: 'Bold rechazó los impuestos del cobro' };
  if (e.response?.status === 401 || e.response?.status === 403) {
    const d = e.response.data, msg = typeof d === 'string' ? d : d?.message || d?.error || err?.message || '';
    return new ErrorApi(`Bold no aceptó la llave (HTTP ${e.response.status}${msg ? ': ' + String(msg).slice(0, 160) : ''}). Usa la llave de identidad de "API datáfono" (no la secreta ni la del botón de pagos)`, 400);
  }
  if (err) return new ErrorApi(`${textos[err.code] || 'Bold rechazó el cobro'} (${err.code}${err.message ? ': ' + err.message : ''})`, 400);
  return new ErrorApi('Bold no respondió. Intenta de nuevo o registra el pago a mano.', 502);
}
const llamar = async p => { try { return (await p).data; } catch (e) { console.error('[bold]', e.response?.status || '', JSON.stringify(e.response?.data || e.message).slice(0, 400)); throw errorBold(e); } };

async function terminales(empresaId, cfg) {
  const d = await llamar(cliente(cfg || await config(empresaId)).get('/payments/binded-terminals'));
  return (d?.payload?.available_terminals || []).map(t => ({ serial: t.terminal_serial, modelo: t.terminal_model, nombre: t.name, estado: t.status }));
}
async function metodos(empresaId, cfg) {
  const d = await llamar(cliente(cfg || await config(empresaId)).get('/payments/payment-methods'));
  return (d?.payload?.payment_methods || []).map(m => ({ nombre: m.name, activo: !!m.enabled }));
}

// impuestos: { iva, inc } en valor (prorrateados por la caja). Bold acepta VAT y CONSUMPTION por valor.
function taxes(imp = {}) {
  const t = [];
  if (imp.iva > 0) t.push({ type: 'VAT', value: imp.iva });
  if (imp.inc > 0) t.push({ type: 'CONSUMPTION', value: imp.inc });
  return t.length ? t : [{ type: 'VAT', value: 0 }];
}

async function crear(cobro, equipo) {
  const cfg = await config(cobro.empresa);
  if (!equipo?.serial) throw new ErrorApi('El datáfono Bold no tiene serial configurado');
  const body = {
    amount: { currency: 'COP', taxes: taxes(cobro.impuestos), tip_amount: 0, total_amount: cobro.monto },
    payment_method: cfg.metodo ?? 'POS',
    terminal_model: equipo.modelo || 'N86',
    terminal_serial: equipo.serial,
    reference: cobro.referencia,
    user_email: cfg.correo,
    description: `Venta ${cobro.referencia}`.slice(0, 60),
  };
  if (!body.user_email) throw new ErrorApi('Falta el correo del usuario Bold en Kioscos y datáfonos');
  const d = await llamar(cliente(cfg).post('/payments/app-checkout', body));
  return { detalle: d?.payload?.integration_id ? `Bold ${d.payload.integration_id}` : '' };
}

// Aplica una notificación (webhook o consulta) al cobro. Idempotente.
async function aplicar(empresaId, n) {
  const d = n?.data || {};
  const ref = d.metadata?.reference;
  if (!ref) return null;
  const cobro = await Cobro.findOne({ empresa: empresaId, referencia: ref, proveedor: 'bold' }).lean();
  if (!cobro) return null;
  const estado = { SALE_APPROVED: 'aprobado', SALE_REJECTED: 'rechazado' }[n.type];
  if (!estado) return cobro;   // anulaciones: se registran en el panel de Bold
  const tarjeta = d.card ? [d.card.brand || d.card.franchise, d.card.masked_pan && `****${String(d.card.masked_pan).slice(-4)}`].filter(Boolean).join(' ') : (d.payment_method || '');
  const set = { estado, autorizacion: String(d.approval_number || '').slice(0, 40), detalle: tarjeta, boldPagoId: d.payment_id || n.subject, ...(estado === 'aprobado' && { aprobadoEn: new Date() }) };
  const nuevo = await Cobro.findOneAndUpdate({ _id: cobro._id, estado: 'pendiente' }, set, { new: true }).lean();
  if (!nuevo && estado === 'aprobado' && cobro.estado !== 'aprobado') {
    // Se cobró en el datáfono después de cancelar o vencer el cobro en la caja: queda marcado para revisar
    console.error('[bold] pago aprobado en un cobro', cobro.estado, cobro.referencia);
    await Cobro.updateOne({ _id: cobro._id }, { $set: { aprobadoTarde: true, boldPagoId: set.boldPagoId, autorizacion: set.autorizacion, detalle: `${tarjeta} · aprobado en el datáfono después de ${cobro.estado}: anúlalo en Bold o regístralo` } });
  }
  return nuevo || cobro;
}

// Respaldo del webhook: consulta por nuestra referencia, sin pasarse de frecuencia
async function consultar(cobro) {
  if (cobro.consultadoEn && Date.now() - new Date(cobro.consultadoEn) < CONSULTA_CADA_MS) return { estado: cobro.estado };
  await Cobro.updateOne({ _id: cobro._id }, { consultadoEn: new Date() });
  const cfg = await config(cobro.empresa);
  let d;
  try { d = (await cliente(cfg).get(`/payments/webhook/notifications/${encodeURIComponent(cobro.referencia)}`, { params: { is_external_reference: true } })).data; }
  catch (e) { if (e.response?.status === 404) return { estado: 'pendiente' }; throw e; }
  const lista = d?.notifications || d?.payload?.notifications || [];
  // Si hay varias (reintentos en el datáfono), gana la aprobada
  const n = lista.find(x => x.type === 'SALE_APPROVED') || lista.find(x => x.type === 'SALE_REJECTED');
  if (!n) return { estado: 'pendiente' };
  const c = await aplicar(cobro.empresa, n);
  return { estado: c?.estado || 'pendiente', autorizacion: c?.autorizacion };
}

// Firma: HMAC-SHA256 (hex) del cuerpo crudo codificado en Base64. En pruebas Bold firma con llave vacía.
function firmaValida(crudo, firma, cfg) {
  if (!firma) return false;
  const b64 = Buffer.from(crudo || '').toString('base64');
  const llaves = [cfg.secreto, ...(cfg.ambiente === 'pruebas' ? [''] : [])].filter(k => k !== undefined && k !== null);
  return llaves.some(k => {
    const esperado = crypto.createHmac('sha256', k).update(b64).digest('hex');
    const a = Buffer.from(esperado), b = Buffer.from(String(firma).trim().toLowerCase());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

// POST /api/v1/bold/webhook/:empresa (cuerpo crudo). Responde 200 enseguida: Bold exige < 2 s.
async function webhook(req, res) {
  const id = String(req.params.empresa || '');
  if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).end();
  const cfg = await config(id).catch(() => ({}));
  const crudo = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!firmaValida(crudo, req.get('x-bold-signature'), cfg)) { console.error('[bold.webhook] firma inválida', id); return res.status(400).end(); }
  res.status(200).json({ ok: true });
  try { await aplicar(id, JSON.parse(crudo)); } catch (e) { console.error('[bold.webhook]', e.message); }
}

module.exports = { terminales, metodos, crear, consultar, aplicar, firmaValida, webhook, taxes };
