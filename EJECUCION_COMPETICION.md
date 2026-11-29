# Telegram G2 — Guía Breve de Ejecución (Competición)

Cliente EvenHub para leer y responder mensajes reales dirigidos a un bot de Telegram desde gafas Even G2 (o EvenHub Simulator), a través de un proxy autenticado sin secretos incrustados en el cliente.

## 1. Requisitos previos

- **Node.js 22+** y **npm**.
- Bot de Telegram creado con `@BotFather` (sin webhook activo para usar `getUpdates`).
- `BACKEND_ACCESS_TOKEN` aleatorio (mínimo 16 caracteres; recomendado 64 hex) **distinto** de `TELEGRAM_BOT_TOKEN`.
- `GROQ_API_KEY` opcional (solo para dictado por voz; lectura y respuestas rápidas `OK` / `Thanks` funcionan sin Groq).

> **Seguridad:** Nunca subas `.env` ni incrustes tokens en el repositorio, en el `.ehpk` ni en capturas/vídeos.

## 2. Configuración local

```powershell
npm ci
copy .env.example .env
```

Rellena en `.env`:
- `BACKEND_ACCESS_TOKEN=<secreto-privado-min-16-chars>`
- `TELEGRAM_BOT_TOKEN=<token-de-botfather>`
- `GROQ_API_KEY=` *(opcional)*

## 3. Comprobación automática previa al arranque (Preflight)

Antes de arrancar servicios, ejecuta:

```powershell
npm run preflight
```

Verifica automáticamente:
- Versión de Node.js, presencia y validez de `.env` (sin mostrar secretos) y separación entre `BACKEND_ACCESS_TOKEN` y `TELEGRAM_BOT_TOKEN`.
- Dependencias locales (`vite`, `@evenrealities/evenhub-simulator`).
- Estado de puertos y servicios (`3000` backend `/api/health`, `5173` Vite, `9898` simulador).
- Validez del bot (`getMe`) y ausencia de webhook bloqueante (`getWebhookInfo`), sin llamar a `getUpdates`.

## 4. Ejecución local con EvenHub Simulator (Windows)

1. **Terminal 1 — Backend local:**
   ```powershell
   npm run backend
   ```
   Ejecuta automáticamente el preflight de backend y levanta el proxy en `http://127.0.0.1:3000`.
2. **Terminal 2 / Lanzador — Frontend + Simulador:**
   Ejecuta `SIMULAR_G2_WINDOWS.cmd`. Comprueba preflight, puerto `5173`, levanta Vite y abre EvenHub Simulator con `--automation-port 9898`.
3. **Conectar sesión efímera:**
   En el panel web del simulador introduce:
   - URL del backend: `http://127.0.0.1:3000` (local) o `https://telegram-g2-backend.onrender.com` (producción HTTPS).
   - `BACKEND_ACCESS_TOKEN` (no el token de Telegram).
   Pulsa **Conectar**. El estado cambiará automáticamente a `Conectado · ...` y el poller comenzará de inmediato.

> **Nota sobre consola Windows:** Evita hacer clic dentro de la ventana de consola de Vite/backend en modo selección (QuickEdit), ya que Windows pausa la salida estándar del proceso hasta pulsar `Enter`/`Esc`.

## 5. Controles G2 / Simulador

| Pantalla | Acción | Comportamiento |
|---|---|---|
| Menú | `Click` | Abrir mensajes pendientes |
| Menú / Resultado | `Long Press` | Cerrar contenedor de la app |
| Lectura | `Scroll Up` | Enviar respuesta rápida `OK` a Telegram |
| Lectura | `Scroll Down` | Enviar respuesta rápida `Thanks` a Telegram |
| Lectura | `Click` / `Double Click` | Marcar mensaje actual como leído |
| Lectura | `Long Press` | Abrir modo respuesta (dictado si hay micrófono/Groq) |
| Respuesta (`failed`) | `Click` | Reintentar envío |
| Respuesta (`unknown`) | `Click` | Bloqueado por protección contra duplicados (`Delivery unknown - not resent`) |
| Respuesta (cualquiera) | `Double Click` / `Long Press` | Descartar borrador y volver a lectura |

## 6. Pruebas y empaquetado `.ehpk` para producción HTTPS

```powershell
npm test
npm run build
```

Para generar el `.ehpk` apuntando al backend HTTPS verificado en Render:

```powershell
COMPILAR_G2_WINDOWS.cmd
```

## 7. Alcance de validación

- **Validado:** Flujo bidireccional real Telegram Bot API ↔ backend autenticado ↔ **EvenHub Simulator** (recepción en Glasses Display, respuesta rápida entregada a Telegram, confirmación de entrega, protección contra duplicados y 66 pruebas automatizadas).
- **No probado en esta entrega:** Dispositivo físico Even G2 (el simulador es el objetivo de validación en escritorio; no sustituye certificación en hardware real).
