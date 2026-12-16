# Hub Multicuenta

Aplicación de escritorio (Electron) para manejar **varias cuentas de TikTok, Instagram, YouTube o
cualquier otra web en una sola ventana**, cada una con su sesión guardada y, si quieres, con su
propia VPN.

- **Una pestaña por cuenta, totalmente aislada**: cookies, login y caché separados. Inicias sesión
  una vez a mano y queda guardada. Puedes tener 10 cuentas de TikTok abiertas sin que se mezclen.
- **Poca RAM**: solo se mantienen vivas las últimas N pestañas usadas (por defecto 3). Las demás se
  "duermen" sin cerrar sesión y se reabren al pulsarlas.
- **VPN / proxy por cuenta** (HTTP o SOCKS5, con o sin usuario y clave), con interruptor para
  encenderla o apagarla. Si la VPN de una cuenta falla, la pestaña **no carga**: nunca sale por tu IP
  real. También bloquea la geolocalización del navegador y las fugas de IP por WebRTC.
- **¿Desde dónde sale?**: comprueba la IP y el país reales por los que sale cada cuenta.
- **Analíticas**: YouTube con la API oficial (vistas, horas, me gusta, suscriptores por fecha). Para
  TikTok e Instagram, un botón abre sus analíticas oficiales con la sesión de esa cuenta.

> No publica nada por su cuenta y no automatiza nada: es un navegador organizado. Tú subes y
> publicas a mano, como en la web normal.

## Requisitos

- Windows 10/11 (en macOS y Linux también funciona con `npm start`).
- [Node.js](https://nodejs.org) 18 o más reciente. En Windows: `winget install OpenJS.NodeJS.LTS`

## Instalar y abrir

**Windows, la forma fácil:** doble clic en `INICIAR.bat`. La primera vez instala Electron (unos
250 MB, un par de minutos); las siguientes abre directo.

**Desde la terminal (cualquier sistema):**

```bash
npm install
npm start
```

## Uso

1. **+ Agregar cuenta** → ponle un nombre, elige la plataforma (TikTok, Instagram, YouTube u
   **Otra…** con cualquier dirección `https://`).
2. Inicia sesión en la pestaña una sola vez. La próxima vez que abras el hub seguirá iniciada.
3. **Editar cuenta** cambia el nombre o la VPN sin perder la sesión.
   **Quitar cuenta** borra la sesión guardada en el hub (tu cuenta real no se toca).
4. Atajos: `Ctrl+1` … `Ctrl+9` cambian de cuenta, `Ctrl+R` recarga.

### VPNs

1. Pantalla **VPNs** → **+ Agregar VPN** y pega los datos que te da tu proveedor: tipo (HTTP o
   SOCKS5), servidor, puerto y, si tiene, usuario y clave. Puedes pegar el servidor completo
   (`socks5://usuario:clave@1.2.3.4:1080`) y se reparte solo en los campos.
2. **Probar** te dice por qué país e IP sale.
3. Asígnala a una o varias cuentas desde la tabla, o desde el interruptor **VPN** de la barra.

Consejo: deja cada cuenta siempre con la misma VPN. Una cuenta que un día sale de un país y otro
día de otro parece más sospechosa que una que nunca cambia.

### Analíticas de YouTube (opcional)

Google exige que cada persona use su propio "cliente OAuth":

1. En [Google Cloud Console](https://console.cloud.google.com/) crea un proyecto y activa
   **YouTube Analytics API** y **YouTube Data API v3**.
2. En *APIs y servicios → Credenciales*, crea un **ID de cliente OAuth** de tipo
   **App de escritorio** y descarga el JSON.
3. Guárdalo con el nombre `credentials.json` en esta carpeta (junto a `main.js`).
   Ya está en `.gitignore`, así que no se sube a GitHub.
4. En el hub: **Analíticas → Conectar YouTube**. Se abre tu navegador para dar un permiso de solo
   lectura.

## Dónde se guardan tus datos

Todo queda en tu ordenador, en la carpeta de datos de la app (botón **Abrir carpeta de datos**):

| Sistema | Carpeta |
|---|---|
| Windows | `%APPDATA%\Hub-Multicuenta` |
| macOS | `~/Library/Application Support/Hub-Multicuenta` |
| Linux | `~/.config/Hub-Multicuenta` |

Ahí están `cuentas.json` (tus cuentas), `vpns.json` (servidores, usuarios y **claves** de las VPN),
los logins de cada cuenta (`Partitions/`) y una copia diaria de los logins (`respaldo-logins/`, se
guardan las 3 últimas). Nada de eso está en el repositorio. **No compartas esa carpeta:** quien la
tenga entra a tus cuentas.

### Espacio en disco

TikTok Studio guarda en el navegador una copia completa de cada video que subes y no la borra nunca.
El hub borra esas copias al abrir cada cuenta de TikTok, solo si tienen más de 12 horas y no son de un
borrador guardado. No toca los logins, los borradores ni tus videos originales. El respaldo diario de
logins no incluye videos.

## Pruebas

En modo prueba el hub usa una carpeta temporal y nunca toca tus cuentas reales:

```bash
npm run prueba           # arranque, sesiones, ventana, analíticas
npm run prueba-cuentas   # agregar / editar / quitar cuentas
npm run prueba-vpn       # SOCKS5 y HTTP con clave, fallo cerrado (levanta servidores locales)
npm run prueba-limpieza  # limpieza de disco y respaldo de logins
```

## Archivos

| Archivo | Qué hace |
|---|---|
| `main.js` | Proceso principal: cuentas, sesiones aisladas, pestañas, VPN, analíticas |
| `renderer.js`, `index.html`, `estilos.css` | La interfaz |
| `preload.js` | Puente seguro entre interfaz y proceso principal |
| `puente_socks.js` | Proxy local HTTP → SOCKS5 con usuario y clave (Chromium no lo trae) |
| `youtube_analytics.js` | Cliente de la YouTube Analytics API (OAuth en el navegador) |
| `limpieza.js` | Borra las copias de videos que deja TikTok y hace el respaldo diario de logins |
| `pruebas.js` | Pruebas automáticas |
| `INICIAR.bat` | Instala la primera vez y abre el hub (Windows) |
