/*
  Migra el seed en D1 REMOTO. Motivo de existir: el ejecutor remoto de
  wrangler rechaza BEGIN TRANSACTION / COMMIT (usa su propia transacción),
  así que se ejecuta una copia de seed.sql sin esas dos líneas.

  USO:
      . .\scripts\load-env.ps1     # necesita CLOUDFLARE_API_TOKEN
      npm run db:seed:remote

  Ojo: los INSERT son por clave primaria — re-ejecutarlo chocará con las
  filas existentes (el seed es de una sola vez; usa db:reset:local en local).
*/

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = join(root, 'seed.remote.sql');

const sql = readFileSync(join(root, 'seed.sql'), 'utf8')
  .split(/\r?\n/)
  .filter((line) => !/^(BEGIN TRANSACTION;|COMMIT;|ROLLBACK;)$/.test(line.trim()))
  .join('\n');

writeFileSync(tmp, sql);
try {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'indusflow-db', '--remote', '--file=./seed.remote.sql'], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
  console.log('✓ seed remoto aplicado');
} finally {
  rmSync(tmp, { force: true });
}
