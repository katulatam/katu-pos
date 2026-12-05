import { useState } from 'react';
import { Alert, ScrollView, Text } from 'react-native';
import { api } from '../../api/client';
import { Aviso, Boton, Campo, Teclado } from '../../components/ui';
import { useSesion } from '../../context/SesionContext';
import { C } from '../../utils/tema';

// ¿Olvidaste tu contraseña?
//  - Cliente: código de 6 dígitos al correo de su cuenta → contraseña nueva → entra.
//  - Domiciliario (cuenta del equipo de la tienda): enlace al correo para crear otra.
export default function RecuperarScreen({ navigation, route }) {
  const { pais, ingresarCliente } = useSesion();
  const domi = !!route.params?.domiciliario;
  const [paso, setPaso] = useState('pedir');           // pedir → codigo
  const [telefono, setTelefono] = useState(route.params?.telefono || '');
  const [correo, setCorreo] = useState('');
  const [codigo, setCodigo] = useState('');
  const [password, setPassword] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [cargando, setCargando] = useState(false);

  const pedir = async () => {
    if (domi ? !correo.trim() : telefono.replace(/\D/g, '').length < 7) return Alert.alert('Falta un dato', domi ? 'Escribe tu correo.' : 'Escribe tu celular.');
    setCargando(true);
    const r = domi ? await api('/auth/olvide', 'POST', { correo: correo.trim() }) : await api('/tienda/cuenta/olvide', 'POST', { pais, telefono });
    setCargando(false);
    if (!r.success) return Alert.alert('No se pudo enviar', r.error);
    if (domi) { Alert.alert('Revisa tu correo', 'Si ese correo es de un domiciliario, te llegó un enlace para crear una contraseña nueva.'); return navigation.goBack(); }
    setMensaje(r.data.mensaje); setPaso('codigo');
  };
  const cambiar = async () => {
    if (!/^\d{6}$/.test(codigo.trim())) return Alert.alert('Código', 'Escribe los 6 números que te llegaron al correo.');
    if (password.length < 8) return Alert.alert('Contraseña', 'Debe tener al menos 8 caracteres.');
    setCargando(true);
    const r = await api('/tienda/cuenta/restablecer', 'POST', { pais, telefono, codigo: codigo.trim(), password });
    if (!r.success) { setCargando(false); return Alert.alert('No se pudo cambiar', r.error); }
    const e = await ingresarCliente(false, { pais, telefono, password });
    setCargando(false);
    if (!e.success) return Alert.alert('Contraseña cambiada', 'Ya puedes ingresar con tu nueva contraseña.');
    navigation.pop(2);                                   // vuelve a donde estaba antes de "Tu cuenta"
  };

  return (
    <Teclado style={{ backgroundColor: C.blanco }}>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled" style={{ backgroundColor: C.blanco }}>
        {paso === 'pedir' ? <>
          <Text style={{ color: C.texto2, lineHeight: 21 }}>{domi ? 'Te enviamos al correo un enlace para crear una contraseña nueva.' : 'Te enviamos un código al correo de tu cuenta para crear una contraseña nueva.'}</Text>
          {domi ? <Campo etiqueta="Correo" value={correo} onChangeText={setCorreo} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
            : <Campo etiqueta="Celular" value={telefono} onChangeText={setTelefono} keyboardType="phone-pad" autoComplete="tel" />}
          <Boton titulo={domi ? 'Enviar enlace' : 'Enviar código'} onPress={pedir} cargando={cargando} />
          {!domi ? <Text style={{ color: C.texto3, fontSize: 12.5 }}>Si no registraste correo en tu cuenta, pide ayuda en la tienda.</Text> : null}
        </> : <>
          {mensaje ? <Aviso>{mensaje}</Aviso> : null}
          <Campo etiqueta="Código de 6 números" value={codigo} onChangeText={setCodigo} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" textContentType="oneTimeCode" />
          <Campo etiqueta="Contraseña nueva" value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
          <Boton titulo="Cambiar contraseña" onPress={cambiar} cargando={cargando} />
          <Boton tipo="s" titulo="Enviar otro código" onPress={() => { setCodigo(''); setPaso('pedir'); }} />
        </>}
      </ScrollView>
    </Teclado>
  );
}
