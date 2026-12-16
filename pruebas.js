/*
 * Pruebas automaticas del hub (no se usan al abrirlo normalmente).
 * En modo prueba el hub usa una carpeta temporal (%TEMP%\hub-multicuenta-prueba)
 * y nunca toca tus cuentas ni tus logins reales:
 *
 *   electron . --autoprueba [--red]   arranque, sesiones, ventana, analiticas
 *   electron . --prueba-cuentas       agregar / editar / quitar cuentas
 *   electron . --prueba-vpn           SOCKS5 y HTTP con clave, fallo cerrado
 *   electron . --prueba-limpieza      copias de videos de TikTok y respaldo ligero
 *   electron . --captura salida.png [cuenta|analiticas|vpns|editar]
 */

const { app, session, BrowserWindow } = require('electron');
const net = require('net');
const http = require('http');
const fs = require('fs');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
let fallos = 0;
function ok(cond, texto) {
  console.log(`${cond ? '  OK ' : 'FALLO'}  ${texto}`);
  if (!cond) fallos++;
}
async function lanza(fn, texto) {
  try { await fn(); ok(false, `${texto} (no dio error)`); }
  catch (e) { ok(true, `${texto} -> "${e.message}"`); }
}
function terminar() {
  console.log(fallos ? `\n${fallos} FALLO(S)` : '\nTODO OK');
  app.exit(fallos ? 1 : 0);
}

// ------------------------------------------------------------
// Servidores de prueba locales
// ------------------------------------------------------------

/** Web de destino: responde quien le pregunto. */
function servidorDestino() {
  const visitas = [];
  const srv = http.createServer((req, res) => {
    visitas.push({ host: req.headers.host, url: req.url });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ip: '203.0.113.7', country: 'MX', city: 'Prueba', via: req.headers['x-via'] || '' }));
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, puerto: srv.address().port, visitas })));
}

/** SOCKS5 con usuario y clave (RFC 1928/1929). Todo destino va a la web de prueba. */
function servidorSocks(usuario, clave, puertoDestino) {
  const stats = { conexiones: 0, rechazadas: 0, hosts: [] };
  const srv = net.createServer((c) => {
    c.on('error', () => {});
    let fase = 0, buf = Buffer.alloc(0);
    c.on('data', function alDato(d) {
      buf = Buffer.concat([buf, d]);
      if (fase === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]) {
        const metodos = [...buf.subarray(2, 2 + buf[1])];
        buf = buf.subarray(2 + buf[1]);
        if (!metodos.includes(2)) { c.end(Buffer.from([5, 0xff])); return; }
        c.write(Buffer.from([5, 2])); fase = 1;
      }
      if (fase === 1 && buf.length >= 2) {
        const ul = buf[1]; if (buf.length < 3 + ul) return;
        const pl = buf[2 + ul]; if (buf.length < 3 + ul + pl) return;
        const u = buf.subarray(2, 2 + ul).toString(), p = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        if (u !== usuario || p !== clave) { stats.rechazadas++; c.end(Buffer.from([1, 1])); return; }
        c.write(Buffer.from([1, 0])); fase = 2;
      }
      if (fase === 2 && buf.length >= 5) {
        if (buf[3] !== 3) { c.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const hl = buf[4]; if (buf.length < 7 + hl) return;
        const host = buf.subarray(5, 5 + hl).toString();
        const puerto = buf.readUInt16BE(5 + hl);
        stats.hosts.push(host);
        const resto = buf.subarray(7 + hl);
        fase = 3;
        c.off('data', alDato);
        // el nombre de prueba va a la web local; cualquier otro, a su destino real (HTTPS de verdad)
        const [h, pu] = host === 'prueba-vpn.test' ? ['127.0.0.1', puertoDestino] : [host, puerto];
        const r = net.connect(pu, h, () => {
          stats.conexiones++;
          c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          if (resto.length) r.write(resto);
          c.pipe(r); r.pipe(c);
        });
        r.on('error', () => c.destroy());
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, puerto: srv.address().port, stats })));
}

/** Proxy HTTP que exige usuario y clave (407 si faltan). */
function servidorProxyHttp(usuario, clave, puertoDestino) {
  const stats = { pedidos407: 0, pasadas: 0 };
  const esperada = 'Basic ' + Buffer.from(`${usuario}:${clave}`).toString('base64');
  const srv = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== esperada) {
      stats.pedidos407++;
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="prueba"' });
      return res.end();
    }
    stats.pasadas++;
    const u = new URL(req.url);
    const p = http.request({ host: '127.0.0.1', port: puertoDestino, path: u.pathname,
      headers: { host: u.host, 'x-via': 'proxy-http' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    p.on('error', () => { res.writeHead(502); res.end(); });
    p.end();
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, puerto: srv.address().port, stats })));
}

/** Carga una URL en una ventana oculta con la sesion de la cuenta. */
async function cargarCon(part, url) {
  const w = new BrowserWindow({ show: false, webPreferences: { partition: part, sandbox: true } });
  try {
    await w.loadURL(url);
    return { texto: await w.webContents.executeJavaScript('document.body.innerText') };
  } catch (e) {
    return { error: e.message };
  } finally {
    w.destroy();
  }
}

// ------------------------------------------------------------
// Modos de prueba
// ------------------------------------------------------------

async function autoprueba(api) {
  console.log('== Arranque y configuracion ==');
  const crudo = api.leerCrudo();
  ok(Array.isArray(crudo.cuentas), 'cuentas.json existe (se crea solo si falta)');
  ok(Number(crudo.pestanas_vivas) >= 1, `pestanas_vivas = ${crudo.pestanas_vivas}`);
  if (!crudo.cuentas.length) {
    api.agregarCuenta({ nombre: 'TikTok Demo', plataforma: 'TikTok' });
    api.agregarCuenta({ nombre: 'YouTube Demo', plataforma: 'YouTube' });
  }
  const cfg = api.CFG();
  console.log(`   ${cfg.cuentas.length} cuentas: ${cfg.cuentas.map((c) => c.id).join(', ')}`);

  console.log('== Sesiones (los logins viven en persist:<id>) ==');
  for (const c of cfg.cuentas) {
    const s = await api.prepararSesion(c.id);
    const via = await session.fromPartition(s.particion).resolveProxy('https://www.tiktok.com/');
    ok(s.particion === `persist:${c.id}` && (c.vpn_on ? s.conexion.tipo !== 'directa' : via === 'DIRECT'),
       `${c.id}: ${s.particion}, ${s.conexion.tipo}, ${via}`);
  }

  console.log('== Analiticas ==');
  const hoy = new Date().toISOString().slice(0, 10);
  const r = await api.analiticas('2020-01-01', hoy);
  ok(r.filas.length === cfg.cuentas.length, `una fila por cuenta (${r.filas.length})`);
  ok(typeof r.youtube.conectado === 'boolean', `YouTube conectado: ${r.youtube.conectado}`);
  await lanza(() => api.analiticas('ayer', hoy), 'fechas invalidas');

  console.log('== Ventana y pestanas ==');
  const win = api.crearVentana({ show: false });
  await new Promise((res) => win.webContents.once('did-finish-load', res));
  await esperar(1500);
  const errores = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errores.push(e.message); });
  const dom = await win.webContents.executeJavaScript(`({
    cuentas: document.querySelectorAll('#lista .cuenta').length,
    titulo: document.querySelector('#titulo-cuenta').textContent,
    vivas: document.querySelector('#sel-vivas').value,
  })`);
  ok(dom.cuentas === cfg.cuentas.length, `la lista muestra ${dom.cuentas} cuentas`);
  ok(dom.titulo === cfg.cuentas[0].nombre, `abre la primera cuenta: "${dom.titulo}"`);
  ok(api.vistas.has(cfg.cuentas[0].id), 'la primera cuenta tiene su pestana');
  for (const pant of ['analiticas', 'vpns']) {
    await win.webContents.executeJavaScript(`document.querySelector('#nav-${pant}').click()`);
    await esperar(800);
    const vis = await win.webContents.executeJavaScript(`!document.querySelector('#pantalla-${pant}').hidden`);
    ok(vis, `pantalla ${pant} se abre`);
  }
  ok(!errores.length, `sin errores en la interfaz${errores.length ? ': ' + errores.join(' | ') : ''}`);

  if (process.argv.includes('--red')) {
    console.log('== Red real ==');
    const ip = await api.consultarIP(api.particion(cfg.cuentas[0].id));
    ok(!ip.error && ip.ip, `sale por ${ip.ip} (${ip.country})`);
  }
  terminar();
}

async function pruebaCuentas(api) {
  const antes = api.CFG().cuentas.length;
  const id = api.agregarCuenta({ nombre: 'TikTok Prueba Hub', plataforma: 'TikTok' });
  ok(id === 'tt-prueba-hub', `cuenta agregada con id ${id}`);
  ok(api.CFG().cuentas.length === antes + 1, 'aparece en la configuracion');
  const s = await api.prepararSesion(id);
  ok(s.particion === `persist:${id}` && s.url.includes('tiktok.com'), `sesion ${s.particion} -> ${s.url}`);
  await lanza(() => api.agregarCuenta({ nombre: 'tiktok prueba hub', plataforma: 'TikTok' }), 'nombre repetido');
  await lanza(() => api.agregarCuenta({ nombre: 'Snap', plataforma: 'Snapchat', url: 'ftp://x' }), 'otra plataforma sin https');
  await lanza(() => api.agregarCuenta({ nombre: 'Con VPN rota', plataforma: 'TikTok', vpn: 'no-existe' }), 'VPN que no existe');
  const id2 = api.agregarCuenta({ nombre: 'Snapchat Peru', plataforma: 'Snapchat', url: 'https://www.snapchat.com/' });
  ok(api.CFG().cuentas.find((c) => c.id === id2).url === 'https://www.snapchat.com/', `otra plataforma (${id2})`);
  console.log('== Editar ==');
  api.agregarCuenta({ nombre: 'TikTok Otra', plataforma: 'TikTok' });
  await api.editarCuenta(id, { nombre: 'TikTok Prueba Editada' });
  const ed = api.CFG().cuentas.find((c) => c.id === id);
  ok(ed && ed.nombre === 'TikTok Prueba Editada', `nombre cambiado (${ed && ed.nombre})`);
  ok(api.particion(id) === 'persist:tt-prueba-hub', 'el id y la sesion (login) no cambian');
  await lanza(() => api.editarCuenta(id, { nombre: 'TikTok Otra' }), 'nombre de otra cuenta');
  await lanza(() => api.editarCuenta(id2, { nombre: 'Snapchat Peru', url: 'http://inseguro' }), 'url sin https');
  await api.editarCuenta(id2, { nombre: 'Snapchat Peru', url: 'https://web.snapchat.com/' });
  ok(api.CFG().cuentas.find((c) => c.id === id2).url === 'https://web.snapchat.com/', 'url de otra plataforma editada');

  await api.quitarCuenta(id);
  await api.quitarCuenta(id2);
  await api.quitarCuenta(api.CFG().cuentas.find((c) => c.nombre === 'TikTok Otra').id);
  ok(api.CFG().cuentas.length === antes, 'cuentas de prueba quitadas');
  await lanza(() => api.quitarCuenta(id), 'quitar una que ya no existe');
  terminar();
}

async function pruebaVpn(api) {
  const destino = await servidorDestino();
  const socks = await servidorSocks('usuario', 'clave-buena', destino.puerto);
  const proxyHttp = await servidorProxyHttp('u2', 'c2', destino.puerto);
  const url = 'http://prueba-vpn.test/json';   // nombre falso: solo se resuelve a traves de la VPN

  const vS = await api.guardarPerfil({ nombre: 'Prueba SOCKS', pais: 'mx', servidor: `socks5://127.0.0.1:${socks.puerto}`, usuario: 'usuario', clave: 'clave-buena' });
  const vH = await api.guardarPerfil({ nombre: 'Prueba HTTP', pais: 'us', servidor: `http://127.0.0.1:${proxyHttp.puerto}`, usuario: 'u2', clave: 'c2' });
  ok(api.leerVpns().vpns.find((v) => v.id === vS).pais === 'MX', 'perfil guardado (pais en mayusculas)');
  await lanza(() => api.guardarPerfil({ nombre: 'Mala', servidor: '1.2.3.4' }), 'servidor sin tipo ni puerto');
  await lanza(() => api.guardarPerfil({ nombre: 'prueba socks', servidor: 'http://1.2.3.4:80' }), 'nombre de VPN repetido');

  const id = api.agregarCuenta({ nombre: 'TikTok VPN Test', plataforma: 'TikTok', vpn: vS, vpn_on: true });
  const part = api.particion(id);
  const ses = session.fromPartition(part);

  console.log('== SOCKS5 con clave (por el puente local) ==');
  await api.prepararSesion(id);
  let r = await cargarCon(part, url);
  ok(r.texto && r.texto.includes('203.0.113.7'), `carga por la VPN: ${r.texto || r.error}`);
  ok(socks.stats.hosts.includes('prueba-vpn.test'), 'el SOCKS5 recibio el nombre (sin DNS local)');
  // HTTPS real (tunel CONNECT por el puente): el boton "Probar" de la pantalla VPNs
  const pp = await api.probarPerfil(vS);
  ok(!pp.error && pp.ip && socks.stats.hosts.includes('ipinfo.io'), `HTTPS por la VPN: ${pp.error || `${pp.ip} (${pp.country})`}`);

  console.log('== HTTP con clave (evento login) ==');
  await api.asignarVpn([id], vH, true);
  r = await cargarCon(part, url);
  ok(r.texto && r.texto.includes('proxy-http'), `carga por el proxy HTTP: ${r.texto || r.error}`);
  ok(proxyHttp.stats.pedidos407 >= 1 && proxyHttp.stats.pasadas >= 1, `pidio clave y la recibio (${JSON.stringify(proxyHttp.stats)})`);

  console.log('== Apagar / encender ==');
  await api.asignarVpn([id], undefined, false);
  ok(await ses.resolveProxy('https://www.tiktok.com/') === 'DIRECT', 'apagada: conexion directa');
  await api.asignarVpn([id], vS, true);
  ok((await ses.resolveProxy('https://www.tiktok.com/')).startsWith('PROXY 127.0.0.1:'), 'encendida: por el puente');

  console.log('== Fallo cerrado ==');
  await api.guardarPerfil({ id: vS, nombre: 'Prueba SOCKS', pais: 'MX', servidor: `socks5://127.0.0.1:${socks.puerto}`, usuario: 'usuario', clave: 'clave-MALA' });
  const visitasAntes = destino.visitas.length;
  r = await cargarCon(part, url);
  // el puente responde 502 con el motivo en texto: la web real nunca se alcanza
  ok(!(r.texto || '').includes('203.0.113.7') && destino.visitas.length === visitasAntes,
     `clave mala: no carga la web (${r.error || r.texto})`);
  ok(socks.stats.rechazadas >= 1, 'el SOCKS5 rechazo la clave mala');
  ok(/^PROXY 127\.0\.0\.1:/.test(await ses.resolveProxy('https://www.tiktok.com/')), 'sigue apuntando a la VPN, nunca DIRECT');

  // perfil borrado a mano del vpns.json -> bloqueo
  const vp = api.leerVpns();
  fs.writeFileSync(require('path').join(app.getPath('userData'), 'vpns.json'),
                   JSON.stringify({ vpns: vp.vpns.filter((v) => v.id !== vS) }));
  const s = await api.prepararSesion(id);
  ok(s.conexion.tipo === 'bloqueada', `perfil desaparecido: ${s.conexion.tipo}`);
  ok(await ses.resolveProxy('https://www.tiktok.com/') === 'PROXY 127.0.0.1:9', 'bloqueada: proxy inexistente, nunca DIRECT');
  fs.writeFileSync(require('path').join(app.getPath('userData'), 'vpns.json'), JSON.stringify(vp));

  console.log('== Gestion ==');
  await lanza(async () => api.borrarPerfil(vS), 'borrar una VPN en uso');
  await api.quitarCuenta(id);
  ok(api.borrarPerfil(vS) && api.borrarPerfil(vH), 'VPNs sin uso borradas');
  ok(!api.leerVpns().vpns.length, 'vpns.json queda vacio');
  for (const s2 of [destino, socks, proxyHttp]) s2.srv.close();
  terminar();
}

/** Limpieza de las copias de videos de TikTok y respaldo ligero (sin conexion). */
async function pruebaLimpieza() {
  const path = require('path');
  const limpieza = require('./limpieza');
  const datos = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hub-respaldo-'));   // respaldo de mentira, aparte
  const nombre = `prueba-limpieza-${Date.now()}`;
  const part = path.join(app.getPath('userData'), 'Partitions', nombre);
  const mb = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true, withFileTypes: true }) : [])
    .filter((f) => f.isFile()).reduce((n, f) => n + fs.statSync(path.join(f.parentPath, f.name)).size, 0) / 1048576;

  // El respaldo va primero, como en el hub: con las sesiones aun cerradas
  const cerrada = path.join(datos, 'Partitions', 'tt-cerrada');
  const poner = (r, n) => { fs.mkdirSync(path.dirname(path.join(cerrada, r)), { recursive: true }); fs.writeFileSync(path.join(cerrada, r), Buffer.alloc(n, 1)); };
  poner('Network/Cookies', 20480);
  poner('Cache/datos', 3 * 1048576);
  poner('IndexedDB/https_www.tiktok.com_0.indexeddb.leveldb/LOG', 100);
  poner('IndexedDB/https_www.tiktok.com_0.indexeddb.blob/7/00/19', 30 * 1048576);
  const dir = path.join(datos, 'respaldo-logins');
  for (const d of ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04', 'a-medias']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const destino = limpieza.respaldarLogins(datos);
  ok(destino && fs.existsSync(path.join(destino, 'tt-cerrada', 'Network', 'Cookies')), 'el respaldo incluye las cookies');
  ok(destino && fs.existsSync(path.join(destino, 'tt-cerrada', 'IndexedDB', 'https_www.tiktok.com_0.indexeddb.leveldb', 'LOG')), 'y las llaves de seguridad de TikTok');
  ok(destino && mb(destino) < 1, `pero no videos ni cache (${destino ? mb(destino).toFixed(2) : '?'} MB)`);
  ok(fs.readdirSync(dir).length === 3 && !fs.existsSync(path.join(dir, 'a-medias')), `quedan 3 respaldos: ${fs.readdirSync(dir).join(', ')}`);
  fs.rmSync(datos, { recursive: true, force: true });

  const ses = session.fromPartition('persist:' + nombre);
  ses.protocol.handle('https', () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
  await ses.cookies.set({ url: 'https://www.tiktok.com', name: 'sesion', value: 'x', expirationDate: Date.now() / 1000 + 9e5 });
  await ses.cookies.flushStore();
  const w = new BrowserWindow({ show: false, webPreferences: { session: ses } });
  await w.loadURL('https://www.tiktok.com/');
  const js = (c) => w.webContents.executeJavaScript(c);
  await js(`new Promise((ok, mal) => {
    const q = indexedDB.open('web_creation_draft', 3);
    q.onupgradeneeded = () => { q.result.createObjectStore('local_draft_1'); q.result.createObjectStore('resource_1'); };
    q.onerror = () => mal(q.error);
    q.onsuccess = () => {
      const tx = q.result.transaction(['local_draft_1', 'resource_1'], 'readwrite');
      const viejo = Date.now() - 3 * 864e5, video = () => new Blob([new Uint8Array(5 * 1048576).fill(7)]);
      tx.objectStore('local_draft_1').put({ updateTime: viejo }, 'BORRADOR');
      const r = tx.objectStore('resource_1');
      for (let i = 0; i < 6; i++) r.put({ updateTime: viejo, isLocked: false, data: video() }, '/viejo' + i + '/v');
      r.put({ updateTime: viejo, data: video() }, '/BORRADOR/v');
      r.put({ updateTime: Date.now(), data: video() }, '/reciente/v');
      r.put({ updateTime: viejo, isLocked: true, data: video() }, '/bloqueado/v');
      r.put({ data: video() }, '/sinfecha/v');
      tx.oncomplete = () => { q.result.close(); ok(); };
    };
  })`);
  await esperar(1000);
  const antes = mb(path.join(part, 'IndexedDB'));
  const r = await limpieza.limpiarTikTok(w.webContents);
  ok(r.borrados === 6 && r.mb === 30 && r.conservados === 4, `borra solo lo viejo sin borrador: ${JSON.stringify(r)}`);
  const quedan = await js(`new Promise((ok) => { const q = indexedDB.open('web_creation_draft'); q.onsuccess = () => {
    const k = q.result.transaction('resource_1').objectStore('resource_1').getAllKeys(); k.onsuccess = () => { q.result.close(); ok(k.result.join()); }; }; })`);
  ok(quedan === '/BORRADOR/v,/bloqueado/v,/reciente/v,/sinfecha/v', `se quedan: ${quedan}`);
  let despues = antes;
  for (let i = 0; i < 40 && despues > antes - 29; i++) { await esperar(1000); despues = mb(path.join(part, 'IndexedDB')); }
  ok(despues <= antes - 29, `el disco se libera de verdad: ${antes.toFixed(0)} MB -> ${despues.toFixed(0)} MB`);
  ok((await ses.cookies.get({ name: 'sesion' })).length === 1, 'la cookie de sesion sigue ahi');
  w.destroy();
  terminar();
}

async function ejecutar(api) {
  // Ventana oculta que no se cierra: si no, al cerrar la ultima ventana
  // temporal de una prueba salta 'window-all-closed' y la app se cierra.
  new BrowserWindow({ show: false });
  try {
    const a = process.argv;
    if (a.includes('--prueba-cuentas')) return await pruebaCuentas(api);
    if (a.includes('--prueba-vpn')) return await pruebaVpn(api);
    if (a.includes('--prueba-limpieza')) return await pruebaLimpieza();
    return await autoprueba(api);
  } catch (e) {
    console.error('ERROR INESPERADO:', e);
    app.exit(2);
  }
}

/** Foto de la interfaz (para revisar el diseno sin abrir el hub a mano). */
async function captura({ crearVentana, destino, pantalla }) {
  // ventana oculta que igual se pinta (no aparece en la pantalla del usuario)
  const win = crearVentana({ show: false, paintWhenInitiallyHidden: true });
  await new Promise((res) => win.webContents.once('did-finish-load', res));
  await esperar(2500);
  if (pantalla !== 'cuenta') {
    const boton = pantalla === 'editar' ? '#btn-editar' : `#nav-${pantalla}`;
    await win.webContents.executeJavaScript(`document.querySelector('${boton}').click()`);
    await esperar(3000);
  }
  const img = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
  fs.writeFileSync(destino, img.toPNG());
  console.log(`captura: ${destino}`);
  app.exit(0);
}

module.exports = { ejecutar, captura };
