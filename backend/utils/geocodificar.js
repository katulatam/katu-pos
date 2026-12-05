// Direcciones ↔ puntos en el mapa.
//
// Con GOOGLE_MAPS_API_KEY (recomendado) usa Google Maps Platform:
//   - sugerir: Places Autocomplete (New) con sessionToken → una sesión de
//     sugerencias + el detalle elegido se cobra como un solo uso.
//   - lugar:   Place Details (New), solo campos Essentials (location,
//     formattedAddress, types).
//   - buscar:  Geocoding API (la que mejor entiende "Calle 45 # 12-30") y dice
//     qué tan exacto es el punto (location_type).
//   - inversa: Geocoding inverso (punto → dirección) al mover el pin.
// Sin llave, o si se pasa el tope diario, usa OpenStreetMap (Nominatim: máx.
// 1 consulta/s, con identificación y caché).
//
// La llave NUNCA sale del servidor. Precisión de cada resultado:
//   exacta = la puerta/edificio · calle = sobre la vía (aproximado) · zona = barrio/ciudad
const crypto = require('crypto');
const axios = require('axios');

const CACHE_MS = 24 * 3600000;
const cache = new Map();
const llave = () => String(process.env.GOOGLE_MAPS_API_KEY || '').trim();
const TOPE = () => Number(process.env.GOOGLE_MAPS_MAX_DIARIO) || 5000;   // consultas a Google por día y contenedor
let dia = '', usadas = 0, avisado = false;

function puedeGoogle() {
  if (!llave()) return false;
  const hoy = new Date().toISOString().slice(0, 10);
  if (hoy !== dia) { dia = hoy; usadas = 0; avisado = false; }
  if (usadas >= TOPE()) {
    if (!avisado) { console.error(`[geo] tope diario de Google (${TOPE()}) alcanzado: se usa OpenStreetMap hasta mañana`); avisado = true; }
    return false;
  }
  return true;
}
function enCache(clave, fn) {
  const c = cache.get(clave);
  if (c && c.hasta > Date.now()) return c.r;
  const p = fn().then(r => { cache.set(clave, { r: Promise.resolve(r), hasta: Date.now() + CACHE_MS }); return r; });
  cache.set(clave, { r: p, hasta: Date.now() + 15000 });             // consultas iguales simultáneas comparten resultado
  p.catch(() => cache.delete(clave));
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return p;
}

// ── Limpieza de direcciones colombianas ────────────────────────────────────
// "Cra 7 # 45-10" → "Carrera 7 45-10" · "Ak 68 # 22 - 10" → "Avenida Carrera 68 22-10"
const ABREV = [
  [/\b(ak|av\.?\s*(cra|kra|kr|carrera))\b\.?/gi, 'Avenida Carrera'],
  [/\b(ac|av\.?\s*(cl|cll|calle))\b\.?/gi, 'Avenida Calle'],
  [/\b(cra|kra|kr|cr|carr|krr)\b\.?/gi, 'Carrera'],
  [/\b(cll|cl|clle)\b\.?/gi, 'Calle'],
  [/\b(dg|diag)\b\.?/gi, 'Diagonal'],
  [/\b(tv|tr|trv|transv|tranv)\b\.?/gi, 'Transversal'],
  [/\b(av|avda|avd)\b\.?/gi, 'Avenida'],
  [/\b(mz|manz)\b\.?/gi, 'Manzana'],
];
// conNumeral: Google entiende "Calle 45 # 12-30"; OpenStreetMap se confunde con el #
function normalizar(t, { conNumeral = false } = {}) {
  let s = String(t || '').slice(0, 200);
  for (const [rx, v] of ABREV) s = s.replace(rx, v);
  return s
    .replace(/\s*(#|№|n[°º.]|no\.)\s*/gi, conNumeral ? ' # ' : ' ')
    .replace(/(\d+[a-z]?)\s*-\s*(\d+)/gi, '$1-$2')        // "22 - 10" → "22-10"
    // apto, torre, interior… van en las indicaciones, no en la búsqueda
    .replace(/[,\s]+\b(apto|apartamento|apt|int|interior|torre|piso|local|oficina|of|bloque|etapa|conjunto)\b.*$/i, '')
    .replace(/\s+/g, ' ').trim();
}
const conCiudad = (q, ciudad) => (ciudad && !q.toLowerCase().includes(String(ciudad).toLowerCase()) ? `${q}, ${ciudad}` : q);

// ── Google ─────────────────────────────────────────────────────────────────
// Las URLs se pueden cambiar por variable de entorno (pruebas con un Google simulado)
const G_PLACES = () => process.env.GOOGLE_PLACES_URL || 'https://places.googleapis.com/v1';
const G_GEOCODE = () => process.env.GOOGLE_GEOCODE_URL || 'https://maps.googleapis.com/maps/api/geocode/json';
const precisionGoogleTipos = (types = []) => (types.some(t => ['street_address', 'premise', 'subpremise', 'establishment', 'point_of_interest'].includes(t)) ? 'exacta' : types.includes('route') ? 'calle' : 'zona');
const precisionGoogleGeocode = r => (r.geometry?.location_type === 'ROOFTOP' && !r.partial_match ? 'exacta' : ['ROOFTOP', 'RANGE_INTERPOLATED'].includes(r.geometry?.location_type) ? 'calle' : 'zona');

async function gSugerir(q, { pais, cerca, sesion }) {
  usadas++;
  const { data } = await axios.post(`${G_PLACES()}/places:autocomplete`, {
    input: q, sessionToken: sesion, languageCode: 'es', ...(pais && { includedRegionCodes: [pais.toLowerCase()], regionCode: pais.toLowerCase() }),
    ...(cerca && { locationBias: { circle: { center: { latitude: cerca.lat, longitude: cerca.lng }, radius: 30000 } }, origin: { latitude: cerca.lat, longitude: cerca.lng } }),
  }, { timeout: 8000, headers: { 'X-Goog-Api-Key': llave(), 'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types,suggestions.placePrediction.distanceMeters' } });
  return (data.suggestions || []).filter(s => s.placePrediction).map(({ placePrediction: p }) => ({
    id: p.placeId, principal: p.structuredFormat?.mainText?.text || p.text?.text || '', secundario: p.structuredFormat?.secondaryText?.text || '',
    precision: precisionGoogleTipos(p.types), distanciaM: p.distanceMeters,
  }));
}
async function gLugar(id, { sesion }) {
  usadas++;
  const { data } = await axios.get(`${G_PLACES()}/places/${encodeURIComponent(id)}`, {
    timeout: 8000, params: { languageCode: 'es', ...(sesion && { sessionToken: sesion }) },
    headers: { 'X-Goog-Api-Key': llave(), 'X-Goog-FieldMask': 'id,location,formattedAddress,shortFormattedAddress,types' },
  });
  if (!data.location) return null;
  return { nombre: data.formattedAddress, corta: data.shortFormattedAddress || data.formattedAddress, lat: data.location.latitude, lng: data.location.longitude, precision: precisionGoogleTipos(data.types), fuente: 'google' };
}
async function gGeocode(params) {
  usadas++;
  const { data } = await axios.get(G_GEOCODE(), { timeout: 8000, params: { ...params, language: 'es', key: llave() } });
  if (!['OK', 'ZERO_RESULTS'].includes(data.status)) throw new Error(`Google Geocoding: ${data.status} ${data.error_message || ''}`);
  return (data.results || []).slice(0, 5).map(r => ({ nombre: r.formatted_address, corta: r.formatted_address.split(',').slice(0, 2).join(','), lat: r.geometry.location.lat, lng: r.geometry.location.lng, precision: precisionGoogleGeocode(r), fuente: 'google' }));
}

// ── OpenStreetMap (respaldo) ───────────────────────────────────────────────
let ultimaOsm = 0;
async function osm(ruta, params) {
  const espera = ultimaOsm + 1100 - Date.now();
  ultimaOsm = Date.now() + Math.max(0, espera);
  if (espera > 0) await new Promise(r => setTimeout(r, espera));
  const { data } = await axios.get(`https://nominatim.openstreetmap.org/${ruta}`, { timeout: 10000, headers: { 'User-Agent': 'KatuPOS/1.0 (+https://www.katupos.com)', 'Accept-Language': 'es' }, params: { format: 'jsonv2', ...params } });
  return data;
}
const precisionOsm = r => (r.address?.house_number || ['house', 'building'].includes(r.addresstype) ? 'exacta' : ['road', 'street'].includes(r.addresstype) ? 'calle' : 'zona');
const deOsm = r => ({ nombre: r.display_name, corta: r.display_name.split(',').slice(0, 2).join(','), lat: Number(r.lat), lng: Number(r.lon), precision: precisionOsm(r), fuente: 'osm' });
const vista = c => (c ? `${c.lng - 0.3},${c.lat + 0.3},${c.lng + 0.3},${c.lat - 0.3}` : undefined);
async function osmBuscar(q, { pais, cerca }) {
  const d = await osm('search', { q, limit: 5, addressdetails: 1, ...(pais && { countrycodes: pais.toLowerCase() }), ...(cerca && { viewbox: vista(cerca) }) });
  return (d || []).map(deOsm);
}

// ── API pública del módulo ─────────────────────────────────────────────────
const nuevaSesion = () => crypto.randomUUID();
const sesionValida = s => (/^[A-Za-z0-9_-]{16,64}$/.test(String(s || '')) ? s : null);

// Sugerencias mientras se escribe. Con OSM las sugerencias ya traen el punto.
async function sugerir(texto, { pais, ciudad, cerca, sesion } = {}) {
  if (normalizar(texto).length < 4) return [];
  const google = puedeGoogle(), q = normalizar(texto, { conNumeral: google });
  if (google) return enCache(`gs|${pais}|${cerca ? `${cerca.lat.toFixed(2)},${cerca.lng.toFixed(2)}` : ''}|${q.toLowerCase()}`, () => gSugerir(q, { pais, cerca, sesion: sesionValida(sesion) || nuevaSesion() }));
  const r = await enCache(`os|${pais}|${conCiudad(q, ciudad).toLowerCase()}`, () => osmBuscar(conCiudad(q, ciudad), { pais, cerca }));
  return r.map((x, i) => ({ id: `osm:${x.lat},${x.lng}:${i}`, principal: x.corta, secundario: x.nombre, precision: x.precision, lugar: x }));
}
// Detalle del lugar elegido (cierra la sesión de sugerencias)
async function lugar(id, { sesion } = {}) {
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(String(id || ''))) return null;
  if (!puedeGoogle()) return null;
  return enCache(`gl|${id}`, () => gLugar(id, { sesion: sesionValida(sesion) }));
}
// Búsqueda exacta del texto (la mejor para la nomenclatura colombiana)
async function buscar(texto, { pais, ciudad, cerca } = {}) {
  if (normalizar(texto).length < 4) return [];
  const google = puedeGoogle(), q = conCiudad(normalizar(texto, { conNumeral: google }), ciudad);
  if (google) {
    return enCache(`gg|${pais}|${q.toLowerCase()}`, () => gGeocode({
      address: q, ...(pais && { components: `country:${pais}`, region: pais.toLowerCase() }),
      ...(cerca && { bounds: `${cerca.lat - 0.3},${cerca.lng - 0.3}|${cerca.lat + 0.3},${cerca.lng + 0.3}` }),
    }));
  }
  return enCache(`os|${pais}|${q.toLowerCase()}`, () => osmBuscar(q, { pais, cerca }));
}
// Punto → dirección (al mover el pin o usar el GPS)
async function inversa(lat, lng) {
  const k = `${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`;
  if (puedeGoogle()) return enCache(`gi|${k}`, async () => (await gGeocode({ latlng: k, result_type: 'street_address|premise|route' }))[0] || null);
  return enCache(`oi|${k}`, async () => { const d = await osm('reverse', { lat, lon: lng, zoom: 18, addressdetails: 1 }); return d?.display_name ? deOsm(d) : null; });
}

const proveedor = () => (llave() ? 'google' : 'osm');
module.exports = { normalizar, sugerir, lugar, buscar, inversa, nuevaSesion, proveedor, _reiniciar: () => { cache.clear(); usadas = 0; } };
