// Puente seguro entre la interfaz y el proceso principal.
// La interfaz solo puede pedir estas operaciones concretas, nada mas.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTOS = new Set(['vistas', 'vista-evento']);
const inv = (canal) => (...args) => ipcRenderer.invoke(canal, ...args);

contextBridge.exposeInMainWorld('hub', {
  // cuentas
  config:             inv('config'),
  agregarCuenta:      inv('agregar-cuenta'),
  quitarCuenta:       inv('quitar-cuenta'),
  editarCuenta:       inv('editar-cuenta'),
  // pestanas
  mostrar:            inv('mostrar'),
  navegar:            inv('navegar'),
  pestanasVivas:      inv('pestanas-vivas'),
  memoria:            inv('memoria'),
  limites:            (r) => ipcRenderer.send('limites', r),
  pantallaCuenta:     (si) => ipcRenderer.send('pantalla-cuenta', si),
  // VPN
  dondeEstoy:         inv('donde-estoy'),
  vpnGuardar:         inv('vpn-guardar'),
  vpnBorrar:          inv('vpn-borrar'),
  vpnProbar:          inv('vpn-probar'),
  vpnAsignar:         inv('vpn-asignar'),
  // analiticas
  analiticas:         inv('analiticas'),
  ytConectar:         inv('yt-conectar'),
  ytDesconectar:      inv('yt-desconectar'),
  abrirExterno:       inv('abrir-externo'),
  abrirDatos:         inv('abrir-datos'),
  // eventos del proceso principal
  on: (canal, fn) => {
    if (!EVENTOS.has(canal)) return;
    ipcRenderer.on(canal, (_e, ...args) => fn(...args));
  },
});
