export const narrationPrefix = '/audio/uploads/';

export function narrationContentType(path) {
  if (typeof path !== 'string' || !path.startsWith(narrationPrefix) ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(mp3|wav|m4a)$/.test(path.slice(narrationPrefix.length))) return;
  return { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' }[path.slice(-3)];
}

export function narrationExtension(bytes) {
  const header = bytes.toString('ascii', 0, 12);
  if (bytes.length > 44 && header.startsWith('RIFF') && header.endsWith('WAVE')) return 'wav';
  if (bytes.length > 32 && (header.startsWith('ID3') ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0))) return 'mp3';
  if (header.slice(4, 8) === 'ftyp' && bytes.toString('ascii', 8, 64).includes('M4A ')) return 'm4a';
}
