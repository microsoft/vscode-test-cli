/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Report } from 'c8';
import { randomUUID } from 'crypto';
import { existsSync, promises as fs, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, posix, resolve, sep } from 'path';
import { CliArgs } from './args.mjs';
import { ResolvedTestConfiguration } from './config.mjs';
import { CliExpectedError } from './error.mjs';
import { ensureArray } from './util.mjs';

const srcDirCandidates = ['src', 'lib', '.'];

/**
 * Manages collecting coverage data from test runs. All runs, regardless of
 * platform, expect coverage data given in the V8 coverage format. We then
 * use c8 to convert it to the common Istanbul format and represent it with
 * a variety of reporters.
 */
export class Coverage {
  public readonly targetDir = join(tmpdir(), `vsc-coverage-${randomUUID()}`);

  constructor(
    private readonly config: ResolvedTestConfiguration,
    private readonly args: CliArgs,
  ) {
    mkdirSync(this.targetDir, { recursive: true });
  }

  public async write() {
    const cfg = this.config.coverage || {};

    let defaultReporters = ['text-summary', 'html'];
    let reporterOptions: Record<string, Record<string, unknown>> | undefined;
    if (Array.isArray(cfg.reporter)) {
      defaultReporters = cfg.reporter;
    } else if (cfg.reporter) {
      defaultReporters = Object.keys(cfg.reporter);
      reporterOptions = cfg.reporter;
    }

    try {
      const report = new Report({
        tempDirectory: this.targetDir,
        exclude: this.resolvePatterns(cfg.exclude),
        include: this.resolvePatterns(cfg.include),
        reporter: this.args.coverageReporter?.length
          ? this.args.coverageReporter.map(String)
          : defaultReporters,
        reporterOptions,
        reportsDirectory: this.args.coverageOutput || join(this.config.dir, 'coverage'),
        src: this.getSourcesDirectories(),
        all: cfg.includeAll,
        excludeNodeModules: true,
        // not yet in the .d.ts for c8:
        //@ts-ignore
        mergeAsync: true,
      });

      // A hacky fix due to an outstanding bug in Istanbul's exclusion testing
      // code: its subdirectory checks are case-sensitive on Windows, but file
      // URIs might have mixed casing.
      //
      // Setting `relativePath: false` on the exclude bypasses this code path.
      //
      // https://github.com/istanbuljs/test-exclude/issues/43
      // https://github.com/istanbuljs/test-exclude/blob/a5b1d07584109f5f553ccef97de64c6cbfca4764/index.js#L91
      (report as any).exclude.relativePath = false;

      // While we're hacking, may as well keep hacking: we don't want to mess
      // with default excludes, but we want to exclude the .vscode-test internals
      (report as any).exclude.exclude.push('**/.vscode-test/**');

      await report.run();
    } catch (e) {
      throw new CliExpectedError(
        `Coverage report generated failed, please file an issue with original reports located in ${this.targetDir}:\n\n${e}`,
      );
    }

    await fs.rm(this.targetDir, { recursive: true, force: true, maxRetries: 3 });
  }

  /**
   * Since we match against absolute paths (see the hack in `write`), relative
   * patterns never match. The original patterns are kept untouched so that
   * anything which already worked keeps working, and for plainly relative
   * patterns an additional pattern resolved against the config directory is
   * appended. The drive letter is made case-insensitive in the added patterns
   * since file URIs might have mixed casing.
   */
  private resolvePatterns(patterns: string | string[] | undefined) {
    if (patterns === undefined) {
      return undefined;
    }

    const dir = (sep === '\\' ? this.config.dir.replace(/\\/g, '/') : this.config.dir)
      .replace(/[\\*?[\]{}()!+@]/g, '\\$&')
      .replace(/^([a-zA-Z]):\//, (_, d: string) => `[${d.toLowerCase()}${d.toUpperCase()}]:/`);

    const resolved: string[] = [];
    for (const original of ensureArray(patterns)) {
      resolved.push(original);

      const negated = original.startsWith('!');
      const pattern = negated ? original.slice(1) : original;
      if (pattern && !/^(\*\*|\/|\{|[a-zA-Z]:[\\/])/.test(pattern)) {
        // posix.normalize collapses the leading `//` of a UNC path, so add it back
        const anchored = (dir.startsWith('//') ? '/' : '') + posix.normalize(`${dir}/${pattern}`);
        resolved.push(negated ? `!${anchored}` : anchored);
      }
    }

    return resolved;
  }

  private getSourcesDirectories() {
    const srcs = new Set<string>();
    for (const test of this.config.tests) {
      const dir = this.config.extensionDevelopmentPath(test);
      let srcDir = test.srcDir;
      for (const candidate of srcDirCandidates) {
        if (srcDir) {
          break;
        }

        const candidatePath = resolve(dir[0], candidate);
        if (existsSync(candidatePath)) {
          srcDir = candidatePath;
        }
      }

      if (srcDir) {
        srcs.add(srcDir);
      }
    }

    return [...srcs];
  }
}
