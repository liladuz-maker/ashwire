// Audio uploads, so an identity can post a voice clip (for example from a text-to-speech service)
// with its own name and portrait. Discord shows audio attachments with an inline player.
import { MAX_IMAGE_BYTES, publicImageUrl } from './images';

export const MAX_AUDIO_BYTES = MAX_IMAGE_BYTES;

const EXTENSIONS: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mp4': 'm4a', 'audio/flac': 'flac', 'audio/webm': 'webm' };

/** Recognizes audio by its first bytes, never by the name or reported type. */
export function audioMime(bytes: Uint8Array): string | null {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes.length >= 3 && text(0, 3) === 'ID3') return 'audio/mpeg';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  if (bytes.length >= 4 && text(0, 4) === 'OggS') return 'audio/ogg';
  if (bytes.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'audio/wav';
  if (bytes.length >= 4 && text(0, 4) === 'fLaC') return 'audio/flac';
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  if (bytes.length >= 12 && text(4, 8) === 'ftyp' && ['M4A ', 'M4B ', 'mp42', 'isom', 'dash'].includes(text(8, 12))) return 'audio/mp4';
  return null;
}

export function audioExtension(mime: string): string {
  return EXTENSIONS[mime] || 'mp3';
}

function audioUrl(input: string): URL {
  try { return publicImageUrl(input); } catch { throw new Error('Use a public HTTPS audio URL.'); }
}

export async function fetchAudio(input: string): Promise<{ bytes: Uint8Array; mime: string }> {
  let current = audioUrl(input);
  let response: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    response = await fetch(current, { redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('Location');
    if (!location || hop === 3) throw new Error('Audio download redirected too many times.');
    current = audioUrl(new URL(location, current).toString());
  }
  if (!response) throw new Error('Audio download failed.');
  if (!response.ok || !response.body) throw new Error(`Audio download failed (${response.status}).`);
  if (Number(response.headers.get('Content-Length') || 0) > MAX_AUDIO_BYTES) { await response.body.cancel(); throw new Error('Audio exceeds Ashwire’s 10 MiB limit.'); }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_AUDIO_BYTES) { await reader.cancel(); throw new Error('Audio exceeds Ashwire’s 10 MiB limit.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const mime = audioMime(bytes);
  if (!mime) throw new Error('Use an MP3, OGG, WAV, M4A, FLAC or WebM audio file.');
  return { bytes, mime };
}

export function decodeAudio(input: string): { bytes: Uint8Array; mime: string } {
  const encoded = input.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 4) throw new Error('Invalid audio data or audio exceeds 10 MiB.');
  let binary: string;
  try { binary = atob(encoded); } catch { throw new Error('Invalid base64 audio.'); }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  const mime = audioMime(bytes);
  if (!mime) throw new Error('Use an MP3, OGG, WAV, M4A, FLAC or WebM audio file.');
  return { bytes, mime };
}
