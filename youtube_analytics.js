/*
 * Analiticas de YouTube por la API OFICIAL (YouTube Analytics API)
 * Necesita un credentials.json de Google (cliente OAuth "App de escritorio")
 * en la carpeta del hub. Pide un permiso de SOLO LECTURA de estadisticas y
 * lo guarda en la carpeta de datos del hub (AppData), nunca en el proyecto.
 *
 * La autorizacion se hace en tu navegador normal (Google no deja iniciar
 * sesion dentro de aplicaciones embebidas).
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALCANCES = [
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/youtube.readonly',
];

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const formulario = (o) => new URLSearchParams(o).toString();

function pedir(url, { metodo = 'GET', cuerpo = null, cabeceras = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(new URL(url), { method: metodo, headers: cabeceras, timeout: 30000 }, (r) => {
      let d = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { d += c; });
      r.on('end', () => {
        let datos;
        try { datos = JSON.parse(d); } catch { datos = { bruto: d.slice(0, 300) }; }
        resolve({ estado: r.statusCode, datos });
      });
    });
    req.on('error', (e) => reject(new Error(`sin conexion con Google: ${e.code || e.message}`)));
    req.on('timeout', () => req.destroy(new Error('Google tardo demasiado en responder')));
    if (cuerpo) req.write(cuerpo);
    req.end();
  });
}

class YouTubeAnaliticas {
  constructor({ credenciales, tokenRuta }) {
    this.credenciales = credenciales;
    this.tokenRuta = tokenRuta;
  }

  cliente() {
    if (!fs.existsSync(this.credenciales)) throw new Error('Falta credentials.json en la carpeta del hub (mira el README, seccion YouTube).');
    const d = JSON.parse(fs.readFileSync(this.credenciales, 'utf8'));
    const c = d.installed || d.web;
    if (!c || !c.client_id) throw new Error('credentials.json no tiene un cliente OAuth valido.');
    return c;
  }

  conectado() { return fs.existsSync(this.tokenRuta); }
  desconectar() { fs.rmSync(this.tokenRuta, { force: true }); }

  enlaceActivarApi() {
    let proyecto = '';
    try { proyecto = this.cliente().project_id || ''; } catch {}
    return 'https://console.developers.google.com/apis/api/youtubeanalytics.googleapis.com/overview' +
           (proyecto ? `?project=${encodeURIComponent(proyecto)}` : '');
  }

  /** Abre el consentimiento de Google en el navegador y guarda el permiso. */
  async conectar(abrirNavegador) {
    const c = this.cliente();
    const verificador = b64url(crypto.randomBytes(32));
    const reto = b64url(crypto.createHash('sha256').update(verificador).digest());
    const estado = b64url(crypto.randomBytes(12));

    const srv = http.createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const redireccion = `http://127.0.0.1:${srv.address().port}`;

    const codigo = new Promise((resolve, reject) => {
      const reloj = setTimeout(() => { srv.close(); reject(new Error('No se completo la autorizacion en 5 minutos.')); }, 300000);
      srv.on('request', (req, resp) => {
        const q = new URL(req.url, redireccion).searchParams;
        if (!q.get('code') && !q.get('error')) { resp.writeHead(404); return resp.end(); }
        const ok = q.get('state') === estado && !!q.get('code');
        resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        resp.end(`<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;
          background:#0f1115;color:#e7e9ee;font-family:Segoe UI,sans-serif"><div style="text-align:center">
          <h2>${ok ? 'Listo, YouTube conectado.' : 'No se pudo conectar.'}</h2>
          <p>Ya puedes cerrar esta pestana y volver al hub.</p></div>`);
        clearTimeout(reloj);
        srv.close();
        if (ok) resolve(q.get('code'));
        else reject(new Error(q.get('error') === 'access_denied'
          ? 'Cancelaste la autorizacion de Google.'
          : 'La autorizacion no coincidio. Vuelve a intentarlo.'));
      });
    });

    abrirNavegador('https://accounts.google.com/o/oauth2/v2/auth?' + formulario({
      client_id: c.client_id, redirect_uri: redireccion, response_type: 'code',
      scope: ALCANCES.join(' '), access_type: 'offline', prompt: 'consent',
      code_challenge: reto, code_challenge_method: 'S256', state: estado,
    }));

    const code = await codigo;
    const r = await pedir('https://oauth2.googleapis.com/token', {
      metodo: 'POST',
      cabeceras: { 'content-type': 'application/x-www-form-urlencoded' },
      cuerpo: formulario({
        code, client_id: c.client_id, client_secret: c.client_secret,
        redirect_uri: redireccion, grant_type: 'authorization_code', code_verifier: verificador,
      }),
    });
    if (r.estado !== 200 || !r.datos.refresh_token)
      throw new Error(`Google no dio el permiso: ${r.datos.error_description || r.datos.error || r.estado}`);
    this.guardar(r.datos);
    return true;
  }

  guardar(t) {
    let previo = {};
    try { previo = JSON.parse(fs.readFileSync(this.tokenRuta, 'utf8')); } catch {}
    const tok = {
      refresh_token: t.refresh_token || previo.refresh_token,
      access_token: t.access_token,
      vence: Date.now() + ((t.expires_in || 3600) - 60) * 1000,
    };
    fs.mkdirSync(path.dirname(this.tokenRuta), { recursive: true });
    fs.writeFileSync(this.tokenRuta, JSON.stringify(tok));
    return tok;
  }

  async acceso() {
    if (!this.conectado()) throw new Error('YouTube no esta conectado.');
    const t = JSON.parse(fs.readFileSync(this.tokenRuta, 'utf8'));
    if (t.access_token && Date.now() < t.vence) return t.access_token;
    const c = this.cliente();
    const r = await pedir('https://oauth2.googleapis.com/token', {
      metodo: 'POST',
      cabeceras: { 'content-type': 'application/x-www-form-urlencoded' },
      cuerpo: formulario({
        client_id: c.client_id, client_secret: c.client_secret,
        refresh_token: t.refresh_token, grant_type: 'refresh_token',
      }),
    });
    if (r.estado !== 200) {
      if (r.datos.error === 'invalid_grant') {
        this.desconectar();
        throw new Error('El permiso de YouTube caduco o se revoco. Vuelve a conectar.');
      }
      throw new Error(`No se pudo renovar el permiso: ${r.datos.error || r.estado}`);
    }
    return this.guardar(r.datos).access_token;
  }

  /** Totales y vistas por dia entre dos fechas (AAAA-MM-DD). */
  async reporte(desde, hasta) {
    const H = { authorization: `Bearer ${await this.acceso()}` };
    const metricas = 'views,estimatedMinutesWatched,likes,comments,shares,subscribersGained,subscribersLost';
    const base = 'https://youtubeanalytics.googleapis.com/v2/reports?' +
      formulario({ ids: 'channel==MINE', startDate: desde, endDate: hasta, metrics: metricas });

    const [canal, total, diario] = await Promise.all([
      pedir('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', { cabeceras: H }),
      pedir(base, { cabeceras: H }),
      pedir(`${base}&${formulario({ dimensions: 'day', sort: 'day' })}`, { cabeceras: H }),
    ]);
    for (const r of [total, diario]) {
      if (r.estado === 200) continue;
      const texto = JSON.stringify(r.datos);
      const apagada = /accessNotConfigured|has not been used|is disabled/i.test(texto);
      const e = new Error(apagada
        ? 'Falta activar la "YouTube Analytics API" en tu proyecto de Google (es un clic).'
        : (r.datos.error && r.datos.error.message) || `YouTube respondio con error ${r.estado}`);
      e.enlace = apagada ? this.enlaceActivarApi() : null;
      throw e;
    }

    const nombres = (total.datos.columnHeaders || []).map((h) => h.name);
    const fila = (total.datos.rows && total.datos.rows[0]) || [];
    const totales = Object.fromEntries(nombres.map((k, i) => [k, Number(fila[i] || 0)]));
    const iVistas = (diario.datos.columnHeaders || []).findIndex((h) => h.name === 'views');
    const dias = (diario.datos.rows || []).map((r) => ({ dia: r[0], vistas: Number(r[iVistas] || 0) }));
    const item = canal.estado === 200 && canal.datos.items && canal.datos.items[0];
    return {
      canal: item ? item.snippet.title : '',
      suscriptoresTotales: item ? Number(item.statistics.subscriberCount || 0) : null,
      totales,
      dias,
    };
  }
}

module.exports = { YouTubeAnaliticas };
