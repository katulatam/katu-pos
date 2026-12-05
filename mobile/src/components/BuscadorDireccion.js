import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { api } from '../api/client';
import { Campo } from './ui';
import { C } from '../utils/tema';

// Buscador de direcciones (Google a través del servidor de Katú: la llave nunca
// está en la app). Mientras se escribe muestra sugerencias; "Buscar exactamente"
// (o el botón Buscar del teclado) entiende mejor "Calle 45 # 12-30".
// alElegir({ nombre, corta, lat, lng, precision }) · cerca: { lat, lng } para sesgar
const qs = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
const ICONO = { exacta: 'location', calle: 'trail-sign-outline', zona: 'map-outline' };

export default function BuscadorDireccion({ pais, cerca, alElegir, placeholder = 'Busca tu dirección (ej. Calle 45 # 12-30)' }) {
  const [q, setQ] = useState('');
  const [lista, setLista] = useState(null);       // null = cerrado
  const [mensaje, setMensaje] = useState('');
  const [cargando, setCargando] = useState(false);
  const sesion = useRef(Crypto.randomUUID());
  const pedido = useRef(0);
  const t = useRef(null);
  const contexto = () => ({ pais, lat: cerca?.lat, lng: cerca?.lng });

  useEffect(() => () => clearTimeout(t.current), []);
  const sugerir = async texto => {
    if (texto.trim().length < 4) { setLista(null); return; }
    const n = ++pedido.current;
    const r = await api(`/geo/publico/sugerir?${qs({ q: texto.trim(), sesion: sesion.current, ...contexto() })}`);
    if (n !== pedido.current) return;
    if (!r.success) { setMensaje(r.error); setLista([]); return; }
    setMensaje(r.data.length ? '' : 'Sin sugerencias: prueba "Buscar exactamente"'); setLista(r.data);
  };
  const escribir = v => { setQ(v); clearTimeout(t.current); t.current = setTimeout(() => sugerir(v), 350); };
  const exacta = async () => {
    if (q.trim().length < 4) return;
    clearTimeout(t.current); ++pedido.current; setCargando(true);
    const r = await api(`/geo/publico/buscar?${qs({ q: q.trim(), ...contexto() })}`);
    setCargando(false);
    if (!r.success) { setMensaje(r.error); setLista([]); return; }
    if (!r.data.length) { setMensaje('No encontramos esa dirección. Revísala o ubica el punto en el mapa.'); setLista([]); return; }
    if (r.data.length === 1) return elegir({ lugar: r.data[0] });
    setMensaje(''); setLista(r.data.map(l => ({ principal: l.corta, secundario: l.nombre, precision: l.precision, lugar: l })));
  };
  const elegir = async s => {
    let l = s.lugar;
    if (!l) {
      setCargando(true);
      const r = await api(`/geo/publico/lugar/${encodeURIComponent(s.id)}?${qs({ sesion: sesion.current })}`);
      setCargando(false);
      if (!r.success) { setMensaje(r.error); return; }
      l = r.data;
    }
    sesion.current = Crypto.randomUUID();          // la sesión de sugerencias termina al elegir
    setLista(null); setMensaje(''); setQ(l.corta || l.nombre);
    alElegir?.(l);
  };

  return (
    <View style={{ gap: 6 }}>
      <View>
        <Campo value={q} onChangeText={escribir} placeholder={placeholder} returnKeyType="search" onSubmitEditing={exacta} autoCorrect={false} style={{ paddingRight: 44 }} />
        <View style={{ position: 'absolute', right: 14, top: 0, bottom: 0, justifyContent: 'center' }}>{cargando ? <ActivityIndicator color={C.cian} /> : <Ionicons name="search" size={20} color={C.texto3} />}</View>
      </View>
      {lista ? (
        <View style={{ backgroundColor: C.blanco, borderRadius: 16, borderWidth: 1, borderColor: C.linea, overflow: 'hidden' }}>
          {mensaje ? <Text style={{ padding: 12, color: C.texto2, fontSize: 13 }}>{mensaje}</Text> : null}
          {lista.map((s, i) => (
            <Pressable key={s.id || i} onPress={() => elegir(s)} style={({ pressed }) => ({ flexDirection: 'row', gap: 10, padding: 12, borderTopWidth: i || mensaje ? 1 : 0, borderColor: '#F0F2F6', backgroundColor: pressed ? '#F1FAFC' : C.blanco })}>
              <Ionicons name={ICONO[s.precision] || 'location-outline'} size={18} color={C.cian} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}><Text style={{ fontWeight: '600', color: C.texto }}>{s.principal}</Text>{s.secundario ? <Text style={{ color: C.texto2, fontSize: 12.5, marginTop: 2 }} numberOfLines={2}>{s.secundario}</Text> : null}</View>
            </Pressable>
          ))}
          {q.trim().length >= 4 ? (
            <Pressable onPress={exacta} style={({ pressed }) => ({ flexDirection: 'row', gap: 10, padding: 12, borderTopWidth: 1, borderColor: '#F0F2F6', backgroundColor: pressed ? '#F1FAFC' : C.blanco })}>
              <Ionicons name="search-circle-outline" size={20} color={C.cian} />
              <View style={{ flex: 1 }}><Text style={{ fontWeight: '600', color: C.texto }}>Buscar exactamente “{q.trim()}”</Text><Text style={{ color: C.texto2, fontSize: 12.5 }}>Mejor para direcciones como Calle 45 # 12-30</Text></View>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// Aviso según la precisión del punto
export const avisoPrecision = p => (p === 'exacta' || !p ? '' : p === 'calle' ? 'Ubicación aproximada sobre la calle: arrastra el pin hasta tu puerta.' : 'Ubicación aproximada (barrio o ciudad): arrastra el pin hasta tu puerta.');
