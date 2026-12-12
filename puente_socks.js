/*
 * Puente local HTTP -> SOCKS5 con usuario y clave
 * ===============================================
 * El navegador (Chromium) no sabe autenticarse en un proxy SOCKS5, y eso es
 * justo lo que dan casi todas las VPN comerciales (NordVPN, Surfshark, ...).
 * Aqui se levanta un proxy HTTP en 127.0.0.1 que por detras habla SOCKS5,
 * con usuario y clave, contra la VPN. Las pestanas apuntan a este puente.
 *
 * Solo escucha en 127.0.0.1: nada fuera de este ordenador puede usarlo.
 */

const net = require('net');
const http = require('http');

/** Lee exactamente N bytes de un socket, en orden. */
function lector(sock) {
  let buf = Buffer.alloc(0);
  let pend = null;
  const revisar = () => {
    if (pend && buf.length >= pend.n) {
      const out = buf.subarray(0, pend.n);
      buf = buf.subarray(pend.n);
      const p = pend; pend = null; p.res(out);
    }
  };
  const alDato = (d) => { buf = Buffer.concat([buf, d]); revisar(); };
  sock.on('data', alDato);
  return {
    leer: (n) => new Promise((res, rej) => { pend = { n, res, rej }; revisar(); }),
    soltar: () => { sock.pause(); sock.off('data', alDato); const r = buf; buf = Buffer.alloc(0); return r; },
    fallar: (e) => { if (pend) { const p = pend; pend = null; p.rej(e); } },
  };
}

/** Abre un tunel hacia host:puerto a traves del servidor SOCKS5 'up'. */
function conectarSocks(up, host, puerto, esperaMs = 15000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(up.puerto, up.host);
    const r = lector(sock);
    let hecho = false;
    const terminar = (err, ok) => {
      if (hecho) return;
      hecho = true;
      clearTimeout(reloj);
      if (err) { sock.destroy(); reject(err); } else resolve(ok);
    };
    const reloj = setTimeout(() => terminar(new Error('la VPN no responde (tiempo agotado)')), esperaMs);
    sock.on('error', (e) => { r.fallar(e); terminar(new Error(`no se pudo conectar con la VPN: ${e.code || e.message}`)); });
    sock.on('close', () => r.fallar(new Error('la VPN cerro la conexion')));

    sock.once('connect', async () => {
      try {
        const conClave = !!up.usuario;
        sock.write(Buffer.from(conClave ? [5, 1, 2] : [5, 1, 0]));
        const [ver, metodo] = await r.leer(2);
        if (ver !== 5) throw new Error('ese servidor no es SOCKS5');
        if (metodo === 0xff) throw new Error(conClave ? 'la VPN no acepta usuario y clave' : 'la VPN pide usuario y clave');
        if (metodo === 2) {
          const u = Buffer.from(up.usuario || ''), p = Buffer.from(up.clave || '');
          sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          const [, estado] = await r.leer(2);
          if (estado !== 0) throw new Error('usuario o clave de la VPN incorrectos');
        }
        const h = Buffer.from(host);
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([puerto >> 8, puerto & 0xff])]));
        const cab = await r.leer(4);
        if (cab[1] !== 0) throw new Error(`la VPN no pudo llegar a ${host} (codigo ${cab[1]})`);
        const largo = cab[3] === 1 ? 4 : cab[3] === 4 ? 16 : (await r.leer(1))[0];
        await r.leer(largo + 2);
        const resto = r.soltar();
        if (resto.length) sock.unshift(resto);
        terminar(null, sock);
      } catch (e) {
        terminar(e);
      }
    });
  });
}

function separarHostPuerto(s, defecto) {
  const i = s.lastIndexOf(':');
  let host = i > -1 ? s.slice(0, i) : s;
  if (host.startsWith('[')) host = host.slice(1, -1);
  return [host, Number(i > -1 ? s.slice(i + 1) : defecto) || defecto];
}

/**
 * Levanta el puente. up = { host, puerto, usuario, clave }.
 * Devuelve { puerto, cerrar }.
 */
function crearPuente(up) {
  const server = http.createServer((req, res) => {
    // Peticion HTTP sin cifrar (casi nunca: todo va por HTTPS/CONNECT)
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    const port = Number(u.port) || 80;
    conectarSocks(up, u.hostname, port).then((sock) => {
      const cab = { ...req.headers };
      delete cab['proxy-connection'];
      const preq = http.request({
        host: u.hostname, port, method: req.method, path: u.pathname + u.search,
        headers: cab, createConnection: () => sock,
      }, (pres) => { res.writeHead(pres.statusCode, pres.headers); pres.pipe(res); });
      // el tunel llega pausado (ver lector.soltar): se reanuda cuando http ya escucha
      preq.once('socket', (s) => s.resume());
      preq.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(preq);
    }, (e) => {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(e.message);
    });
  });

  // HTTPS: el navegador pide un tunel con CONNECT
  server.on('connect', (req, cliente, head) => {
    cliente.on('error', () => {});
    const [host, port] = separarHostPuerto(req.url, 443);
    conectarSocks(up, host, port).then((remoto) => {
      cliente.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) remoto.write(head);
      const cerrar = () => { remoto.destroy(); cliente.destroy(); };
      remoto.on('error', cerrar); remoto.on('close', cerrar);
      cliente.on('close', cerrar);
      remoto.pipe(cliente);
      cliente.pipe(remoto);
    }, () => {
      cliente.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
  });
  server.on('clientError', (_e, s) => s.destroy());

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      puerto: server.address().port,
      cerrar: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

module.exports = { crearPuente, conectarSocks, lector };
