import { hostedStorage } from '../hosted-storage.js';
import { createHandler } from '../server.js';

const { handler } = createHandler({ hosted: hostedStorage() });

export default handler;
