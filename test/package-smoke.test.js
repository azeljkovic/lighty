import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "..");
const smokeTestTimeoutMs = 120_000;
const toughCookieVersion = "6.1.1";

describe("package smoke test", () => {
  it(
    "packs, installs, and imports the published package",
    { timeout: smokeTestTimeoutMs },
    async () => {
      await withPackedProject(async ({ projectDir, install, env }) => {
        install();
        assert.deepEqual(
          (await readdir(join(projectDir, "node_modules"))).filter(
            (name) => !name.startsWith("."),
          ),
          ["@azeljkovic"],
          "the package should not install any dependencies",
        );

        const smokeTestPath = join(projectDir, "import-lighty.mjs");
        await writeFile(
          smokeTestPath,
          [
            'import assert from "node:assert/strict";',
            "import {",
            "  bodyEquals,",
            "  bodyMatchesSchema,",
            "  cookieExists,",
            "  createClient,",
            "  eventually,",
            "  headerIs,",
            "  headerIsAbsent,",
            "  lightyAssert,",
            "  lightyRequest,",
            "  customRequest,",
            "  ResponseParserError,",
            "  statusCodeIs,",
            "  withServer,",
            '} from "@azeljkovic/lighty";',
            "",
            'assert.equal(typeof bodyEquals, "function");',
            'assert.equal(typeof bodyMatchesSchema, "function");',
            'assert.equal(typeof cookieExists, "function");',
            'assert.equal(typeof createClient, "function");',
            'assert.equal(typeof eventually, "function");',
            'assert.equal(typeof headerIs, "function");',
            'assert.equal(typeof headerIsAbsent, "function");',
            'assert.equal(typeof ResponseParserError, "function");',
            'assert.equal(typeof lightyAssert.responseIsOk, "function");',
            'assert.equal(typeof lightyRequest.getRequest, "function");',
            'assert.equal(typeof customRequest, "function");',
            'assert.equal(typeof statusCodeIs, "function");',
            "",
            "const result = await withServer(",
            "  (_req, res) => res.end(),",
            '  (client) => client.getRequest("/"),',
            ");",
            "assert.equal(result.status, 200);",
            "lightyAssert.responseTimeIsBelow(result, 60_000);",
            "",
          ].join("\n"),
        );

        run(process.execPath, [smokeTestPath], { cwd: projectDir, env });
      });
    },
  );

  it(
    "keeps a session with tough-cookie in a separate project",
    { timeout: smokeTestTimeoutMs },
    async () => {
      await withPackedProject(async ({ projectDir, install, env }) => {
        install(`tough-cookie@${toughCookieVersion}`);

        const fixturePath = join(projectDir, "tough-cookie.ts");
        await copyFile(join(testDir, "consumer/tough-cookie.ts"), fixturePath);

        run(
          process.execPath,
          [
            join(repoRoot, "node_modules/typescript/bin/tsc"),
            "--ignoreConfig",
            "--noEmit",
            "--strict",
            "--target",
            "es2022",
            "--module",
            "nodenext",
            "--typeRoots",
            join(repoRoot, "node_modules/@types"),
            "--types",
            "node",
            fixturePath,
          ],
          { cwd: projectDir, env },
        );
        run(process.execPath, [fixturePath], { cwd: projectDir, env });
      });
    },
  );
});

/** Packs lighty and creates an empty ESM project that can install it. */
async function withPackedProject(test) {
  const packDir = await mkdtemp(join(tmpdir(), "lighty-pack-"));
  const projectDir = await mkdtemp(join(tmpdir(), "lighty-project-"));
  const npmCacheDir = await mkdtemp(join(tmpdir(), "lighty-npm-cache-"));
  const env = {
    NPM_CONFIG_CACHE: npmCacheDir,
    npm_config_cache: npmCacheDir,
  };

  try {
    const packOutput = run(
      "npm",
      ["pack", "--json", "--pack-destination", packDir],
      { env },
    );
    const [packedPackage] = parsePackOutput(packOutput);
    assert.equal(packedPackage.name, "@azeljkovic/lighty");
    assert.ok(
      packedPackage.files.some((file) => file.path === "dist/index.js"),
      "packed package should include dist/index.js",
    );

    const tarballPath = isAbsolute(packedPackage.filename)
      ? packedPackage.filename
      : join(packDir, packedPackage.filename);

    await writeFile(
      join(projectDir, "package.json"),
      JSON.stringify({ private: true, type: "module" }, null, 2),
    );

    const install = (...packages) =>
      run(
        "npm",
        [
          "install",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          tarballPath,
          ...packages,
        ],
        { cwd: projectDir, env },
      );

    await test({ projectDir, install, env });
  } finally {
    await rm(packDir, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
    await rm(npmCacheDir, { recursive: true, force: true });
  }
}

function run(command, args, options = {}) {
  const { env, ...spawnOptions } = options;
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_fund: "false",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    ...spawnOptions,
  });

  assert.equal(
    result.status,
    0,
    [
      `Command failed: ${command} ${args.join(" ")}`,
      result.stdout.trim(),
      result.stderr.trim(),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );

  return result.stdout.trim();
}

function parsePackOutput(output) {
  const jsonStart = output.lastIndexOf("\n[");
  const start = jsonStart === -1 ? output.indexOf("[") : jsonStart;

  assert.notEqual(start, -1, "npm pack should emit JSON package metadata");

  return JSON.parse(output.slice(start));
}
