/* mapa-base.js — fondo de los mapas Leaflet: Google Maps si el servidor tiene llave web,
 * si no OpenStreetMap. Uso: capaMapa(mapa) en vez de L.tileLayer(...).addTo(mapa).
 *
 * Google se pinta con la Maps JavaScript API oficial (plugin GoogleMutant) para que los
 * resultados de Places/Geocoding se muestren sobre un mapa de Google, como piden sus
 * condiciones. Polígonos, círculos y pines siguen siendo de Leaflet.
 * La llave web va en el navegador: debe estar restringida por sitio web (*.katupos.com).
 */
(function () {
  'use strict';
  const API = (window.KATU_API || location.origin) + '/api/v1';
  const mapas = [];
  let conf, carga, fallo = false;

  const js = src => new Promise((ok, mal) => { const s = document.createElement('script'); s.src = src; s.async = true; s.onload = ok; s.onerror = mal; document.head.append(s); });
  const config = () => (conf = conf || fetch(API + '/geo/publico/mapa').then(r => r.json()).then(r => r.data || {}).catch(() => ({})));
  const osm = m => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);

  function cargarGoogle(llave, idioma) {
    return (carga = carga || (async () => {
      await new Promise((ok, mal) => {
        window.__katuMapsListo = () => google.maps.importLibrary('maps').then(ok, mal);
        js(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(llave)}&loading=async&callback=__katuMapsListo&language=${idioma || 'es'}`).catch(mal);
      });
      await js('https://unpkg.com/leaflet.gridlayer.googlemutant@0.16.0/dist/Leaflet.GoogleMutant.js');
    })());
  }
  // Llave inválida o sitio no autorizado: Google llama a esta función → volver a OpenStreetMap
  window.gm_authFailure = () => {
    fallo = true; console.error('[mapa] Google Maps rechazó la llave web: se usa OpenStreetMap');
    mapas.forEach(x => { x.capa?.remove(); x.capa = osm(x.mapa); });
  };

  window.capaMapa = function (mapa) {
    mapa.attributionControl?.setPrefix(false);   // sin el enlace de Leaflet (su licencia no lo exige)
    const x = { mapa, capa: null };
    mapas.push(x);
    config().then(async c => {
      if (!c.google || fallo || !window.L) { x.capa = osm(mapa); return; }
      try {
        await cargarGoogle(c.google, c.idioma);
        if (fallo) return;
        x.capa = L.gridLayer.googleMutant({ type: 'roadmap', maxZoom: 21, styles: [{ featureType: 'poi.business', stylers: [{ visibility: 'off' }] }] }).addTo(mapa);
        mapa.setMaxZoom?.(21);
      } catch (e) { console.error('[mapa] no cargó Google Maps', e); if (!x.capa) x.capa = osm(mapa); }
    });
    return x;
  };
})();
