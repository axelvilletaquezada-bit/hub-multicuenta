/*
 * Hub Multicuenta (proceso principal)
 * ===================================
 * Una ventana con una pestana por cuenta. Cada cuenta vive en su propia
 * sesion aislada ("persist:<id>"): cookies, login y cache separados. Inicias
 * sesion una vez a mano y queda guardada.
 *
 * RAM: solo se mantienen vivas las ultimas N pestanas usadas (pestanas_vivas).
 * Las demas se "duermen": se cierra su proceso pero su sesion queda en disco,
 * asi que al volver solo recarga la pagina y sigues con la sesion iniciada.
 *
 * VPN: cada cuenta puede salir por un perfil de VPN/proxy propio, con un
 * interruptor para encenderla o apagarla. Si una cuenta tiene la VPN
 * encendida y la VPN falla, la pestana NO carga (nunca sale por tu IP real).
 *
 * Todos los datos (cuentas, logins, VPNs) se guardan en la carpeta de datos
 * del usuario (en Windows: %APPDATA%\Hub-Multicuenta), nunca en el proyecto.
 */

const { app, BrowserWindow, WebContentsView, session, ipcMain, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { crearPuente } = require('./puente_socks');
const { YouTubeAnaliticas } = require('./youtube_analytics');

// Las pruebas (--autoprueba, --prueba-*, --captura) usan una carpeta temporal
// para no tocar nunca tus cuentas ni tus logins. HUB_DATOS permite elegir otra.
// OJO: no cambiar esta ruta ni el formato "persist:<id>": ahi viven los logins.
const MODO_PRUEBA = process.argv.some((a) => /^--(autoprueba|prueba-|captura)/.test(a));
app.setPath('userData', process.env.HUB_DATOS ||
  (MODO_PRUEBA ? path.join(os.tmpdir(), 'hub-multicuenta-prueba')
               : path.join(app.getPath('appData'), 'Hub-Multicuenta')));
const DATOS   = app.getPath('userData');
const CUENTAS = path.join(DATOS, 'cuentas.json');
const VPNS    = path.join(DATOS, 'vpns.json');
const YT_TOK  = path.join(DATOS, 'youtube_analytics.json');
const YT_CRED = path.join(__dirname, 'credentials.json');

// User agent de Chrome normal (sin "Electron"): algunas webs tratan distinto
// a los navegadores que no reconocen.
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
           `(KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
app.userAgentFallback = UA;

const URLS = {
  TikTok:    'https://www.tiktok.com/tiktokstudio/upload',
  Instagram: 'https://www.instagram.com/',
  YouTube:   'https://studio.youtube.com/',
};
const URLS_ANALITICAS = {
  TikTok:    'https://www.tiktok.com/tiktokstudio/analytics',
  Instagram: 'https://www.instagram.com/',
  YouTube:   'https://studio.youtube.com/',
};

const yt = new YouTubeAnaliticas({ credenciales: YT_CRED, tokenRuta: YT_TOK });

// ------------------------------------------------------------
// Utilidades de archivos
// ------------------------------------------------------------

function escribirSeguro(ruta, texto) {
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta + '.tmp', texto);
  fs.renameSync(ruta + '.tmp', ruta);
}

/** Copia diaria de los logins (sin caches). Se guardan las 3 ultimas. */
function respaldarLogins() {
  try {
    const part = path.join(DATOS, 'Partitions');
    if (!fs.existsSync(part)) return null;
    const dir = path.join(DATOS, 'respaldo-logins');
    const destino = path.join(dir, new Date().toISOString().slice(0, 10));
    if (fs.existsSync(destino)) return destino;
    const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
      'Service Worker', 'blob_storage', 'Shared Dictionary', 'shared_proto_db', 'VideoDecodeStats']);
    fs.cpSync(part, destino, { recursive: true, filter: (src) => !CACHES.has(path.basename(src)) });
    for (const viejo of fs.readdirSync(dir).sort().slice(0, -3))
      fs.rmSync(path.join(dir, viejo), { recursive: true, force: true });
    return destino;
  } catch (e) {
    console.error('No se pudo respaldar los logins:', e.message);
    return null;
  }
}

// ------------------------------------------------------------
// Configuracion: cuentas.json y vpns.json (los dos en la carpeta de datos)
// ------------------------------------------------------------

const LEEME = [
  'Una entrada por cuenta. Lo normal es agregarlas y quitarlas desde el hub (boton + Agregar cuenta).',
  'Cada cuenta tiene su propia sesion: inicias sesion una vez a mano y se queda guardada.',
  'plataforma: TikTok, Instagram o YouTube (o cualquier otra si pones \'url\').',
  'vpn: id del perfil de VPN (se gestionan en el hub, pantalla VPNs). vpn_on: true = encendida.',
  'Las VPN (servidor, usuario y clave) estan en vpns.json, en esta misma carpeta.',
  'pestanas_vivas: cuantas pestanas se mantienen abiertas a la vez. Menos = menos RAM.',
];

function leerCrudo() {
  if (!fs.existsSync(CUENTAS)) escribirCrudo({ _LEEME: LEEME, pestanas_vivas: 3, cuentas: [] });
  const raw = JSON.parse(fs.readFileSync(CUENTAS, 'utf8'));
  if (!Array.isArray(raw.cuentas)) raw.cuentas = [];
  return raw;
}

/** Guarda cuentas.json con una cuenta por linea (legible a mano) y con copia .bak */
function escribirCrudo(raw) {
  const partes = ['{'];
  for (const k of Object.keys(raw).filter((x) => x !== 'cuentas'))
    partes.push(`  ${JSON.stringify(k)}: ${JSON.stringify(raw[k], null, 2).replace(/\n/g, '\n  ')},`, '');
  partes.push('  "cuentas": [', raw.cuentas.map((c) => '    ' + JSON.stringify(c)).join(',\n'), '  ]', '}', '');
  const texto = partes.join('\n');
  JSON.parse(texto);                               // nunca escribir un archivo roto
  if (fs.existsSync(CUENTAS)) fs.copyFileSync(CUENTAS, CUENTAS + '.bak');
  escribirSeguro(CUENTAS, texto);
}

function leerVpns() {
  try {
    const d = JSON.parse(fs.readFileSync(VPNS, 'utf8'));
    return { vpns: Array.isArray(d.vpns) ? d.vpns : [] };
  } catch { return { vpns: [] }; }
}
function guardarVpns(d) { escribirSeguro(VPNS, JSON.stringify(d, null, 2)); }

function slug(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function idUnico(base, existentes) {
  let id = base, n = 2;
  while (existentes.has(id)) id = `${base}-${n++}`;
  return id;
}

function leerConfig() {
  const raw = leerCrudo();
  const vistos = new Set();
  for (const c of raw.cuentas) {
    if (!c.id || !c.nombre || !c.plataforma) throw new Error(`Cuenta incompleta: ${JSON.stringify(c)}`);
    if (vistos.has(c.id)) throw new Error(`id repetido en cuentas.json: ${c.id}`);
    vistos.add(c.id);
    if (!c.url && !URLS[c.plataforma]) throw new Error(`La cuenta ${c.id} es de "${c.plataforma}": ponle un campo "url".`);
  }
  return {
    pestanas_vivas: Math.min(12, Math.max(1, Number(raw.pestanas_vivas) || 3)),
    cuentas: raw.cuentas.map((c) => ({ vpn: null, vpn_on: false, ...c, url: c.url || URLS[c.plataforma] })),
  };
}

let CFG = leerConfig();
const cuenta = (id) => CFG.cuentas.find((c) => c.id === id);
const particion = (id) => `persist:${id}`;
const perfilPorId = (id) => leerVpns().vpns.find((v) => v.id === id) || null;

// ------------------------------------------------------------
// VPN / proxy de cada sesion
// ------------------------------------------------------------

const RE_SERVIDOR = /^(https?|socks5|socks4):\/\/(\[[0-9a-f:.]+\]|[^\s/:@]+):(\d{1,5})$/i;
const BLOQUEO = 'http://127.0.0.1:9';     // proxy inexistente: la pestana falla en vez de filtrar tu IP
const credenciales = new Map();          // particion -> {usuario, clave} (proxies HTTP con clave)
const puentes = new Map();               // perfilId -> {firma, puerto, cerrar} (SOCKS5 con clave)

async function reglasDePerfil(p) {
  const m = String(p.servidor || '').match(RE_SERVIDOR);
  if (!m) throw new Error(`El servidor de la VPN "${p.nombre}" esta mal escrito`);
  const tipo = m[1].toLowerCase();
  if (tipo === 'socks5' && p.usuario) {
    const firma = `${p.servidor}|${p.usuario}|${p.clave}`;
    let pu = puentes.get(p.id);
    if (!pu || pu.firma !== firma) {
      if (pu) pu.cerrar();
      const b = await crearPuente({ host: m[2].replace(/^\[|\]$/g, ''), puerto: Number(m[3]), usuario: p.usuario, clave: p.clave });
      pu = { firma, ...b };
      puentes.set(p.id, pu);
    }
    return { reglas: `http://127.0.0.1:${pu.puerto}`, cred: null };
  }
  return { reglas: p.servidor, cred: p.usuario ? { usuario: p.usuario, clave: p.clave } : null };
}

/** Aplica la conexion de una cuenta a su sesion. Devuelve un resumen. */
async function conectarSesion(ses, part, c) {
  let resumen = { tipo: 'directa' };
  credenciales.delete(part);
  if (c.vpn_on) {
    const p = c.vpn ? perfilPorId(c.vpn) : null;
    try {
      if (!p) throw new Error('la cuenta tiene la VPN encendida pero no tiene un perfil valido');
      const { reglas, cred } = await reglasDePerfil(p);
      await ses.setProxy({ proxyRules: reglas, proxyBypassRules: '<local>' });
      if (cred) credenciales.set(part, cred);
      resumen = { tipo: 'vpn', nombre: p.nombre, pais: p.pais || '' };
    } catch (e) {
      await ses.setProxy({ proxyRules: BLOQUEO });      // fallar cerrado
      resumen = { tipo: 'bloqueada', motivo: e.message };
    }
  } else {
    await ses.setProxy({ mode: 'direct' });
  }
  await ses.closeAllConnections();
  return resumen;
}

const NO_PERMITIDOS = ['notifications', 'geolocation'];

async function prepararSesion(id) {
  const c = cuenta(id);
  if (!c) throw new Error(`No existe la cuenta ${id}`);
  const part = particion(id);
  const ses = session.fromPartition(part);
  ses.setUserAgent(UA);
  // La ubicacion del navegador delataria tu ubicacion real aunque salgas por VPN
  ses.setPermissionRequestHandler((_wc, permiso, cb) => cb(!NO_PERMITIDOS.includes(permiso)));
  ses.setPermissionCheckHandler((_wc, permiso) => !NO_PERMITIDOS.includes(permiso));
  const conexion = await conectarSesion(ses, part, c);
  return { particion: part, url: c.url, conexion };
}

function particionDeSesion(ses) {
  for (const c of CFG.cuentas) if (session.fromPartition(particion(c.id)) === ses) return particion(c.id);
  return null;
}

app.on('login', (event, wc, _det, authInfo, callback) => {
  if (!authInfo.isProxy) return;
  let cred = wc && credenciales.get(particionDeSesion(wc.session));
  if (!cred) {
    const unicos = [...new Set([...credenciales.values()].map((p) => `${p.usuario}:${p.clave}`))];
    if (unicos.length === 1) cred = [...credenciales.values()][0];
  }
  if (cred) { event.preventDefault(); callback(cred.usuario, cred.clave); }
});

// ------------------------------------------------------------
// Pestanas nativas (WebContentsView) con limite de memoria
// ------------------------------------------------------------

let win = null;
const vistas = new Map();          // id -> { view, ultimoUso, puesta }
const creando = new Map();         // id -> Promise (evita crear dos veces la misma)
let activa = null;
let enPantallaCuenta = true;       // false cuando se ven Analiticas/VPNs o un dialogo
let limites = { x: 0, y: 0, width: 0, height: 0 };

function enviar(canal, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(canal, ...args);
}
function avisarVistas() { enviar('vistas', { vivas: [...vistas.keys()], activa }); }

async function crearVista(id) {
  const c = cuenta(id);
  const s = await prepararSesion(id);
  const view = new WebContentsView({
    webPreferences: {
      partition: s.particion, contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: true, spellcheck: false,
    },
  });
  const wc = view.webContents;
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');   // WebRTC no filtra tu IP real
  wc.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 520, height: 760, autoHideMenuBar: true,
      webPreferences: { partition: s.particion, sandbox: true },
    },
  }));
  wc.on('did-start-loading', () => enviar('vista-evento', { id, tipo: 'cargando' }));
  wc.on('did-stop-loading', () => enviar('vista-evento', { id, tipo: 'listo' }));
  wc.on('did-fail-load', (_e, codigo, desc, _url, principal) => {
    if (codigo === -3 || !principal) return;                  // -3 = cancelada, normal
    enviar('vista-evento', { id, tipo: 'error', detalle: desc || String(codigo) });
  });
  wc.on('render-process-gone', (_e, d) => {
    enviar('vista-evento', { id, tipo: 'error', detalle: `la pestana se cerro (${d.reason}). Vuelve a abrirla.` });
    cerrarVista(id); avisarVistas();
  });
  if (s.conexion.tipo === 'bloqueada')
    enviar('vista-evento', { id, tipo: 'error', detalle: `VPN bloqueada: ${s.conexion.motivo}. No se carga para no mostrar tu IP real.` });
  wc.loadURL(c.url);
  const v = { view, ultimoUso: Date.now(), puesta: false };
  vistas.set(id, v);
  return v;
}

function cerrarVista(id) {
  const v = vistas.get(id);
  if (!v) return;
  vistas.delete(id);
  if (v.puesta && win && !win.isDestroyed()) { try { win.contentView.removeChildView(v.view); } catch {} }
  try { v.view.webContents.close(); } catch {}
}

/** Cierra las pestanas menos usadas si hay mas de las permitidas. */
function podar() {
  const otras = [...vistas.entries()].filter(([id]) => id !== activa)
    .sort((a, b) => a[1].ultimoUso - b[1].ultimoUso);
  while (vistas.size > CFG.pestanas_vivas && otras.length) cerrarVista(otras.shift()[0]);
}

/** Solo la pestana activa esta dentro de la ventana; las demas quedan
    desenganchadas (congeladas por el navegador) y sin sonido. */
function colocar() {
  if (!win || win.isDestroyed()) return;
  for (const [id, v] of vistas) {
    const ver = id === activa && enPantallaCuenta && limites.width > 0;
    if (ver && !v.puesta) { win.contentView.addChildView(v.view); v.puesta = true; }
    if (!ver && v.puesta) { win.contentView.removeChildView(v.view); v.puesta = false; }
    v.view.webContents.setAudioMuted(!ver);
    if (ver) v.view.setBounds(limites);
  }
}

async function mostrar(id) {
  if (!cuenta(id)) throw new Error('Esa cuenta ya no existe.');
  activa = id;
  let v = vistas.get(id);
  if (!v) {
    if (!creando.has(id)) creando.set(id, crearVista(id).finally(() => creando.delete(id)));
    v = await creando.get(id);
  }
  v.ultimoUso = Date.now();
  podar();
  colocar();
  avisarVistas();
  return true;
}

/** Vuelve a aplicar la VPN de una cuenta y recarga su pestana si esta abierta. */
async function reaplicar(id) {
  const s = await prepararSesion(id);
  const v = vistas.get(id);
  if (v) v.view.webContents.reload();
  if (s.conexion.tipo === 'bloqueada')
    enviar('vista-evento', { id, tipo: 'error', detalle: `VPN bloqueada: ${s.conexion.motivo}. No se carga para no mostrar tu IP real.` });
  return s.conexion;
}

// ------------------------------------------------------------
// Agregar / editar / quitar cuentas
// ------------------------------------------------------------

const PREFIJO = { TikTok: 'tt', Instagram: 'ig', YouTube: 'yt' };

function agregarCuenta(datos) {
  const raw = leerCrudo();
  const nombre = String(datos.nombre || '').trim();
  const plataforma = String(datos.plataforma || '').trim();
  if (!nombre) throw new Error('Ponle un nombre a la cuenta.');
  if (!plataforma) throw new Error('Elige una plataforma.');
  if (raw.cuentas.some((c) => c.nombre.toLowerCase() === nombre.toLowerCase()))
    throw new Error(`Ya existe una cuenta llamada "${nombre}".`);
  const vpn = datos.vpn || null;
  if (vpn && !perfilPorId(vpn)) throw new Error('Esa VPN ya no existe.');

  const pre = PREFIJO[plataforma] || slug(plataforma).slice(0, 6) || 'web';
  const sinPlat = nombre.toLowerCase().replace(plataforma.toLowerCase(), '');
  const nueva = {
    id: idUnico(`${pre}-${slug(sinPlat) || 'cuenta'}`, new Set(raw.cuentas.map((c) => c.id))),
    nombre, plataforma,
    vpn, vpn_on: !!(vpn && datos.vpn_on),
  };
  if (!URLS[plataforma]) {
    const url = String(datos.url || '').trim();
    if (!/^https:\/\/\S+$/i.test(url)) throw new Error('Para otra plataforma pon la direccion completa, empezando por https://');
    nueva.url = url;
  }
  raw.cuentas.push(nueva);
  escribirCrudo(raw);
  CFG = leerConfig();
  return nueva.id;
}

/** Cambia nombre, url y VPN. El id NO cambia: es donde vive el login. */
async function editarCuenta(id, datos) {
  const raw = leerCrudo();
  const c = raw.cuentas.find((x) => x.id === id);
  if (!c) throw new Error('Esa cuenta ya no existe.');
  const nombre = String(datos.nombre || '').trim();
  if (!nombre) throw new Error('Ponle un nombre a la cuenta.');
  if (raw.cuentas.some((x) => x.id !== id && x.nombre.toLowerCase() === nombre.toLowerCase()))
    throw new Error(`Ya existe una cuenta llamada "${nombre}".`);
  const vpn = datos.vpn || null;
  if (vpn && !perfilPorId(vpn)) throw new Error('Esa VPN ya no existe.');
  let url = c.url;
  if (!URLS[c.plataforma]) {
    url = String(datos.url || '').trim();
    if (!/^https:\/\/\S+$/i.test(url)) throw new Error('Pon la direccion completa, empezando por https://');
  }
  const cambiaVpn = (c.vpn || null) !== vpn || !!c.vpn_on !== !!(vpn && datos.vpn_on);
  const cambiaUrl = url !== c.url;
  Object.assign(c, { nombre, vpn, vpn_on: !!(vpn && datos.vpn_on) });
  if (url) c.url = url;
  escribirCrudo(raw);
  CFG = leerConfig();
  if (cambiaVpn) await reaplicar(id);
  else if (cambiaUrl && vistas.has(id)) vistas.get(id).view.webContents.loadURL(url);
  return id;
}

async function quitarCuenta(id) {
  const raw = leerCrudo();
  const quedan = raw.cuentas.filter((c) => c.id !== id);
  if (quedan.length === raw.cuentas.length) throw new Error('Esa cuenta ya no existe.');
  raw.cuentas = quedan;
  escribirCrudo(raw);
  cerrarVista(id);
  if (activa === id) activa = null;
  const ses = session.fromPartition(particion(id));
  await ses.clearStorageData();
  await ses.clearCache();
  credenciales.delete(particion(id));
  CFG = leerConfig();
  avisarVistas();
  return true;
}

function modificarCuentas(fn) {
  const raw = leerCrudo();
  fn(raw.cuentas);
  escribirCrudo(raw);
  CFG = leerConfig();
}

// ------------------------------------------------------------
// Perfiles de VPN
// ------------------------------------------------------------

function validarPerfil(d) {
  const nombre = String(d.nombre || '').trim();
  const servidor = String(d.servidor || '').trim();
  const usuario = String(d.usuario || '').trim();
  if (!nombre) throw new Error('Ponle un nombre a la VPN (por ejemplo "Mexico 1").');
  if (!RE_SERVIDOR.test(servidor))
    throw new Error('El servidor tiene que ser como http://IP:PUERTO o socks5://IP:PUERTO');
  if (/^socks4/i.test(servidor) && usuario) throw new Error('SOCKS4 no admite clave. Usa SOCKS5 o HTTP.');
  return { nombre, servidor, usuario, clave: String(d.clave || ''), pais: String(d.pais || '').trim().toUpperCase().slice(0, 3) };
}

async function guardarPerfil(d) {
  const vp = leerVpns();
  const v = validarPerfil(d);
  if (vp.vpns.some((x) => x.nombre.toLowerCase() === v.nombre.toLowerCase() && x.id !== d.id))
    throw new Error(`Ya hay una VPN llamada "${v.nombre}".`);
  let id = d.id;
  if (id) {
    const i = vp.vpns.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('Esa VPN ya no existe.');
    // si no se escribe clave nueva al editar, se conserva la anterior
    if (!d.clave && vp.vpns[i].clave && v.usuario === vp.vpns[i].usuario) v.clave = vp.vpns[i].clave;
    vp.vpns[i] = { id, ...v };
  } else {
    id = idUnico(`vpn-${slug(v.nombre) || 'perfil'}`, new Set(vp.vpns.map((x) => x.id)));
    vp.vpns.push({ id, ...v });
  }
  guardarVpns(vp);
  const viejo = puentes.get(id);
  if (viejo) { viejo.cerrar(); puentes.delete(id); }
  for (const c of CFG.cuentas) if (c.vpn === id && c.vpn_on) await reaplicar(c.id);
  return id;
}

function borrarPerfil(id) {
  const usan = CFG.cuentas.filter((c) => c.vpn === id).map((c) => c.nombre);
  if (usan.length) throw new Error(`Primero quita esta VPN de: ${usan.join(', ')}`);
  const vp = leerVpns();
  vp.vpns = vp.vpns.filter((x) => x.id !== id);
  guardarVpns(vp);
  const pu = puentes.get(id);
  if (pu) { pu.cerrar(); puentes.delete(id); }
  return true;
}

async function asignarVpn(ids, vpn, encender) {
  if (vpn && !perfilPorId(vpn)) throw new Error('Esa VPN ya no existe.');
  modificarCuentas((cs) => {
    for (const c of cs) if (ids.includes(c.id)) {
      if (vpn !== undefined) c.vpn = vpn || null;
      if (encender !== undefined) c.vpn_on = !!encender;
      if (!c.vpn) c.vpn_on = false;
    }
  });
  const res = {};
  for (const id of ids) res[id] = await reaplicar(id);
  return res;
}

/** Desde que IP y pais sale REALMENTE una sesion (pasa por su VPN). */
async function consultarIP(part) {
  const w = new BrowserWindow({ show: false, webPreferences: { partition: part, sandbox: true } });
  w.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  try {
    await w.loadURL('https://ipinfo.io/json');
    return JSON.parse(await w.webContents.executeJavaScript('document.body.innerText'));
  } catch (err) {
    return { error: String((err && err.message) || err) };
  } finally {
    w.destroy();
  }
}

/** Prueba un perfil sin tocar ninguna cuenta (sesion temporal). */
async function probarPerfil(id) {
  const p = perfilPorId(id);
  if (!p) throw new Error('Esa VPN ya no existe.');
  const part = `prueba-vpn-${id}-${Date.now()}`;
  const ses = session.fromPartition(part);
  const { reglas, cred } = await reglasDePerfil(p);
  await ses.setProxy({ proxyRules: reglas });
  if (cred) credenciales.set(part, cred);
  try { return await consultarIP(part); }
  finally { credenciales.delete(part); }
}

// ------------------------------------------------------------
// Analiticas
// ------------------------------------------------------------

async function analiticas(desde, hasta) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) throw new Error('Fechas no validas.');
  const filas = CFG.cuentas.map((c) => ({
    id: c.id, nombre: c.nombre, plataforma: c.plataforma,
    enlace: URLS_ANALITICAS[c.plataforma] || c.url,
  }));
  let youtube = { conectado: yt.conectado() };
  if (youtube.conectado) {
    try { youtube = { conectado: true, ...(await yt.reporte(desde, hasta)) }; }
    catch (e) { youtube = { conectado: yt.conectado(), error: e.message, enlace: e.enlace || null }; }
  }
  return { filas, youtube };
}

// ------------------------------------------------------------
// IPC (lo que pide la interfaz)
// ------------------------------------------------------------

function resumenConfig() {
  const vpns = leerVpns().vpns;
  return {
    pestanasVivas: CFG.pestanas_vivas,
    plataformas: Object.keys(URLS),
    vpns: vpns.map((v) => ({ id: v.id, nombre: v.nombre, pais: v.pais, servidor: v.servidor,
                             usuario: v.usuario, tieneClave: !!v.clave })),
    cuentas: CFG.cuentas.map((c) => {
      const p = c.vpn ? vpns.find((v) => v.id === c.vpn) : null;
      return { id: c.id, nombre: c.nombre, plataforma: c.plataforma, url: c.url,
               vpn: c.vpn || null, vpnOn: !!c.vpn_on,
               vpnNombre: p ? p.nombre : null, vpnPais: p ? p.pais : '', vpnFalta: !!(c.vpn && !p) };
    }),
  };
}

ipcMain.handle('config', () => resumenConfig());
ipcMain.handle('agregar-cuenta', (_e, datos) => agregarCuenta(datos));
ipcMain.handle('quitar-cuenta', (_e, id) => quitarCuenta(id));
ipcMain.handle('editar-cuenta', (_e, id, datos) => editarCuenta(id, datos));

ipcMain.handle('mostrar', (_e, id) => mostrar(id));
ipcMain.on('limites', (_e, r) => {
  limites = { x: Math.round(r.x), y: Math.round(r.y), width: Math.max(0, Math.round(r.width)), height: Math.max(0, Math.round(r.height)) };
  colocar();
});
ipcMain.on('pantalla-cuenta', (_e, si) => { enPantallaCuenta = !!si; colocar(); });
ipcMain.handle('navegar', (_e, id, accion) => {
  const v = vistas.get(id);
  if (!v) return false;
  const wc = v.view.webContents;
  if (accion === 'atras' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (accion === 'recargar') wc.reload();
  else if (accion === 'inicio') wc.loadURL(cuenta(id).url);
  else if (accion === 'analiticas') wc.loadURL(URLS_ANALITICAS[cuenta(id).plataforma] || cuenta(id).url);
  return true;
});
ipcMain.handle('pestanas-vivas', (_e, n) => {
  n = Math.min(12, Math.max(1, Number(n) || 3));
  const raw = leerCrudo(); raw.pestanas_vivas = n; escribirCrudo(raw);
  CFG = leerConfig();
  podar(); colocar(); avisarVistas();
  return n;
});
ipcMain.handle('memoria', () => {
  const m = app.getAppMetrics();
  return { mb: Math.round(m.reduce((s, p) => s + (p.memory.workingSetSize || 0), 0) / 1024),
           procesos: m.length, pestanas: vistas.size };
});

ipcMain.handle('donde-estoy', async (_e, id) => {
  const s = await prepararSesion(id);
  if (s.conexion.tipo === 'bloqueada') return { error: `VPN bloqueada: ${s.conexion.motivo}` };
  return consultarIP(particion(id));
});

ipcMain.handle('vpn-guardar', (_e, d) => guardarPerfil(d));
ipcMain.handle('vpn-borrar', (_e, id) => borrarPerfil(id));
ipcMain.handle('vpn-probar', (_e, id) => probarPerfil(id));
ipcMain.handle('vpn-asignar', (_e, ids, vpn, encender) => asignarVpn(ids, vpn, encender));

ipcMain.handle('analiticas', (_e, desde, hasta) => analiticas(desde, hasta));
ipcMain.handle('yt-conectar', () => yt.conectar((url) => shell.openExternal(url)));
ipcMain.handle('yt-desconectar', () => { yt.desconectar(); return true; });
ipcMain.handle('abrir-externo', (_e, url) => {
  if (/^https:\/\/(console\.developers\.google\.com|console\.cloud\.google\.com)\//.test(url)) shell.openExternal(url);
  return true;
});
ipcMain.handle('abrir-datos', () => shell.openPath(DATOS));

// ------------------------------------------------------------
// Ventana
// ------------------------------------------------------------

function crearVentana(extra = {}) {
  win = new BrowserWindow({
    ...extra,
    width: 1400, height: 920, minWidth: 1000, minHeight: 650,
    title: 'Hub Multicuenta',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => { win = null; vistas.clear(); });
  return win;
}

app.whenReady().then(async () => {
  const a = process.argv;
  if (a.includes('--autoprueba') || a.includes('--prueba-cuentas') || a.includes('--prueba-vpn'))
    return require('./pruebas').ejecutar({
      CFG: () => CFG, leerCrudo, agregarCuenta, editarCuenta, quitarCuenta, prepararSesion,
      consultarIP, guardarPerfil, borrarPerfil, asignarVpn, probarPerfil, crearVentana, mostrar,
      vistas, analiticas, particion, leerVpns,
    });
  const i = a.indexOf('--captura');
  if (i > -1) return require('./pruebas').captura({ crearVentana, destino: a[i + 1], pantalla: a[i + 2] || 'cuenta' });
  respaldarLogins();
  crearVentana();
});
app.on('window-all-closed', () => {
  for (const pu of puentes.values()) pu.cerrar();
  app.quit();
});
