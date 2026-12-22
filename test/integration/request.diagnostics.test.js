import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  HttpRequestError,
  InvalidJsonResponseError,
  ResponseParserError,
  customRequest,
  lightyAssert,
} from "../../dist/index.js";
import { sendJson, sendText, withLocalHttpServer } from "../helpers/server.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const distUrl = pathToFileURL(join(repoRoot, "dist/index.js")).href;

const SECRETS = [
  "url-password",
  "query-token-value",
  "response-password",
  "custom-ssn-value",
  "cookie-value",
];

const loggerConfigs = [
  ["disabled", false],
  ["off", "off"],
  [
    "basic",
    {
      level: "basic",
      redactKeys: ["ssn"],
      requestStart() {},
      requestEnd() {},
    },
  ],
  [
    "verbose",
    {
      level: "verbose",
      redactKeys: ["ssn"],
      requestStart() {},
      response() {},
      requestEnd() {},
    },
  ],
];

function sendUser(res) {
  sendJson(
    res,
    200,
    {
      id: 42,
      profile: { role: "viewer", password: "response-password" },
      ssn: "custom-ssn-value",
    },
    { "set-cookie": "sid=cookie-value" },
  );
}

describe("failure diagnostics against a local server", () => {
  it("records the method and sanitized URL on request results", async () => {
    await withLocalHttpServer(
      async (_req, res) => sendUser(res),
      async (baseUrl) => {
        // Fetch rejects URLs with credentials, so credential removal is
        // covered by the unit tests on plain responses.
        const url = `${baseUrl}/users/42`;

        for (const [, logger] of loggerConfigs) {
          const result = await customRequest({
            method: "GET",
            url: `${url}#fragment`,
            params: { access_token: "query-token-value", page: 2 },
            logger,
          });

          assert.deepEqual(result.request, {
            method: "GET",
            url: `${baseUrl}/users/42?access_token=%5BREDACTED%5D&page=2`,
          });
        }
      },
    );
  });

  it("produces bounded, redacted failures for every logger setting", async () => {
    await withLocalHttpServer(
      async (_req, res) => sendUser(res),
      async (baseUrl) => {
        for (const [name, logger] of loggerConfigs) {
          const result = await customRequest({
            method: "GET",
            url: `${baseUrl}/users/42#url-password`,
            params: { token: "query-token-value" },
            logger,
          });

          const failures = [
            () =>
              lightyAssert.bodyContains(result, {
                profile: { role: "admin" },
              }),
            () => lightyAssert.bodyEquals(result, { id: 42 }),
            () => lightyAssert.bodyMatches(result, () => false),
            () => lightyAssert.statusCodeIs(result, 201),
            () => lightyAssert.headerIs(result, "set-cookie", "sid=other"),
          ];

          for (const run of failures) {
            let error;
            try {
              run();
            } catch (caught) {
              error = caught;
            }

            assert.ok(error instanceof assert.AssertionError, name);
            assert.match(
              error.message,
              new RegExp(
                `^GET ${escape(baseUrl)}/users/42\\?token=%5BREDACTED%5D → 200 · `,
              ),
            );

            const printed = [
              error.message,
              JSON.stringify(error.actual ?? null),
              JSON.stringify(error.expected ?? null),
            ].join("\n");
            const expectedSecrets =
              typeof logger === "object"
                ? SECRETS
                : SECRETS.filter((secret) => secret !== "custom-ssn-value");

            for (const secret of expectedSecrets) {
              assert.ok(
                !printed.includes(secret),
                `${name}: ${secret} leaked in ${printed}`,
              );
            }
          }
        }
      },
    );
  });

  it("renders redacted, path-specific failures in the Node test reporter", async () => {
    await withLocalHttpServer(
      async (_req, res) => sendUser(res),
      async (baseUrl) => {
        const fixtureDir = await mkdtemp(join(tmpdir(), "lighty-reporter-"));
        const fixture = join(fixtureDir, "failing.test.mjs");

        try {
          await writeFile(
            fixture,
            `
import { test } from "node:test";
import { customRequest, lightyAssert } from ${JSON.stringify(distUrl)};

const url = ${JSON.stringify(`${baseUrl}/users/42?api_key=query-token-value#url-password`)};

test("nested body failure", async () => {
  const result = await customRequest({
    method: "GET",
    url,
    logger: { level: "off", redactKeys: ["ssn"] },
  });
  lightyAssert.bodyContains(result, { profile: { role: "admin" }, ssn: "x" });
});

test("exact body failure", async () => {
  const result = await customRequest({ method: "GET", url, logger: false });
  lightyAssert.bodyEquals(result, { id: 42, profile: { role: "viewer", password: "expected-secret" } });
});

test("header failure", async () => {
  const result = await customRequest({ method: "GET", url, logger: false });
  lightyAssert.headerIsAbsent(result, "set-cookie");
});
`,
          );

          // Asynchronous, so this process keeps serving the child's requests.
          const child = await runNode(
            ["--test", "--test-reporter=spec", fixture],
            fixtureDir,
          );
          const output = `${child.stdout}\n${child.stderr}`;

          assert.equal(child.status, 1, output);
          assert.match(
            output,
            new RegExp(
              `GET ${escape(baseUrl)}/users/42\\?api_key=%5BREDACTED%5D → 200 · bodyContains`,
            ),
          );
          assert.match(
            output,
            /\$\.profile\.role expected 'admin', received 'viewer'/,
          );
          assert.match(output, /· bodyEquals/);
          assert.match(
            output,
            /\$\.profile\.password expected '\[REDACTED\]', received '\[REDACTED\]'/,
          );
          assert.match(
            output,
            /Expected response header 'set-cookie' to be absent/,
          );
          assert.match(output, /failing\.test\.mjs:\d+:\d+/);

          for (const secret of [...SECRETS, "expected-secret"]) {
            assert.ok(!output.includes(secret), `${secret} leaked:\n${output}`);
          }
        } finally {
          await rm(fixtureDir, { recursive: true, force: true });
        }
      },
    );
  });

  it("keeps arbitrary error messages out of requestEnd log entries", async () => {
    await withLocalHttpServer(
      async (req, res) => {
        if (req.url.startsWith("/invalid")) {
          sendText(res, 200, "{invalid", {
            "content-type": "application/json",
          });
        } else if (req.url.startsWith("/missing")) {
          sendJson(res, 404, { password: "response-password" });
        } else {
          sendUser(res);
        }
      },
      async (baseUrl) => {
        const entries = [];
        const logger = {
          level: "basic",
          requestEnd: (entry) => entries.push(entry),
        };
        const query = "?token=query-token-value";

        await assert.rejects(
          customRequest({
            method: "GET",
            url: `${baseUrl}/invalid${query}`,
            logger,
          }),
          InvalidJsonResponseError,
        );
        await assert.rejects(
          customRequest({
            method: "GET",
            url: `${baseUrl}/missing${query}`,
            throwOnHttpError: true,
            logger,
          }),
          HttpRequestError,
        );
        await assert.rejects(
          customRequest({
            method: "GET",
            url: `${baseUrl}/users${query}`,
            responseParser: (body) => {
              throw new Error(`invalid body ${JSON.stringify(body)}`);
            },
            logger,
          }),
          (error) => {
            assert.ok(error instanceof ResponseParserError);
            assert.match(error.cause.message, /invalid body/);
            assert.ok(!error.message.includes("query-token-value"));
            return true;
          },
        );

        assert.deepEqual(
          entries.map((entry) => entry.error),
          [
            {
              name: "InvalidJsonResponseError",
              message: "Failed to parse JSON response (status 200)",
            },
            {
              name: "HttpRequestError",
              message: "Request failed with status 404",
            },
            {
              name: "ResponseParserError",
              message: "Response parser rejected the response (status 200)",
            },
          ],
        );
        assert.ok(!JSON.stringify(entries).includes("query-token-value"));
        assert.ok(!JSON.stringify(entries).includes("response-password"));
      },
    );
  });
});

function runNode(args, cwd) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: withoutTestRunnerContext(process.env),
      timeout: 30_000,
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}

function withoutTestRunnerContext(env) {
  const rest = { ...env };
  delete rest.NODE_TEST_CONTEXT;
  return rest;
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
