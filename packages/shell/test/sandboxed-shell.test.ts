import {
  mkdtempSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import {
  CREDENTIAL_PATHS,
  DANGEROUS_SOCKET_PATHS,
} from '@boardwright/core';
import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  SandboxedShell,
  type SandboxRuntime,
} from '../src/index.ts';

const ENVIRONMENT = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GH_TOKEN: 'ghp_secret',
  ANTHROPIC_API_KEY: 'sk-secret',
  BOARDWRIGHT_APP_PRIVATE_KEY_FILE: '/home/me/.config/boardwright/app.pem',
  DB_SOCKET: '/run/mysqld/mysqld.sock',
  UNLISTED: 'not passed',
  SSH_AUTH_SOCK: '/run/user/1000/ssh/agent.sock',
};

/** A runtime that runs the command with Bash and no sandbox, and records what it was asked. */
class FakeRuntime implements SandboxRuntime {
  readonly initialized: SandboxRuntimeConfig[] = [];

  readonly wrapped: {
    readonly command: string;
    readonly customConfig: Partial<SandboxRuntimeConfig>;
  }[] = [];

  failInitialize = false;

  supported = true;

  errors: string[] = [];

  initialize(config: SandboxRuntimeConfig): Promise<void> {
    this.initialized.push(config);

    return this.failInitialize ? Promise.reject(new Error('bwrap not found')) : Promise.resolve();
  }

  isSupportedPlatform(): boolean {
    return this.supported;
  }

  checkDependencies(): {
    warnings: string[];
    errors: string[];
  } {
    return {
      warnings: [],
      errors: this.errors,
    };
  }

  wrapWithSandboxArgv(
    command: string,
    _binShell: string,
    customConfig: Partial<SandboxRuntimeConfig>,
  ): Promise<{
    argv: string[];
    env: Record<string, string | undefined>;
  }> {
    this.wrapped.push({
      command,
      customConfig,
    });

    // The real runtime hands back the parent's environment with its proxy settings added.
    return Promise.resolve({
      argv: [
        'bash',
        '-c',
        command,
      ],
      env: {
        ...ENVIRONMENT,
        HTTPS_PROXY: 'http://localhost:3128',
      },
    });
  }
}

function shellWith(
  runtime: FakeRuntime,
  options: {
    readonly allowUnixSockets?: boolean;
    readonly maxOutputCharacters?: number;
  } = {},
): SandboxedShell {
  return new SandboxedShell({
    sandbox: {
      allowedDomains: ['registry.npmjs.org'],
      ...options.allowUnixSockets === undefined ? {} : { allowUnixSockets: options.allowUnixSockets },
    },
    environment: ENVIRONMENT,
    loadRuntime: () => Promise.resolve(runtime),
    killGraceMs: 100,
    ...options.maxOutputCharacters === undefined ? {} : { maxOutputCharacters: options.maxOutputCharacters },
  });
}

function checkout(): string {
  return mkdtempSync(join(
    tmpdir(),
    'shell-checkout-',
  ));
}

describe('SandboxedShell', () => {
  it('runs the script in the checkout with only the listed variables, never a credential, plus the sandbox\'s proxy', async () => {
    const runtime = new FakeRuntime();
    const cwd = checkout();

    const result = await shellWith(runtime).run({
      cwd,
      script: 'pwd; env | sort; exit 4',
      timeoutMs: 30_000,
      passEnvironment: [
        'DB_SOCKET',
        'ANTHROPIC_API_KEY',
        'BOARDWRIGHT_APP_PRIVATE_KEY_FILE',
      ],
    });

    expect(result.exitCode).toBe(4);
    expect(result.isTimedOut).toBe(false);
    expect(result.output).toContain(cwd);
    expect(result.output).toContain('DB_SOCKET=/run/mysqld/mysqld.sock');
    expect(result.output).toContain('HTTPS_PROXY=http://localhost:3128');
    expect(result.output).toMatch(/^TMPDIR=.*boardwright-verify-/mu);

    for (const name of [
      'GH_TOKEN',
      'ANTHROPIC_API_KEY',
      'BOARDWRIGHT_APP_PRIVATE_KEY_FILE',
      'UNLISTED',
      'SSH_AUTH_SOCK',
    ]) {
      expect(result.output).not.toContain(`${name}=`);
    }
  });

  it('starts the sandbox once, hiding the credentials, and lets each script write only its checkout and scratch directory', async () => {
    const runtime = new FakeRuntime();
    const shell = shellWith(runtime);
    const cwd = checkout();

    for (let count = 0; count < 2; count += 1) {
      await shell.run({
        cwd,
        script: 'true',
        timeoutMs: 30_000,
        passEnvironment: [],
      });
    }

    expect(runtime.initialized).toEqual([
      {
        network: {
          allowedDomains: ['registry.npmjs.org'],
          deniedDomains: [],
          allowLocalBinding: true,
        },
        filesystem: {
          denyRead: [...CREDENTIAL_PATHS],
          allowWrite: [],
          denyWrite: [],
        },
      },
    ]);

    const [first] = runtime.wrapped;

    const writable = (first?.customConfig.filesystem?.allowWrite ?? []).map((entry) => typeof entry === 'string' ? entry : entry.path);

    const [
      checkoutPath,
      scratch = '',
    ] = writable;

    expect(first?.command).toMatch(/^bash '.*boardwright-verify-[^/]+\/verify\.sh'$/u);
    expect(checkoutPath).toBe(cwd);
    expect(scratch).toContain('boardwright-verify-');

    // The scratch directory, script included, is gone after the run.
    expect(readdirSync(tmpdir()).filter((name) => scratch.endsWith(name))).toEqual([]);
  });

  it('lets scripts use Unix sockets only when the config allows them, hiding the dangerous ones and the SSH agent', async () => {
    const runtime = new FakeRuntime();

    await shellWith(
      runtime,
      { allowUnixSockets: true },
    ).run({
      cwd: checkout(),
      script: 'true',
      timeoutMs: 30_000,
      passEnvironment: [],
    });

    expect(runtime.initialized[0]?.network.allowAllUnixSockets).toBe(true);

    expect(runtime.initialized[0]?.filesystem.denyRead).toEqual([
      ...CREDENTIAL_PATHS,
      ...DANGEROUS_SOCKET_PATHS,
      '/run/user/1000/ssh',
    ]);
  });

  it('kills the whole process group when the script runs out of time', async () => {
    const started = performance.now();

    const result = await shellWith(new FakeRuntime()).run({
      cwd: checkout(),
      script: 'echo before; sleep 30 & sleep 30',
      timeoutMs: 300,
      passEnvironment: [],
    });

    expect(result).toEqual({
      exitCode: undefined,
      output: 'before\n',
      isTimedOut: true,
    });

    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('keeps only the end of a long output', async () => {
    const result = await shellWith(
      new FakeRuntime(),
      { maxOutputCharacters: 10 },
    ).run({
      cwd: checkout(),
      script: 'echo abcdefghijklmnopqrstuvwxyz',
      timeoutMs: 30_000,
      passEnvironment: [],
    });

    expect(result.output).toBe('rstuvwxyz\n');
  });

  it('reports a script that could not start', async () => {
    const result = await shellWith(new FakeRuntime()).run({
      cwd: join(
        tmpdir(),
        'no-such-checkout-for-the-shell-test',
      ),
      script: 'true',
      timeoutMs: 30_000,
      passEnvironment: [],
    });

    expect(result.exitCode).toBeUndefined();
    expect(result.isTimedOut).toBe(false);
    expect(result.output).toContain('ENOENT');
  });

  it('fails the run when the sandbox cannot start, and tries again on the next one', async () => {
    const runtime = new FakeRuntime();
    const shell = shellWith(runtime);

    runtime.failInitialize = true;

    const request = {
      cwd: checkout(),
      script: 'true',
      timeoutMs: 30_000,
      passEnvironment: [],
    };

    await expect(shell.run(request)).rejects.toThrow('bwrap not found');

    runtime.failInitialize = false;

    await expect(shell.run(request)).resolves.toMatchObject({ exitCode: 0 });
    expect(runtime.initialized).toHaveLength(2);
  });

  it('says what the machine lacks to run a sandboxed script', async () => {
    const runtime = new FakeRuntime();

    expect(await shellWith(runtime).missingDependencies()).toEqual([]);

    runtime.errors = ['ripgrep (rg) not found'];
    expect(await shellWith(runtime).missingDependencies()).toEqual(['ripgrep (rg) not found']);

    runtime.supported = false;
    expect(await shellWith(runtime).missingDependencies()).toEqual(['The sandbox runtime does not support this platform.']);

    const unloadable = new SandboxedShell({
      sandbox: { allowedDomains: [] },
      environment: {},
      loadRuntime: () => Promise.reject(new Error('Cannot find package')),
    });

    expect(await unloadable.missingDependencies()).toEqual(['@anthropic-ai/sandbox-runtime cannot be loaded: Cannot find package']);
  });

  it('loads the sandbox runtime package by default', async () => {
    const missing = await new SandboxedShell({
      sandbox: { allowedDomains: [] },
      environment: {},
    }).missingDependencies();

    expect(missing.every((line) => !line.includes('cannot be loaded'))).toBe(true);
  });
});
