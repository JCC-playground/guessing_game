import { extname } from 'node:path';

export const imagePrefix = '/images/';
export const uploadPrefix = '/images/uploads/';
const types = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif'],
]);

export function imageContentType(path) {
  if (typeof path !== 'string' || !path.startsWith(imagePrefix)) return;
  const segments = path.slice(imagePrefix.length).split('/');
  if (segments.some(segment => !segment || segment.trim() !== segment || segment === '.' || segment === '..'
    || /[\\?#%\x00-\x1f\x7f]/.test(segment))) return;
  return types.get(extname(path).toLowerCase());
}

export function imageExtension(bytes) {
  const header = bytes.toString('ascii', 0, 12);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'webp';
  if (header.slice(4, 8) === 'ftyp' && /avif|avis/.test(bytes.toString('ascii', 8, 64))) return 'avif';
}
