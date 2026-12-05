// Direcciones ↔ mapa (utils/geocodificar). La llave de Google no sale del servidor.
//   Panel (sesión del equipo): /geo/...            país de la empresa, cerca de la sede
//   Público (tienda web y app): /geo/publico/...   ?pais=CO, cerca del cliente; límite por IP
const r = require('express').Router();
const Sede = require('../models/Sede');
const geo = require('../utils/geocodificar');
const limitar = require('../middleware/limitar');
const { proteger, requiereEmpresa } = require('../middleware/auth');
const { manejar, ErrorApi, paisPorCodigo } = require('../utils/contexto');

const punto = (lat, lng) => { const a = Number(lat), b = Number(lng); return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && (a || b) ? { lat: a, lng: b } : null; };
const fallo = e => { console.error('[geo]', e.response?.status || '', JSON.stringify(e.response?.data?.error || e.message).slice(0, 300)); return new ErrorApi('El buscador de direcciones no respondió. Intenta de nuevo o ubica el punto en el mapa.', 502); };
const conFallo = fn => manejar(async req => { try { return await fn(req); } catch (e) { if (e instanceof ErrorApi) throw e; throw fallo(e); } });

function rutas(router, contexto) {
  router.get('/sugerir', conFallo(async req => geo.sugerir(req.query.q, { ...(await contexto(req)), sesion: req.query.sesion })));
  router.get('/lugar/:id', conFallo(async req => {
    const l = await geo.lugar(req.params.id, { sesion: req.query.sesion });
    if (!l) throw new ErrorApi('No se encontró ese lugar', 404);
    return l;
  }));
  router.get('/buscar', conFallo(async req => geo.buscar(req.query.q, await contexto(req))));
  router.get('/inversa', conFallo(async req => {
    const p = punto(req.query.lat, req.query.lng);
    if (!p) throw new ErrorApi('Punto inválido');
    return geo.inversa(p.lat, p.lng);
  }));
  router.get('/proveedor', (req, res) => res.json({ success: true, data: { proveedor: geo.proveedor() } }));
}

// ── Público (sin sesión): tienda en línea y app ────────────────────────────
const publico = require('express').Router();
// Llave para PINTAR mapas de Google en el navegador (otra llave, restringida por sitio web
// *.katupos.com y solo Maps JavaScript API). La de GOOGLE_MAPS_API_KEY nunca se entrega.
publico.get('/mapa', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ success: true, data: { google: String(process.env.GOOGLE_MAPS_WEB_KEY || '').trim() || null, idioma: 'es' } });
});
publico.use(limitar({ max: 150, ventanaMs: 5 * 60000 }));
rutas(publico, async req => {
  // El país es opcional (el directorio de tiendas aún no lo sabe); si viene, debe existir
  const codigo = String(req.query.pais || '').toUpperCase();
  const pais = codigo ? await paisPorCodigo(codigo).catch(() => null) : null;
  if (codigo && !pais) throw new ErrorApi('País inválido');
  return { pais: pais?.codigo, cerca: punto(req.query.lat, req.query.lng) };
});
r.use('/publico', publico);

// ── Panel: el equipo de la empresa ─────────────────────────────────────────
const panel = require('express').Router();
panel.use(proteger, requiereEmpresa, limitar({ max: 400, ventanaMs: 5 * 60000, clave: req => String(req.usuario._id) }));
rutas(panel, async req => {
  // La sede indicada; si no, la primera ya ubicada (sesga los resultados a su ciudad)
  const id = /^[a-f0-9]{24}$/.test(String(req.query.sede || '')) ? req.query.sede : null;
  const sede = await Sede.findOne(id ? { empresa: req.empresa._id, _id: id } : { empresa: req.empresa._id, 'ubicacion.lat': { $exists: true } }).select('ciudad ubicacion').lean();
  return { pais: req.pais.codigo, ciudad: sede?.ciudad, cerca: punto(req.query.lat, req.query.lng) || (sede?.ubicacion?.lat ? sede.ubicacion : null) };
});
r.use('/', panel);

module.exports = r;
