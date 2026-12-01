import fs from 'node:fs';
import test, { type ExecutionContext } from 'ava';
import validator from 'validator';

test('config', (t: ExecutionContext) => {
  t.log('testing');
  const prettierrcJSON = fs.readFileSync(new URL('../../.prettierrc', import.meta.url), 'utf8');
  t.deepEqual(validator.isJSON(prettierrcJSON), true);
});

test('Web requires an account issuer on a distinct origin', async (t) => {
  process.env.SECRETARY_HOST = 'https://api.example.test';
  process.env.CLIENT_ID = 'test-web';
  process.env.CLIENT_SECRET = 'test-client-secret';
  delete process.env.SECRETARY_ISSUER;
  const { SECRETARY } = await import('../../src/app/config.ts');
  const { validateSecretaryConnection } = await import('../../src/infrastructure/oidc/secretary-account.ts');

  t.throws(validateSecretaryConnection, { message: 'SECRETARY_ISSUER is required' });
  SECRETARY.ISSUER = `${SECRETARY.HOST}/`;
  t.throws(validateSecretaryConnection, { message: 'SECRETARY_ISSUER and SECRETARY_HOST must use distinct origins' });
  SECRETARY.ISSUER = 'https://auth.example.test';
  t.notThrows(validateSecretaryConnection);
});
