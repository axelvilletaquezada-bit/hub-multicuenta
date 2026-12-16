/*
 * Limpieza de disco y respaldo de logins
 * ======================================
 * TikTok Studio guarda en el navegador (IndexedDB "web_creation_draft") una
 * copia completa de cada video que subes y no la borra nunca: ~110 MB por
 * video. Aqui se borran SOLO esas copias, y solo si:
 *   - no pertenecen a un borrador que siga guardado, y
 *   - tienen mas de HORAS_GRACIA horas (no se toca una subida en curso).
 * No se toca nada mas: cookies, llaves de seguridad y borradores se quedan.
 */

const path = require('path');
const fs = require('fs');

const HORAS_GRACIA = 12;
const RESPALDOS = 3;
const MUNDO = 999;                       // mundo aislado: la web no ve este codigo

const codigo = (horas) => `(async () => {
  const P = (q) => new Promise((ok, mal) => { q.onsuccess = () => ok(q.result); q.onerror = () => mal(q.error); });
  const res = { borrados: 0, mb: 0, conservados: 0 };
  if (!(await indexedDB.databases()).some((d) => d.name === 'web_creation_draft')) return res;
  const db = await P(indexedDB.open('web_creation_draft'));
  try {
    const limite = Date.now() - ${Number(horas)} * 3600000;
    const almacenes = [...db.objectStoreNames];
    const deBorradores = new Set();
    for (const s of almacenes.filter((x) => x.startsWith('local_draft_')))
      for (const k of await P(db.transaction(s).objectStore(s).getAllKeys())) deBorradores.add(String(k));
    for (const s of almacenes.filter((x) => x.startsWith('resource_'))) {
      const tx = db.transaction(s, 'readwrite');
      const fin = new Promise((ok, mal) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => mal(tx.error); });
      const q = tx.objectStore(s).openCursor();
      q.onsuccess = () => {
        const c = q.result;
        if (!c) return;
        const v = c.value || {};
        const m = /^\\/([^/]+)\\//.exec(String(c.key));          // "/<id del borrador>/<archivo>"
        const fecha = Number(v.updateTime || v.createTime);
        if (m && fecha && fecha < limite && !v.isLocked && !deBorradores.has(m[1])) {
          res.borrados++; res.mb += ((v.data && v.data.size) || 0) / 1048576;
          c.delete();
        } else res.conservados++;
        c.continue();
      };
      await fin;
    }
  } finally { db.close(); }
  res.mb = Math.round(res.mb);
  return res;
})()`;

const esTikTok = (url) => { try { return new URL(url).hostname === 'www.tiktok.com'; } catch { return false; } };

/** Borra las copias de videos ya subidos de la pestana abierta en TikTok. */
async function limpiarTikTok(wc, horas = HORAS_GRACIA) {
  if (wc.isDestroyed() || !esTikTok(wc.getURL())) return null;
  return wc.executeJavaScriptInIsolatedWorld(MUNDO, [{ code: codigo(horas) }]);
}

/** Limpia una pestana un rato despues de cargar, como mucho cada 30 minutos. */
function vigilar(wc) {
  let ultima = 0;
  wc.on('did-stop-loading', () => {
    if (Date.now() - ultima < 30 * 60000) return;
    ultima = Date.now();
    setTimeout(() => {
      if (wc.isDestroyed()) return;
      limpiarTikTok(wc)
        .then((r) => { if (r && r.borrados) console.log(`limpieza TikTok: ${r.borrados} archivos, ${r.mb} MB`); })
        .catch((e) => console.error('limpieza TikTok:', e.message));
    }, 20000);
  });
}

const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'Service Worker', 'blob_storage', 'Shared Dictionary', 'shared_proto_db', 'VideoDecodeStats']);

/**
 * Copia diaria de los logins, sin caches ni videos (pocos MB). Se guardan las
 * 3 ultimas. Se copia a una carpeta temporal y se renombra al terminar: una
 * copia a medias nunca cuenta como buena ni se queda ocupando sitio.
 */
function respaldarLogins(datos) {
  const part = path.join(datos, 'Partitions');
  const dir = path.join(datos, 'respaldo-logins');
  const tmp = path.join(dir, 'a-medias');
  const borrar = (p) => fs.rmSync(p, { recursive: true, force: true });
  try {
    if (!fs.existsSync(part)) return null;
    borrar(tmp);
    const destino = path.join(dir, new Date().toISOString().slice(0, 10));
    if (!fs.existsSync(destino)) {
      fs.cpSync(part, tmp, { recursive: true, filter: (src) => {
        const n = path.basename(src);
        return !CACHES.has(n) && !n.endsWith('.indexeddb.blob');
      } });
      // sin "Local State" (la llave que descifra las cookies) la copia no sirve
      const llave = path.join(datos, 'Local State');
      if (fs.existsSync(llave)) fs.copyFileSync(llave, path.join(tmp, 'Local State'));
      fs.renameSync(tmp, destino);
    }
    const dias = fs.readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
    for (const viejo of dias.slice(0, -RESPALDOS)) borrar(path.join(dir, viejo));
    return destino;
  } catch (e) {
    console.error('No se pudo respaldar los logins:', e.message);
    try { borrar(tmp); } catch {}
    return null;
  }
}

module.exports = { limpiarTikTok, vigilar, respaldarLogins };
