// Conexión con el servidor de la plataforma (Netlify Functions + Netlify Database) y Web Push.
// La sesión vive en una cookie HttpOnly emitida por el servidor; este archivo nunca maneja secretos.

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// Última respuesta de cada consulta (solo en memoria): si no cambió, el servidor no la vuelve a enviar.
const seen = new Map();

export async function api(path, { method = 'GET', body } = {}) {
  const prev = method === 'GET' ? seen.get(path) : undefined;
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? (prev ? { 'x-cp-if-etag': prev.tag } : {}) : { 'content-type': 'application/json', 'x-cp-request': '1' },
      body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Sin conexión con el servidor.', 0);
  }
  if (prev && res.status === 204 && res.headers.get('x-cp-same') === '1') {
    const same = JSON.parse(prev.text);
    if (same.serverTime) same.serverTime = new Date().toISOString();
    return same;
  }
  let data = {}, text = '';
  try { text = await res.text(); data = JSON.parse(text); } catch { /* respuesta vacía */ }
  if (!res.ok) throw new ApiError(data.error || `Error ${res.status}`, res.status);
  const tag = res.headers.get('x-cp-etag');
  if (method === 'GET' && tag) seen.set(path, { tag, text });
  return data;
}

// ── Web Push ──
export function pushSupport() {
  const ua = navigator.userAgent || '';
  const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return { supported, ios, standalone, permission: 'Notification' in window ? Notification.permission : 'unsupported' };
}

export function deviceLabel() {
  const ua = navigator.userAgent || '';
  const os = /android/i.test(ua) ? 'Android' : /iphone|ipod/i.test(ua) ? 'iPhone' : /ipad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad' : /windows/i.test(ua) ? 'Windows' : /mac os/i.test(ua) ? 'Mac' : /linux/i.test(ua) ? 'Linux' : 'Dispositivo';
  const browser = /edg\//i.test(ua) ? 'Edge' : /opr\//i.test(ua) ? 'Opera' : /samsungbrowser/i.test(ua) ? 'Samsung Internet' : /firefox|fxios/i.test(ua) ? 'Firefox' : /chrome|crios/i.test(ua) ? 'Chrome' : /safari/i.test(ua) ? 'Safari' : 'Navegador';
  return `${os} · ${browser}`;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
const sameKey = (a, b) => {
  if (!a || !b) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

export async function currentPushSubscription() {
  if (!pushSupport().supported) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

// Solo se llama cuando la persona pulsa «Activar notificaciones».
export async function enablePush() {
  const s = pushSupport();
  if (s.ios && !s.standalone) throw new ApiError('En iPhone o iPad, primero añade la plataforma a la pantalla de inicio (Compartir → «Añadir a pantalla de inicio») y ábrela desde ese icono. Requiere iOS 16.4 o posterior.', 0);
  if (!s.supported) throw new ApiError('Este navegador no admite notificaciones push. Seguirás recibiendo los avisos dentro de la plataforma.', 0);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new ApiError(permission === 'denied' ? 'El permiso fue bloqueado. Actívalo desde los ajustes del navegador o del dispositivo (Notificaciones → Conquistadores Pentecostales).' : 'No se concedió el permiso de notificaciones.', 0);
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api('push/key');
  const key = urlBase64ToUint8Array(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), label: deviceLabel() } });
  return sub;
}

export async function disablePushOnThisDevice() {
  const sub = await currentPushSubscription();
  if (!sub) return;
  try { await api('push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); } catch { /* se elimina igualmente en el dispositivo */ }
  await sub.unsubscribe();
}

// Comparación estable de registros (orden de claves independiente).
export function stableHash(v) {
  const walk = (x) => Array.isArray(x) ? `[${x.map(walk).join(',')}]` : x && typeof x === 'object'
    ? `{${Object.keys(x).filter((k) => x[k] !== undefined && k !== 'serverUpdatedAt').sort().map((k) => `${JSON.stringify(k)}:${walk(x[k])}`).join(',')}}`
    : JSON.stringify(x ?? null);
  return walk(v);
}
