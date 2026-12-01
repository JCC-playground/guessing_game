import { hostedStorage } from '../hosted-storage.js';
import { createHandler } from '../server.js';

const { handler } = createHandler({ hosted: hostedStorage() });

export default function quiz(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/api/quiz' && url.searchParams.has('__quiz_path')) {
    url.pathname = url.searchParams.get('__quiz_path');
    url.searchParams.delete('__quiz_path');
    request.url = url.pathname + url.search;
  }
  return handler(request, response);
}
