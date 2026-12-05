// Dirección escrita → puntos en el mapa (geocodificación).
// - Con GOOGLE_MAPS_API_KEY en el servidor usa Google Geocoding (entiende mejor
//   las direcciones colombianas "Calle 45 # 12-30").
// - Sin llave usa Nominatim (OpenStreetMap), gratis pero con reglas: máximo
//   1 consulta por segundo, identificarse y guardar en caché. Por eso pasa por
//   el servidor y no se llama desde el navegador.
const axios = require('axios');

const CACHE_MS = 24 * 3600000;
const cache = new Map();
let ultimaNominatim = 0;

// "Cra 7 # 45-10" → "Cra 7 45-10" (el # confunde a OpenStreetMap)
const limpiar = t => String(t || '').replace(/[#№]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

async function google(q, { pais, cerca }) {
  const { data } = await axios.get('https://maps.googleapis.com/maps/api/geocode/json', {
    timeout: 10000,
    params: { address: q, language: 'es', key: process.env.GOOGLE_MAPS_API_KEY, ...(pais && { components: `country:${pais}` }), ...(cerca && { bounds: `${cerca.lat - 0.3},${cerca.lng - 0.3}|${cerca.lat + 0.3},${cerca.lng + 0.3}` }) },
  });
  if (!['OK', 'ZERO_RESULTS'].includes(data.status)) throw new Error(`Google: ${data.status}`);
  return (data.results || []).slice(0, 5).map(r => ({ nombre: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng }));
}

async function nominatim(q, { pais, cerca }) {
  const espera = ultimaNominatim + 1100 - Date.now();
  ultimaNominatim = Date.now() + Math.max(0, espera);
  if (espera > 0) await new Promise(r => setTimeout(r, espera));
  const { data } = await axios.get('https://nominatim.openstreetmap.org/search', {
    timeout: 10000,
    headers: { 'User-Agent': 'KatuPOS/1.0 (+https://www.katupos.com)', 'Accept-Language': 'es' },
    params: { q, format: 'jsonv2', limit: 5, addressdetails: 0, ...(pais && { countrycodes: pais.toLowerCase() }), ...(cerca && { viewbox: `${cerca.lng - 0.3},${cerca.lat + 0.3},${cerca.lng + 0.3},${cerca.lat - 0.3}` }) },
  });
  return (data || []).map(r => ({ nombre: r.display_name, lat: Number(r.lat), lng: Number(r.lon) }));
}

// texto: lo que escribió el usuario. ciudad: la de la sede (se agrega si no la escribió)
async function buscar(texto, { pais, ciudad, cerca } = {}) {
  let q = limpiar(texto);
  if (q.length < 4) return [];
  if (ciudad && !q.toLowerCase().includes(String(ciudad).toLowerCase())) q = `${q}, ${ciudad}`;
  const clave = `${pais}|${q.toLowerCase()}`;
  const c = cache.get(clave);
  if (c && c.hasta > Date.now()) return c.r;
  const r = process.env.GOOGLE_MAPS_API_KEY ? await google(q, { pais, cerca }) : await nominatim(q, { pais, cerca });
  cache.set(clave, { r, hasta: Date.now() + CACHE_MS });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return r;
}

module.exports = { buscar, limpiar };
