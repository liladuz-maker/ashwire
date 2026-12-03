export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function imageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.slice(0, 6)))) return 'image/gif';
  return null;
}

export function publicImageUrl(input: string, discordOnly = false): URL {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Use a public HTTPS image URL.');
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) throw new Error('Use a public HTTPS image URL.');
  if (discordOnly && !['cdn.discordapp.com', 'media.discordapp.net'].includes(host)) throw new Error('Discord returned an unexpected attachment URL.');
  return url;
}

export function discordMediaUrl(input: string): URL {
  const url = publicImageUrl(input);
  if (!['cdn.discordapp.com', 'media.discordapp.net', 'media.tenor.com', 'media.giphy.com', 'i.giphy.com'].includes(url.hostname.toLowerCase())) throw new Error('Discord returned an unsupported image host.');
  return url;
}

export async function fetchImage(url: URL): Promise<{ bytes: Uint8Array; mime: string }> {
  let current = url;
  let response: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    response = await fetch(current, { redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('Location');
    if (!location || hop === 3) throw new Error('Image download redirected too many times.');
    current = publicImageUrl(new URL(location, current).toString());
  }
  if (!response) throw new Error('Image download failed.');
  if (!response.ok || !response.body) throw new Error(`Image download failed (${response.status}).`);
  const reported = Number(response.headers.get('Content-Length') || 0);
  if (reported > MAX_IMAGE_BYTES) { await response.body.cancel(); throw new Error('Image exceeds Ashwire’s 10 MiB limit.'); }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value: bytes } = await reader.read();
    if (done) break;
    size += bytes.length;
    if (size > MAX_IMAGE_BYTES) { await reader.cancel(); throw new Error('Image exceeds Ashwire’s 10 MiB limit.'); }
    chunks.push(bytes);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const mime = imageMime(bytes);
  if (!mime) throw new Error('Use a PNG, JPEG, WebP, or GIF image.');
  return { bytes, mime };
}

export function decodeImage(input: string): { bytes: Uint8Array; mime: string } {
  const encoded = input.replace(/^data:image\/(?:png|jpeg|webp|gif);base64,/i, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) throw new Error('Invalid image data or image exceeds 10 MiB.');
  let binary: string;
  try { binary = atob(encoded); } catch { throw new Error('Invalid base64 image.'); }
  if (binary.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds Ashwire’s 10 MiB limit.');
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  const mime = imageMime(bytes);
  if (!mime) throw new Error('Use a PNG, JPEG, WebP, or GIF image.');
  return { bytes, mime };
}

export function encodeImage(bytes: Uint8Array): string {
  let encoded = '';
  for (let index = 0; index < bytes.length; index += 0x8000) encoded += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(encoded);
}

export async function viewingImage(url: URL) {
  const original = await fetchImage(url);
  if (original.bytes.length <= 2_900_000) return { ...original, resized: false };
  for (const width of [1600, 800]) {
    const response = await fetch(url, { redirect: 'manual', cf: { image: { width, height: width, fit: 'scale-down', format: 'webp', quality: 82, anim: false } } });
    if (!response.ok) continue;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length <= 1_500_000 && imageMime(bytes) === 'image/webp') return { bytes, mime: 'image/webp', resized: true };
  }
  throw new Error('A smaller viewing preview could not be produced.');
}
