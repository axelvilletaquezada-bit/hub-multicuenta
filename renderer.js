// Interfaz del hub: lista de cuentas y pantallas de Analiticas y VPNs.
// Las paginas de cada cuenta las pinta el proceso principal (pestanas
// nativas) justo encima del recuadro #vistas.

const $ = (sel) => document.querySelector(sel);
const est = {
  cuentas: [], vpns: [], plataformas: [], pestanasVivas: 3,
  activa: null, modo: 'cuenta', dialogo: false,
  vivas: new Set(),
};

const SIGLA = { TikTok: 'TT', Instagram: 'IG', YouTube: 'YT' };

const limpiarError = (e) => String((e && e.message) || e)
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

function el(tag, attrs = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (k === 'checked') n.checked = !!v;
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const h of hijos.flat()) if (h != null && h !== false) n.append(h);
  return n;
}

const cuentaActiva = () => est.cuentas.find((c) => c.id === est.activa);
const sigla = (c) => SIGLA[c.plataforma] || c.plataforma.slice(0, 2).toUpperCase();
const claseSigla = (c) => `sigla ${(SIGLA[c.plataforma] || 'XX').toLowerCase()}`;

let relojToast;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('ver');
  clearTimeout(relojToast);
  relojToast = setTimeout(() => t.classList.remove('ver'), 2600);
}

// ------------------------------------------------------------
// Pantallas y posicion de la pestana nativa
// ------------------------------------------------------------

function avisarPantalla() { hub.pantallaCuenta(est.modo === 'cuenta' && !est.dialogo); }

function modo(m) {
  est.modo = m;
  document.body.className = `modo-${m}`;
  for (const p of ['cuenta', 'analiticas', 'vpns']) $(`#pantalla-${p}`).hidden = p !== m;
  $('#nav-analiticas').classList.toggle('activo', m === 'analiticas');
  $('#nav-vpns').classList.toggle('activo', m === 'vpns');
  avisarPantalla();
  if (m === 'cuenta') enviarLimites();
  pintarLista();
}

function enviarLimites() {
  const r = $('#vistas').getBoundingClientRect();
  hub.limites({ x: r.left, y: r.top, width: r.width, height: r.height });
}
new ResizeObserver(() => { if (est.modo === 'cuenta') enviarLimites(); }).observe($('#vistas'));

// Los dialogos se pintan en HTML: mientras estan abiertos se aparta la pestana
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('close', () => { est.dialogo = false; avisarPantalla(); });
}
function abrirDialogo(d) { est.dialogo = true; avisarPantalla(); d.showModal(); }

// ------------------------------------------------------------
// Lista de cuentas
// ------------------------------------------------------------

function insigniaVpn(c) {
  if (c.vpnFalta && c.vpnOn) return el('span', { class: 'vpn-badge mal', title: 'La VPN de esta cuenta ya no existe: no carga' }, '!');
  if (c.vpnOn) return el('span', { class: 'vpn-badge on', title: `VPN: ${c.vpnNombre}` }, `\u{1F512}${c.vpnPais || ''}`);
  return null;
}

function pintarLista() {
  const lista = $('#lista');
  lista.replaceChildren();
  const grupos = {};
  for (const c of est.cuentas) (grupos[c.plataforma] ||= []).push(c);
  let n = 0;
  for (const [plat, cuentas] of Object.entries(grupos)) {
    lista.append(el('div', { class: 'grupo' }, plat));
    for (const c of cuentas) {
      n++;
      const viva = est.vivas.has(c.id);
      const activa = c.id === est.activa && est.modo === 'cuenta';
      lista.append(el('button', {
        class: 'cuenta' + (activa ? ' activa' : '') + (viva ? '' : ' dormida'),
        title: `${c.nombre}${viva ? '' : ' (dormida: se abre al pulsar, con la sesion intacta)'}${n <= 9 ? `  ·  Ctrl+${n}` : ''}`,
        onclick: () => abrir(c.id),
      },
        el('span', { class: claseSigla(c) }, sigla(c)),
        el('span', { class: 'nombre' }, c.nombre),
        viva ? null : el('span', { class: 'zz' }, 'zz'),
        insigniaVpn(c),
      ));
    }
  }
}

async function cargarConfig() {
  const cfg = await hub.config();
  est.cuentas = cfg.cuentas;
  est.vpns = cfg.vpns;
  est.plataformas = cfg.plataformas;
  est.pestanasVivas = cfg.pestanasVivas;
  const sel = $('#sel-vivas');
  const max = Math.max(8, est.pestanasVivas);
  sel.replaceChildren(...Array.from({ length: max }, (_, i) =>
    el('option', { value: i + 1 }, `${i + 1}${i + 1 === 3 ? ' (recomendado)' : ''}`)));
  sel.value = est.pestanasVivas;
  pintarLista();
  pintarControlVpn();
  pintarSinCuentas();
}

/** Sin cuentas: se ocultan los controles de la barra y se muestra la bienvenida. */
function pintarSinCuentas() {
  const vacio = !est.cuentas.length;
  $('#bienvenida').hidden = !vacio;
  if (vacio) $('#cargando-vista').hidden = true;
  for (const s of ['#btn-atras', '#btn-recarga', '#btn-inicio', '#btn-stats', '#vpn-control',
                   '#btn-donde', '#ip-resultado', '#btn-editar', '#btn-quitar'])
    $(s).hidden = vacio;
  if (vacio) $('#titulo-cuenta').textContent = 'Sin cuentas';
}

// ------------------------------------------------------------
// Pestana de una cuenta
// ------------------------------------------------------------

async function abrir(id) {
  est.activa = id;
  modo('cuenta');
  const c = cuentaActiva();
  if (!c) return;
  $('#titulo-cuenta').textContent = c.nombre;
  $('#ip-resultado').textContent = '';
  $('#ip-resultado').className = 'tenue';
  avisar(null);
  pintarControlVpn();
  $('#cargando-vista').hidden = est.vivas.has(id);
  try { await hub.mostrar(id); } catch (e) { avisar(limpiarError(e)); }
}

function avisar(texto) {
  $('#aviso').hidden = !texto;
  $('#aviso').textContent = texto || '';
  if (est.modo === 'cuenta') requestAnimationFrame(enviarLimites);   // el aviso mueve el recuadro
}

hub.on('vistas', ({ vivas }) => {
  est.vivas = new Set(vivas);
  $('#cargando-vista').hidden = !est.activa || est.vivas.has(est.activa);
  pintarLista();
});
hub.on('vista-evento', ({ id, tipo, detalle }) => {
  if (id !== est.activa) return;
  if (tipo === 'cargando') $('#cargando').hidden = false;
  if (tipo === 'listo') { $('#cargando').hidden = true; $('#cargando-vista').hidden = true; }
  if (tipo === 'error') { $('#cargando').hidden = true; avisar(`No se pudo cargar: ${detalle}`); }
});

async function dondeEstoy() {
  const id = est.activa;
  const out = $('#ip-resultado');
  out.className = 'tenue';
  out.textContent = 'Comprobando…';
  const r = await hub.dondeEstoy(id);
  if (id !== est.activa) return;
  if (r.error) { out.className = 'error'; out.textContent = 'No se pudo comprobar'; out.title = r.error; return; }
  out.className = 'ok';
  out.title = `${r.city || ''}${r.region ? ', ' + r.region : ''} · ${r.org || ''}`;
  out.textContent = `${r.country || '??'} · ${r.ip || '?'}`;
}

// ------------------------------------------------------------
// VPN en la barra de la cuenta (encender/apagar en un clic)
// ------------------------------------------------------------

function opcionesVpn(sel, valor, extras = true) {
  sel.replaceChildren(
    el('option', { value: '' }, 'Sin VPN'),
    ...est.vpns.map((v) => el('option', { value: v.id }, v.pais ? `${v.nombre} (${v.pais})` : v.nombre)),
    extras ? el('option', { value: '__gestionar' }, 'Gestionar VPNs…') : null);
  sel.value = valor || '';
}

function pintarControlVpn() {
  const c = cuentaActiva();
  if (!c) return;
  opcionesVpn($('#vpn-sel'), c.vpn);
  const on = c.vpnOn && !!c.vpn;
  $('#vpn-switch').setAttribute('aria-checked', String(on));
  $('#vpn-switch').title = on ? `Encendida: sale por ${c.vpnNombre}` : 'Apagada: sale por tu conexion normal';
  $('#vpn-control').classList.toggle('encendida', on);
}

async function cambiarVpn(ids, vpn, encender) {
  try {
    await hub.vpnAsignar(ids, vpn, encender);
    await cargarConfig();
    if (est.modo === 'vpns') pintarVpns();
    return true;
  } catch (e) {
    toast(limpiarError(e));
    await cargarConfig();
    return false;
  }
}

$('#vpn-switch').onclick = async () => {
  const c = cuentaActiva();
  if (!c) return;
  if (!c.vpn) {
    if (!est.vpns.length) { toast('Primero agrega una VPN'); return modo('vpns'), pintarVpns(); }
    return toast('Elige primero una VPN en la lista de al lado');
  }
  const encender = !c.vpnOn;
  if (await cambiarVpn([c.id], undefined, encender))
    toast(encender ? `VPN encendida: ${c.vpnNombre}. La pestana se recargo.` : 'VPN apagada. La pestana se recargo.');
};

$('#vpn-sel').onchange = async (e) => {
  const c = cuentaActiva();
  const v = e.target.value;
  if (v === '__gestionar') { e.target.value = c.vpn || ''; modo('vpns'); return pintarVpns(); }
  // Elegir una VPN la enciende; elegir "Sin VPN" la apaga
  if (await cambiarVpn([c.id], v || null, !!v))
    toast(v ? `${c.nombre} sale ahora por ${est.vpns.find((x) => x.id === v).nombre}` : `${c.nombre} sin VPN`);
};

// ------------------------------------------------------------
// Agregar, editar y quitar cuentas
// ------------------------------------------------------------

// null = agregando una cuenta nueva; si no, id de la cuenta que se edita
let editando = null;

function abrirFormularioCuenta(c = null) {
  editando = c ? c.id : null;
  $('#form-cuenta').reset();
  const otra = !!c && !est.plataformas.includes(c.plataforma);
  $('#f-plataforma').replaceChildren(
    ...est.plataformas.map((p) => el('option', { value: p }, p)),
    otra ? el('option', { value: c.plataforma }, c.plataforma) : el('option', { value: '__otra' }, 'Otra…'));
  opcionesVpn($('#f-vpn'), c ? c.vpn : '', false);
  $('#f-titulo').textContent = c ? `Editar "${c.nombre}"` : 'Agregar cuenta';
  $('#f-enviar').textContent = c ? 'Guardar' : 'Agregar';
  // la plataforma no se cambia al editar: el login guardado es de esa plataforma
  $('#f-plataforma').disabled = !!c;
  if (c) {
    $('#f-nombre').value = c.nombre;
    $('#f-plataforma').value = c.plataforma;
    $('#f-url').value = otra ? c.url : '';
    $('#f-vpn-on').checked = !!(c.vpn && c.vpnOn);
  }
  $('#f-vpn-on').disabled = !$('#f-vpn').value;
  $('#f-otra').hidden = !otra;
  $('#f-plat-nombre').closest('label').hidden = otra;
  $('#f-error').hidden = true;
  abrirDialogo($('#dlg-cuenta'));
  $('#f-nombre').focus();
}

$('#f-plataforma').addEventListener('change', () => { $('#f-otra').hidden = $('#f-plataforma').value !== '__otra'; });
$('#f-vpn').addEventListener('change', () => {
  $('#f-vpn-on').disabled = !$('#f-vpn').value;
  $('#f-vpn-on').checked = !!$('#f-vpn').value;
});

$('#form-cuenta').addEventListener('submit', async (e) => {
  e.preventDefault();
  const otra = $('#f-plataforma').value === '__otra';
  const error = (msg) => { $('#f-error').textContent = msg; $('#f-error').hidden = false; };
  if (!editando && otra && !$('#f-plat-nombre').value.trim()) return error('Escribe el nombre de la plataforma.');
  const datos = {
    nombre: $('#f-nombre').value,
    url: $('#f-url').value,
    vpn: $('#f-vpn').value || null,
    vpn_on: $('#f-vpn-on').checked,
  };
  try {
    let id;
    if (editando) {
      id = await hub.editarCuenta(editando, datos);
    } else {
      id = await hub.agregarCuenta({
        ...datos,
        plataforma: otra ? $('#f-plat-nombre').value : $('#f-plataforma').value,
        url: otra ? datos.url : '',
      });
    }
    const eraEdicion = !!editando;
    $('#dlg-cuenta').close();
    await cargarConfig();
    await abrir(id);
    toast(eraEdicion ? 'Cuenta actualizada. La sesion sigue iniciada.'
                     : 'Cuenta agregada. Inicia sesion una vez en la pestana y queda guardada.');
  } catch (err) {
    error(limpiarError(err));
  }
});
$('#f-cancelar').onclick = () => $('#dlg-cuenta').close();

$('#btn-quitar').onclick = async () => {
  const c = cuentaActiva();
  if (!c) return;
  const ok = confirm(
    `¿Quitar "${c.nombre}" del hub?\n\n` +
    `Se cierra la sesion guardada de esa cuenta en el hub. ` +
    `Tu cuenta de ${c.plataforma} NO se borra ni se toca.\n\nPuedes volver a agregarla cuando quieras.`);
  if (!ok) return;
  try { await hub.quitarCuenta(c.id); } catch (err) { return avisar(limpiarError(err)); }
  est.activa = null;
  await cargarConfig();
  if (est.cuentas.length) await abrir(est.cuentas[0].id);
  toast(`"${c.nombre}" quitada del hub`);
};

// ------------------------------------------------------------
// Pantalla: VPNs
// ------------------------------------------------------------

const probados = {};   // id de perfil o de cuenta -> texto del ultimo resultado

function textoIP(r) {
  if (r.error) return { txt: `Falla: ${r.error}`, cls: 'error' };
  return { txt: `${r.country || '??'} · ${r.city || ''} · ${r.ip || ''}`, cls: 'ok' };
}

function pintarVpns() {
  const caja = $('#vpn-perfiles');
  caja.replaceChildren();
  if (!est.vpns.length) {
    caja.append(el('div', { class: 'vacio' }, el('b', {}, 'Todavia no hay VPNs.'),
      'Pulsa "+ Agregar VPN" y pega los datos que te da tu proveedor (servidor, puerto, usuario y clave).'));
  }
  for (const v of est.vpns) {
    const usos = est.cuentas.filter((c) => c.vpn === v.id);
    const res = probados[`p:${v.id}`];
    caja.append(el('div', { class: 'perfil' },
      el('div', { class: 'perfil-cab' },
        el('b', {}, v.nombre), v.pais ? el('span', { class: 'pais-badge' }, v.pais) : null),
      el('div', { class: 'tenue mono' }, v.servidor),
      el('div', { class: 'tenue' }, v.usuario ? `usuario: ${v.usuario}${v.tieneClave ? ' · con clave' : ''}` : 'sin usuario'),
      el('div', { class: 'tenue' }, usos.length ? `La usan: ${usos.map((c) => c.nombre).join(', ')}` : 'Ninguna cuenta la usa'),
      res ? el('div', { class: res.cls }, res.txt) : null,
      el('div', { class: 'acciones' },
        el('button', { onclick: async (e) => {
          e.target.disabled = true; e.target.textContent = 'Probando…';
          try { probados[`p:${v.id}`] = textoIP(await hub.vpnProbar(v.id)); }
          catch (err) { probados[`p:${v.id}`] = { txt: `Falla: ${limpiarError(err)}`, cls: 'error' }; }
          pintarVpns();
        } }, 'Probar'),
        el('button', { onclick: () => abrirFormularioVpn(v) }, 'Editar'),
        el('button', { class: 'peligro', onclick: async () => {
          if (!confirm(`¿Borrar la VPN "${v.nombre}"?`)) return;
          try { await hub.vpnBorrar(v.id); await cargarConfig(); pintarVpns(); toast('VPN borrada'); }
          catch (err) { toast(limpiarError(err)); }
        } }, 'Borrar'))));
  }

  opcionesVpn($('#vpn-todas-sel'), '', false);
  const tb = $('#vpn-tabla tbody');
  tb.replaceChildren();
  if (!est.cuentas.length)
    tb.append(el('tr', {}, el('td', { colspan: 4, class: 'tenue' }, 'Todavia no hay cuentas.')));
  for (const c of est.cuentas) {
    const sel = el('select', { onchange: async (e) => {
      const v = e.target.value || null;
      if (await cambiarVpn([c.id], v, !!v)) toast(v ? `${c.nombre}: VPN asignada y encendida` : `${c.nombre}: sin VPN`);
    } });
    opcionesVpn(sel, c.vpn, false);
    const on = c.vpnOn && !!c.vpn;
    const sw = el('button', { class: 'switch', role: 'switch', 'aria-checked': String(on), disabled: !c.vpn,
      title: c.vpn ? '' : 'Elige una VPN primero',
      onclick: async () => {
        if (await cambiarVpn([c.id], undefined, !on)) toast(`${c.nombre}: VPN ${on ? 'apagada' : 'encendida'}`);
      } }, el('span', { class: 'bola' }));
    const res = probados[`c:${c.id}`];
    tb.append(el('tr', {},
      el('td', {}, el('span', { class: claseSigla(c) }, sigla(c)), ' ', c.nombre),
      el('td', {}, sel),
      el('td', {}, sw),
      el('td', {},
        res ? el('span', { class: res.cls }, res.txt, ' ') : null,
        el('button', { class: 'mini', onclick: async (e) => {
          e.target.disabled = true; e.target.textContent = '…';
          probados[`c:${c.id}`] = textoIP(await hub.dondeEstoy(c.id));
          pintarVpns();
        } }, res ? 'Volver a probar' : 'Probar'))));
  }
}

$('#vpn-todas-asignar').onclick = async () => {
  const v = $('#vpn-todas-sel').value || null;
  if (!confirm(v ? 'Todas las cuentas saldran por esta VPN (y se encendera). ¿Seguro?' : 'Todas las cuentas quedaran sin VPN. ¿Seguro?')) return;
  if (await cambiarVpn(est.cuentas.map((c) => c.id), v, !!v)) toast('Hecho: todas las cuentas actualizadas');
};
$('#vpn-todas-on').onclick = async () => {
  const ids = est.cuentas.filter((c) => c.vpn).map((c) => c.id);
  if (!ids.length) return toast('Ninguna cuenta tiene una VPN asignada todavia');
  if (await cambiarVpn(ids, undefined, true)) toast(`VPN encendida en ${ids.length} cuenta(s)`);
};
$('#vpn-todas-off').onclick = async () => {
  if (await cambiarVpn(est.cuentas.map((c) => c.id), undefined, false)) toast('VPN apagada en todas las cuentas');
};

function abrirFormularioVpn(v = null) {
  $('#form-vpn').reset();
  $('#v-error').hidden = true;
  $('#v-titulo').textContent = v ? `Editar VPN "${v.nombre}"` : 'Agregar VPN';
  $('#v-id').value = v ? v.id : '';
  $('#v-nota-clave').hidden = !(v && v.tieneClave);
  if (v) {
    const m = v.servidor.match(/^(\w+):\/\/(.+):(\d+)$/);
    $('#v-nombre').value = v.nombre;
    $('#v-pais').value = v.pais || '';
    if (m) { $('#v-tipo').value = m[1].startsWith('socks') ? 'socks5' : 'http'; $('#v-host').value = m[2]; $('#v-puerto').value = m[3]; }
    $('#v-usuario').value = v.usuario || '';
  }
  abrirDialogo($('#dlg-vpn'));
  $('#v-nombre').focus();
}

// Si pegan el servidor completo ("socks5://1.2.3.4:1080" o "1.2.3.4:8080") se reparte solo
$('#v-host').addEventListener('change', () => {
  const t = $('#v-host').value.trim();
  const m = t.match(/^(?:(https?|socks5h?|socks4|socks):\/\/)?(?:([^:@/\s]+):([^@/\s]+)@)?([^:/\s]+):(\d{1,5})\/?$/i);
  if (!m) return;
  if (m[1]) $('#v-tipo').value = /^socks/i.test(m[1]) ? 'socks5' : 'http';
  if (m[2]) { $('#v-usuario').value = m[2]; $('#v-clave').value = m[3]; }
  $('#v-host').value = m[4];
  $('#v-puerto').value = m[5];
});

$('#form-vpn').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = (msg) => { $('#v-error').textContent = msg; $('#v-error').hidden = false; };
  const host = $('#v-host').value.trim(), puerto = $('#v-puerto').value.trim();
  if (!host || !/^\d{1,5}$/.test(puerto)) return error('Pon el servidor y el puerto (un numero).');
  try {
    await hub.vpnGuardar({
      id: $('#v-id').value || undefined,
      nombre: $('#v-nombre').value, pais: $('#v-pais').value,
      servidor: `${$('#v-tipo').value}://${host}:${puerto}`,
      usuario: $('#v-usuario').value, clave: $('#v-clave').value,
    });
    $('#dlg-vpn').close();
    await cargarConfig();
    pintarVpns();
    toast('VPN guardada. Pulsa "Probar" para ver por que pais sale.');
  } catch (err) {
    error(limpiarError(err));
  }
});
$('#v-cancelar').onclick = () => $('#dlg-vpn').close();
$('#btn-nueva-vpn').onclick = () => abrirFormularioVpn();

// ------------------------------------------------------------
// Pantalla: Analiticas
// ------------------------------------------------------------

const hoyISO = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function rango(dias) {
  const fin = new Date();
  const ini = new Date(); ini.setDate(fin.getDate() - (dias - 1));
  $('#an-desde').value = hoyISO(ini);
  $('#an-hasta').value = hoyISO(fin);
}
const num = (n) => (n == null || Number.isNaN(n) ? '—' : Number(n).toLocaleString('es'));

function grafica(dias) {
  if (!dias.length) return el('div', { class: 'tenue' }, 'Sin datos diarios en este rango.');
  const W = 640, H = 120, max = Math.max(1, ...dias.map((d) => d.vistas));
  const ancho = W / dias.length;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H + 16}`);
  svg.setAttribute('class', 'grafica');
  dias.forEach((d, i) => {
    const h = Math.max(1, (d.vistas / max) * H);
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', i * ancho + ancho * 0.15);
    r.setAttribute('y', H - h);
    r.setAttribute('width', Math.max(1, ancho * 0.7));
    r.setAttribute('height', h);
    r.setAttribute('rx', 2);
    const t = document.createElementNS(ns, 'title');
    t.textContent = `${d.dia}: ${num(d.vistas)} vistas`;
    r.append(t);
    svg.append(r);
  });
  for (const [i, alin] of [[0, 'start'], [dias.length - 1, 'end']]) {
    const tx = document.createElementNS(ns, 'text');
    tx.setAttribute('x', alin === 'start' ? 0 : W);
    tx.setAttribute('y', H + 13);
    tx.setAttribute('text-anchor', alin);
    tx.textContent = dias[i].dia;
    svg.append(tx);
  }
  return svg;
}

function tarjetaYoutube(yt) {
  const t = $('#yt-tarjeta');
  t.replaceChildren();
  const cab = el('div', { class: 'perfil-cab' }, el('span', { class: 'sigla yt' }, 'YT'), el('b', {}, ' YouTube'));
  if (!yt.conectado) {
    t.append(cab,
      el('p', { class: 'tenue' }, 'Conecta YouTube una vez para ver vistas, tiempo de visualizacion, me gusta y suscriptores por fecha. ',
         'Se abre tu navegador para dar un permiso de solo lectura. Necesita un credentials.json de Google (mira el README).'),
      el('button', { class: 'principal', onclick: async (e) => {
        e.target.disabled = true;
        e.target.textContent = 'Esperando tu autorizacion en el navegador…';
        try { await hub.ytConectar(); toast('YouTube conectado'); await cargarAnaliticas(); }
        catch (err) { toast(limpiarError(err)); e.target.disabled = false; e.target.textContent = 'Conectar YouTube'; }
      } }, 'Conectar YouTube'));
    return;
  }
  if (yt.error) {
    t.append(cab, el('p', { class: 'error' }, yt.error),
      yt.enlace ? el('button', { class: 'principal', onclick: () => hub.abrirExterno(yt.enlace) }, 'Abrir Google para activarla') : null,
      el('p', { class: 'tenue' }, 'Despues de activarla espera 2-3 minutos y pulsa Actualizar.'));
    return;
  }
  const T = yt.totales || {};
  const netos = (T.subscribersGained || 0) - (T.subscribersLost || 0);
  const dato = (etq, val) => el('div', { class: 'dato' }, el('div', { class: 'tenue' }, etq), el('div', { class: 'grande' }, val));
  t.append(
    el('div', { class: 'fila-titulo' }, cab,
       el('button', { class: 'mini', onclick: async () => {
         if (!confirm('¿Desconectar las analiticas de YouTube? Puedes volver a conectarlas cuando quieras.')) return;
         await hub.ytDesconectar(); await cargarAnaliticas();
       } }, 'Desconectar')),
    el('div', { class: 'tenue' }, `Canal: ${yt.canal || '?'}${yt.suscriptoresTotales != null ? ` · ${num(yt.suscriptoresTotales)} suscriptores en total` : ''}`),
    el('div', { class: 'datos' },
      dato('Vistas', num(T.views)),
      dato('Horas vistas', num(Math.round((T.estimatedMinutesWatched || 0) / 60))),
      dato('Me gusta', num(T.likes)),
      dato('Comentarios', num(T.comments)),
      dato('Compartidos', num(T.shares)),
      dato('Suscriptores', `${netos >= 0 ? '+' : ''}${num(netos)}`)),
    grafica(yt.dias || []));
}

async function cargarAnaliticas() {
  const desde = $('#an-desde').value, hasta = $('#an-hasta').value;
  if (!desde || !hasta || desde > hasta) return toast('Revisa las fechas: "Desde" tiene que ser antes que "Hasta"');
  $('#an-actualizar').disabled = true;
  $('#an-actualizar').textContent = 'Cargando…';
  try {
    const r = await hub.analiticas(desde, hasta);
    tarjetaYoutube(r.youtube);
    const T = (r.youtube && r.youtube.totales) || null;
    const tb = $('#an-tabla tbody');
    tb.replaceChildren();
    if (!r.filas.length)
      tb.append(el('tr', {}, el('td', { colspan: 7, class: 'tenue' }, 'Todavia no hay cuentas.')));
    for (const f of r.filas) {
      const esYT = f.plataforma === 'YouTube' && T;
      const c = est.cuentas.find((x) => x.id === f.id) || f;
      const celda = (v) => el('td', { class: 'num' }, esYT ? num(v) : '—');
      tb.append(el('tr', {},
        el('td', {}, el('span', { class: claseSigla(c) }, sigla(c)), ' ', f.nombre),
        celda(T && T.views), celda(T && T.likes), celda(T && T.comments), celda(T && T.shares),
        el('td', { class: 'num' }, esYT ? `${(T.subscribersGained - T.subscribersLost) >= 0 ? '+' : ''}${num(T.subscribersGained - T.subscribersLost)}` : '—'),
        el('td', {}, el('button', { class: 'mini', title: 'Abre las analiticas oficiales con la sesion de esta cuenta',
          onclick: async () => { await abrir(f.id); hub.navegar(f.id, 'analiticas'); } }, 'Abrir'))));
    }
  } catch (e) {
    toast(limpiarError(e));
  } finally {
    $('#an-actualizar').disabled = false;
    $('#an-actualizar').textContent = 'Actualizar';
  }
}

for (const b of document.querySelectorAll('[data-dias]')) b.onclick = () => { rango(Number(b.dataset.dias)); cargarAnaliticas(); };
$('#an-actualizar').onclick = cargarAnaliticas;

// ------------------------------------------------------------
// Botones, atajos y arranque
// ------------------------------------------------------------

$('#nav-analiticas').onclick = () => { modo('analiticas'); cargarAnaliticas(); };
$('#nav-vpns').onclick = () => { modo('vpns'); pintarVpns(); };
$('#btn-agregar').onclick = () => abrirFormularioCuenta();
$('#btn-editar').onclick = () => cuentaActiva() && abrirFormularioCuenta(cuentaActiva());
$('#btn-atras').onclick   = () => est.activa && hub.navegar(est.activa, 'atras');
$('#btn-recarga').onclick = () => est.activa && hub.navegar(est.activa, 'recargar');
$('#btn-inicio').onclick  = () => est.activa && hub.navegar(est.activa, 'inicio');
$('#btn-stats').onclick   = () => est.activa && hub.navegar(est.activa, 'analiticas');
$('#btn-donde').onclick = () => est.activa && dondeEstoy();
$('#btn-datos').onclick = () => hub.abrirDatos();
$('#sel-vivas').onchange = async (e) => {
  const n = await hub.pestanasVivas(Number(e.target.value));
  toast(`Maximo ${n} pestana(s) abiertas a la vez. Las demas se duermen sin cerrar sesion.`);
  actualizarRam();
};

document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || est.dialogo) return;
  if (e.key === 'r' || e.key === 'R') { e.preventDefault(); if (est.activa) hub.navegar(est.activa, 'recargar'); }
  const n = Number(e.key);
  if (n >= 1 && n <= 9 && est.cuentas[n - 1]) { e.preventDefault(); abrir(est.cuentas[n - 1].id); }
});

async function actualizarRam() {
  try {
    const m = await hub.memoria();
    const gb = m.mb >= 1024 ? `${(m.mb / 1024).toFixed(1)} GB` : `${m.mb} MB`;
    $('#ram').textContent = `RAM: ${gb} · ${m.pestanas} pestana(s) abierta(s)`;
  } catch {}
}
setInterval(actualizarRam, 5000);

rango(28);
(async () => {
  try {
    await cargarConfig();
    if (est.cuentas.length) await abrir(est.cuentas[0].id);
    actualizarRam();
  } catch (e) {
    avisar(`Error al arrancar: ${limpiarError(e)}`);
  }
})();
