import { get } from "node:https";
import type { IncomingMessage } from "node:http";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  decodeHtmlTextEntities,
  readFirstHtmlElementText,
  removeHtmlComments,
  removeHtmlElements,
  stripHtmlMarkup,
} from "./structural-html";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_REDIRECTS = 3;

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  const [a, b] = parts;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (parts[2] === 0 || parts[2] === 2)) || (b === 88 && parts[2] === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && parts[2] === 100))) ||
    (a === 203 && b === 0 && parts[2] === 113)
  );
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0]!;
  if (isIP(normalized) === 4) return isPrivateIpv4(normalized);
  if (isIP(normalized) !== 6) return true;
  // Only global unicast IPv6. Reject transition, mapped and documentation ranges.
  const [prefix, subnet] = normalized.split(":");
  const network = parseInt(prefix, 16);
  const segment = parseInt(subnet || "0", 16);
  return !Number.isFinite(network) || network < 0x2000 || network >= 0x4000 || network === 0x2002 ||
    (network === 0x2001 && (segment < 0x200 || segment === 0xdb8)) ||
    (network === 0x3fff && segment < 0x1000);
}

async function assertPublicHttpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Only public HTTPS URLs without embedded credentials are supported");
  }
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost")) {
    throw new Error("Local and private network URLs are not supported");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("The URL resolves to a local or private network address");
  }
  return { url, hostname, address: (addresses.find(item => item.family === 4) ?? addresses[0]!).address };
}

// Connect directly to the vetted address. Preserve the original TLS and HTTP identity.
function requestPage(target: Awaited<ReturnType<typeof assertPublicHttpsUrl>>, signal: AbortSignal) {
  const { url, hostname, address } = target;
  return new Promise<IncomingMessage>((resolve, reject) => {
    get({
      hostname: address, port: Number(url.port || 443), agent: false, signal,
      servername: isIP(hostname) ? "" : hostname,
      path: url.pathname + url.search,
      headers: { Host: url.host, Accept: "text/html,text/plain;q=0.9", "User-Agent": "VerveDesignCritic/1.0" },
    }, resolve).on("error", reject);
  });
}

async function readLimitedText(response: IncomingMessage) {
  const chunks: Buffer[] = [];
  let total = 0;
  if (Number(response.headers["content-length"]) > MAX_RESPONSE_BYTES) throw new Error("The page is too large to critique");
  for await (const chunk of response) {
    total += chunk.length;
    if (total > MAX_RESPONSE_BYTES) throw new Error("The page is too large to critique");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export type DesignSource = { finalUrl: string; title: string; source: string; visibleText: string };

export function normalizeFetchedDesignSource(raw: string): Omit<DesignSource, "finalUrl"> {
  // This excerpt is untrusted model evidence, never renderable markup. Structural
  // removal avoids both regex bypasses and token-joining that can create new tags.
  const withoutComments = removeHtmlComments(raw, " ");
  const source = removeHtmlElements(
    withoutComments,
    ["script", "noscript", "iframe", "object", "embed"],
    " "
  ).slice(0, 14_000);
  const titleText = readFirstHtmlElementText(source, "title") ?? "Untitled page";
  const title = decodeHtmlTextEntities(titleText).replace(/\s+/g, " ").trim().slice(0, 300) || "Untitled page";
  const visibleDocument = removeHtmlElements(source, ["style", "title", "template"], " ");
  const visibleText = decodeHtmlTextEntities(stripHtmlMarkup(visibleDocument, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 6_000);
  return { title, source, visibleText };
}

export async function fetchPublicDesignSource(value: string): Promise<DesignSource> {
  let next = value;
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const target = await assertPublicHttpsUrl(next);
    const response = await requestPage(target, AbortSignal.timeout(8_000));
    try {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        const location = response.headers.location;
        if (!location || redirect === MAX_REDIRECTS) throw new Error("The page redirected too many times");
        next = new URL(location, target.url).href;
        continue;
      }
      if (status < 200 || status >= 300) throw new Error("The page returned HTTP " + status);
      const mime = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (mime !== "text/html" && mime !== "text/plain") throw new Error("The URL must return an HTML or plain-text page");
      return { finalUrl: target.url.href, ...normalizeFetchedDesignSource(await readLimitedText(response)) };
    } finally {
      response.destroy();
    }
  }

  throw new Error("Unable to fetch the page");
}
