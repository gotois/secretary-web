import { fileURLToPath } from 'node:url';
import { Eta } from 'eta';
import { IS_DEV } from '#env';

export const views = new Eta({
  views: fileURLToPath(new URL('./', import.meta.url)),
  defaultExtension: '.html',
  cache: !IS_DEV,
});
