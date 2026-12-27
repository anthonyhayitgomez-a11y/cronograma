import app from "../_shared/app.ts";
import { env } from "../_shared/platform/env.ts";
import { hasSecret } from "../_shared/platform/gate.ts";

export async function handler(req: Request) {
  // Solo el proxy de Cloudflare Pages conoce PROXY_SECRET; así nadie puede falsear la IP del cliente.
  if (!hasSecret(req.headers.get("x-cp-proxy-secret"), env.PROXY_SECRET)) return new Response("No autorizado", { status: 401 });
  // Supabase entrega /api/<ruta>; el proxy conserva el esquema público para marcar la cookie como Secure.
  const url = new URL(req.url);
  if (req.headers.get("x-cp-proto") === "https") url.protocol = "https:";
  const method = req.method;
  const forwarded = new Request(url, { method, headers: req.headers, body: method === "GET" || method === "HEAD" ? undefined : req.body, duplex: "half" } as RequestInit);
  const res = await app(forwarded, {});
  return method === "GET" ? onlyIfChanged(req, res) : res;
}

// Ahorro de transferencia: si la respuesta es igual a la que el navegador ya tiene, se envía vacía.
// La consulta se ejecuta completa (sesión y permisos incluidos); solo se omite el envío.
async function onlyIfChanged(req: Request, res: Response) {
  if (res.status !== 200 || !(res.headers.get("content-type") || "").includes("application/json")) return res;
  const text = await res.text();
  const stable = text.replace(/"serverTime":"[^"]*"/, "");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable));
  const tag = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("x-cp-etag", tag);
  if (req.headers.get("x-cp-if-etag") !== tag) return new Response(text, { status: 200, headers });
  headers.delete("content-type");
  headers.set("x-cp-same", "1");
  return new Response(null, { status: 204, headers });
}

