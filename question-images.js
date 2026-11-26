import { extname } from 'node:path';

export const imagePrefix = '/images/';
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
