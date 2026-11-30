/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Coverage } from '../out/cli/coverage.mjs';
import { ResolvedTestConfiguration } from '../out/cli/config.mjs';
import { CliExpectedError } from '../out/cli/error.mjs';

async function createCoverage(t, coverageConfig = { reporter: [] }) {
  const config = await ResolvedTestConfiguration.load(
    { tests: [], coverage: coverageConfig },
    join(tmpdir(), '.vscode-test.mjs'),
  );
  const coverage = new Coverage(config, {});
  const targetDir = resolve(coverage.targetDir);
  assert.ok(targetDir.startsWith(join(resolve(tmpdir()), 'vsc-coverage-')));
  const remove = fs.rm.bind(fs);
  t.after(() => remove(targetDir, { recursive: true, force: true, maxRetries: 3 }));
  await fs.writeFile(join(targetDir, 'coverage.json'), '{"result":[]}');
  return coverage;
}

test('coverage cleanup enables bounded retries after report generation', async (t) => {
  const coverage = await createCoverage(t);
  const remove = t.mock.method(fs, 'rm', async () => {});

  await coverage.write();

  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(remove.mock.calls[0].arguments, [
    coverage.targetDir,
    { recursive: true, force: true, maxRetries: 3 },
  ]);
});

test('coverage cleanup still propagates persistent filesystem errors', async (t) => {
  const coverage = await createCoverage(t);
  const error = Object.assign(new Error('directory remains busy'), { code: 'ENOTEMPTY' });
  t.mock.method(fs, 'rm', async () => {
    throw error;
  });

  await assert.rejects(coverage.write(), (actual) => actual === error);
});

test('failed report generation preserves the raw coverage data', async (t) => {
  const coverage = await createCoverage(t, { reporter: ['vscode-test-missing-reporter'] });
  const rawPath = join(coverage.targetDir, 'coverage.json');
  const remove = t.mock.method(fs, 'rm', async () => {});

  await assert.rejects(coverage.write(), (error) => {
    assert.ok(error instanceof CliExpectedError);
    assert.ok(error.message.includes(coverage.targetDir));
    return true;
  });
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(await fs.readFile(rawPath, 'utf8'), '{"result":[]}');
});

test('successful report generation removes the temporary coverage directory', async (t) => {
  const coverage = await createCoverage(t);

  await coverage.write();

  await assert.rejects(fs.stat(coverage.targetDir), { code: 'ENOENT' });
});
