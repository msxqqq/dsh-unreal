import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const installDir = process.env.DSH_INSTALL_DIR;
const executable = process.env.DSH_NODE_EXECUTABLE;
const available = Boolean(installDir && executable && existsSync(executable));

test('agent tools can discover, switch and clear a live Unreal binding', { skip: available ? false : 'DSH Desktop runtime is not available' }, () => {
  const fixture = fileURLToPath(new URL('./fixtures/unreal-service-dsh.mjs', import.meta.url));
  const result = spawnSync(executable, [fixture], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /DSH 0\.4 Unreal binding fixture passed/);
});
