import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { api } from '../api/client';

// Mapa (Leaflet + OpenStreetMap) dentro de un WebView: funciona en Expo Go y no
// necesita llaves. `puntos`: [{lat,lng,color}] fijos.
// Modo elegir (`elegir` + `pin`): pin rojo arrastrable; tocar el mapa lo mueve.
// `elegir` avisa el punto cuando el usuario lo toca o lo arrastra. Si `pin` cambia
// desde fuera (búsqueda o GPS) el mapa va allá sin recargarse.
const num = n => Number(n) || 0;
// Fondo: Google Maps si el servidor entrega llave web (restringida a *.katupos.com; el WebView
// carga con baseUrl https://app.katupos.com), si no o si Google la rechaza, OpenStreetMap.
let conf = null, resuelto = null;
const config = () => (conf = conf || api('/geo/publico/mapa').then(r => (r.success ? r.data : {})).catch(() => ({})).then(c => { resuelto = c; return c; }));
const fondo = llave => `function osm(){L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(m)}
${llave ? `var g=null,mal=false;window.gm_authFailure=function(){mal=true;if(g)g.remove();osm()};
function js(u,ok,err){var s=document.createElement('script');s.src=u;s.onload=ok;s.onerror=err;document.head.appendChild(s)}
window.__listo=function(){google.maps.importLibrary('maps').then(function(){js('https://unpkg.com/leaflet.gridlayer.googlemutant@0.16.0/dist/Leaflet.GoogleMutant.js',function(){if(!mal){g=L.gridLayer.googleMutant({type:'roadmap',maxZoom:21,styles:[{featureType:'poi.business',stylers:[{visibility:'off'}]}]}).addTo(m);m.setMaxZoom(21)}},osm)},osm)};
js('https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(llave)}&loading=async&callback=__listo&language=es',null,osm);` : 'osm();'}`;
export default function Mapa({ centro, puntos = [], elegir, pin, alto = 260 }) {
  const ref = useRef(null);
  const listo = useRef(false);
  const [cfg, setCfg] = useState(resuelto);   // null = aún cargando
  useEffect(() => { let vivo = true; config().then(c => { if (vivo) setCfg(c); }); return () => { vivo = false; }; }, []);
  const html = useMemo(() => cfg === null ? '' : `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css"><style>html,body,#m{height:100%;margin:0}</style></head><body><div id="m"></div><script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script><script>
var P=${JSON.stringify(puntos.map(p => ({ lat: num(p.lat), lng: num(p.lng), c: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : '#05A5BC' })))};
var m=L.map('m',{attributionControl:true});m.attributionControl.setPrefix(false);m.setView([${num(centro?.lat)},${num(centro?.lng)}],16);${fondo(cfg?.google)}
P.forEach(function(p){L.circleMarker([p.lat,p.lng],{radius:11,color:'#fff',weight:3,fillColor:p.c,fillOpacity:1}).addTo(m)});if(P.length>1)m.fitBounds(P.map(function(p){return[p.lat,p.lng]}),{padding:[40,40],maxZoom:16});
${elegir ? `var ico=L.divIcon({className:'',html:'<div style="width:26px;height:26px;border-radius:50% 50% 50% 0;background:#CC2F45;border:3px solid #fff;transform:rotate(-45deg);box-shadow:0 2px 6px rgba(0,0,0,.35)"></div>',iconSize:[26,26],iconAnchor:[13,26]});
var k=null;function avisar(ll){window.ReactNativeWebView.postMessage(JSON.stringify({lat:ll.lat,lng:ll.lng}))}
window.ponerPin=function(lat,lng,ir){if(!k){k=L.marker([lat,lng],{draggable:true,icon:ico}).addTo(m);k.on('dragend',function(){avisar(k.getLatLng())})}else k.setLatLng([lat,lng]);if(ir)m.setView([lat,lng],18)};
m.on('click',function(e){window.ponerPin(e.latlng.lat,e.latlng.lng,false);avisar(e.latlng)});
${pin ? `window.ponerPin(${num(pin.lat)},${num(pin.lng)},false);` : ''}` : ''}
</script></body></html>`, [cfg, centro?.lat, centro?.lng, JSON.stringify(puntos), !!elegir]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pin movido desde fuera: se inyecta sin recargar
  useEffect(() => {
    if (!elegir || !pin || !listo.current) return;
    ref.current?.injectJavaScript(`window.ponerPin&&window.ponerPin(${num(pin.lat)},${num(pin.lng)},true);true;`);
  }, [pin?.lat, pin?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View style={[s.m, { height: alto }]}>
      {html ? <WebView ref={ref} originWhitelist={['*']} source={{ html, baseUrl: 'https://app.katupos.com' }} onLoadEnd={() => { listo.current = true; }}
        onMessage={e => { try { elegir?.(JSON.parse(e.nativeEvent.data)); } catch { /* mensaje ajeno */ } }} /> : null}
    </View>
  );
}
const s = StyleSheet.create({ m: { borderRadius: 18, overflow: 'hidden', backgroundColor: '#E5E9F0' } });
