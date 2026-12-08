const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function key(botToken: string, identityId: string, info = 'ashwire-inbox-v1'): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(botToken), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(identityId), info: encoder.encode(info) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptMessage(botToken: string, identityId: string, content: string, info?: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(botToken, identityId, info), encoder.encode(content)));
  const bytes = new Uint8Array(iv.length + encrypted.length);
  bytes.set(iv);
  bytes.set(encrypted, iv.length);
  return `v1:${btoa(String.fromCharCode(...bytes))}`;
}

export async function decryptMessage(botToken: string, identityId: string, value: string, info?: string): Promise<string> {
  if (!value.startsWith('v1:')) return value;
  const bytes = Uint8Array.from(atob(value.slice(3)), char => char.charCodeAt(0));
  if (bytes.length < 28) throw new Error('Invalid inbox message');
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await key(botToken, identityId, info), bytes.slice(12));
  return decoder.decode(decrypted);
}
