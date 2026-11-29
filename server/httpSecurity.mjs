import { promises as fs } from "node:fs";
import path from "node:path";

function getAllowedProxyHosts(env = process.env) {
  const raw = [env?.LAZYCAT_APP_DOMAIN, env?.PPT_VIDEO_STUDIO_ALLOWED_HOSTS]
    .filter(Boolean)
    .join(",");
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => /^[a-z0-9.-]+$/u.test(item)),
  );
}

function extractHostName(host) {
  const match = String(host || "").trim().toLowerCase().match(/^([a-z0-9.-]+)(?::\d+)?$/u);
  return match ? match[1] : "";
}

export function isLocalRequest(request, options = {}) {
  const host = String(request.headers.host || "").trim();
  const hostLower = host.toLowerCase();
  const isLoopbackHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/iu.test(host);
  const allowedProxyHosts = getAllowedProxyHosts(options.env ?? process.env);
  const hostName = extractHostName(host);
  const isAllowedProxyHost = Boolean(hostName) && allowedProxyHosts.has(hostName);

  if (!isLoopbackHost && !isAllowedProxyHost) return false;

  const origin = request.headers.origin;
  if (origin) {
    const allowedOrigins = new Set();
    if (isLoopbackHost) {
      allowedOrigins.add(`http://${hostLower}`);
      for (const proxyHost of allowedProxyHosts) {
        allowedOrigins.add(`https://${proxyHost}`);
        allowedOrigins.add(`http://${proxyHost}`);
      }
    }
    if (isAllowedProxyHost) {
      allowedOrigins.add(`https://${hostLower}`);
      allowedOrigins.add(`http://${hostLower}`);
      allowedOrigins.add(`https://${hostName}`);
      allowedOrigins.add(`http://${hostName}`);
    }
    if (!allowedOrigins.has(String(origin).trim().toLowerCase())) return false;
  }

  return request.headers["sec-fetch-site"] !== "cross-site";
}

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function resolvePublicFile(projectRoot, requestPath) {
  let pathname;
  try { pathname = decodeURIComponent(requestPath.split("?")[0]); } catch { return null; }
  if (pathname.includes("\\") || pathname.includes("\0")) return null;
  if (pathname.split("/").some((part) => part.startsWith("."))) return null;
  if (pathname === "/") pathname = "/index.html";
  const allowed = pathname === "/index.html" || pathname === "/styles.css" ||
    /^\/src\/[a-zA-Z0-9_-]+\.js$/u.test(pathname) ||
    /^\/node_modules\/(fflate|html-to-image|pptxtojson|pdfjs-dist)\//u.test(pathname) ||
    /^\/generated\/(audio|native-preview)\//u.test(pathname);
  if (!allowed) return null;
  if (pathname.startsWith("/generated/") && !/\.(html|pdf|png|jpe?g|gif|svg|webp|wav|m4a|css|woff2?|ttf|otf|plist)$/iu.test(pathname)) return null;
  let target = path.join(projectRoot, pathname);
  if (!path.extname(target)) target += ".js";
  try {
    const root = await fs.realpath(projectRoot);
    target = await fs.realpath(target);
    if (!contained(root, target) || !(await fs.stat(target)).isFile()) return null;
    return target;
  } catch { return null; }
}
