import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HttpRequestError,
  InvalidJsonResponseError,
  ResponseParserError,
  createClient,
  customRequest,
  getRequest,
} from "../../dist/index.js";
import { assertRejectsWithError } from "../helpers/errors.js";
import {
  sendEmpty,
  sendJson,
  sendText,
  withLocalHttpServer,
} from "../helpers/server.js";

const user = { id: 1, name: "Ada" };
const problem = {
  type: "https://example.test/problems/not-found",
  title: "Not Found",
  status: 404,
  code: "not_found",
};

function routes(req, res) {
  const { pathname } = new URL(req.url, "http://localhost");

  switch (pathname) {
    case "/user":
      return sendJson(res, 200, user);
    case "/bad-json":
      return sendText(res, 200, "{oops", {
        "content-type": "application/json",
      });
    case "/missing":
      return sendJson(res, 404, problem, {
        "content-type": "application/problem+json",
      });
    case "/bad-json-error":
      return sendText(res, 502, "{oops", {
        "content-type": "application/json",
      });
    case "/text-error":
      return sendText(res, 500, "upstream unavailable");
    case "/empty":
      return sendEmpty(res, 204);
    case "/redirect":
      return sendEmpty(res, 302, { location: "/user" });
    default:
      return sendText(res, 418, "unexpected route");
  }
}

function countingParser(implementation = (body) => body) {
  const calls = [];
  const parser = (body, response) => {
    calls.push({ body, status: response.status });
    return implementation(body, response);
  };

  return { parser, calls };
}

function requireUser(body) {
  if (typeof body?.id !== "number") {
    throw new Error("schema: id required");
  }

  return { ...body, parsed: true };
}

const scopes = ["success", "all"];

describe("response parsers and HTTP errors", () => {
  for (const scope of scopes) {
    describe(`responseParserScope: ${scope}`, () => {
      it("runs the parser once on a valid 2xx body and returns its output", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          for (const throwOnHttpError of [false, true]) {
            const { parser, calls } = countingParser(requireUser);
            const result = await getRequest(`${baseUrl}/user`, {
              responseParser: parser,
              responseParserScope: scope,
              throwOnHttpError,
              logger: false,
            });

            assert.deepEqual(result.data, { ...user, parsed: true });
            assert.deepEqual(calls, [{ body: user, status: 200 }]);
          }
        });
      });

      it("throws InvalidJsonResponseError for malformed 2xx JSON without parsing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          for (const throwOnHttpError of [false, true]) {
            const { parser, calls } = countingParser();

            await assertRejectsWithError(
              getRequest(`${baseUrl}/bad-json`, {
                responseParser: parser,
                responseParserScope: scope,
                throwOnHttpError,
                logger: false,
              }),
              InvalidJsonResponseError,
              (error) => {
                assert.equal(error.status, 200);
                assert.equal(error.body, "{oops");
                assert.ok(error.cause instanceof SyntaxError);
              },
            );
            assert.equal(calls.length, 0);
          }
        });
      });

      it("wraps a rejecting async parser with sanitized request context", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          for (const throwOnHttpError of [false, true]) {
            const cause = new Error("schema: id required");
            const { parser, calls } = countingParser(async () => {
              throw cause;
            });

            await assertRejectsWithError(
              getRequest(`${baseUrl}/user?token=secret-token-value`, {
                responseParser: parser,
                responseParserScope: scope,
                throwOnHttpError,
                logger: false,
              }),
              ResponseParserError,
              (error) => {
                assert.equal(error.name, "ResponseParserError");
                assert.equal(error.cause, cause);
                assert.equal(error.status, 200);
                assert.deepEqual(error.body, user);
                assert.deepEqual(error.request, {
                  method: "GET",
                  url: `${baseUrl}/user?token=%5BREDACTED%5D`,
                });
                assert.equal(
                  error.message,
                  `Response parser rejected GET ${baseUrl}/user?token=%5BREDACTED%5D (status 200)`,
                );
                assert.ok(!error.message.includes("secret-token-value"));
              },
            );
            assert.equal(calls.length, 1);
          }
        });
      });

      it("throws HttpRequestError for a non-2xx body without parsing when throwing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser(requireUser);

          await assertRejectsWithError(
            getRequest(`${baseUrl}/missing`, {
              responseParser: parser,
              responseParserScope: scope,
              throwOnHttpError: true,
              logger: false,
            }),
            HttpRequestError,
            (error) => {
              assert.equal(error.status, 404);
              assert.equal(
                error.headers["content-type"],
                "application/problem+json",
              );
              assert.deepEqual(error.body, problem);
              assert.equal(error.cause, undefined);
            },
          );
          assert.equal(calls.length, 0);
        });
      });

      it("throws HttpRequestError with raw text for malformed non-2xx JSON when throwing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser();

          await assertRejectsWithError(
            getRequest(`${baseUrl}/bad-json-error`, {
              responseParser: parser,
              responseParserScope: scope,
              throwOnHttpError: true,
              logger: false,
            }),
            HttpRequestError,
            (error) => {
              assert.equal(error.status, 502);
              assert.equal(error.body, "{oops");
              assert.ok(error.cause instanceof InvalidJsonResponseError);
              assert.ok(error.cause.cause instanceof SyntaxError);
            },
          );
          assert.equal(calls.length, 0);
        });
      });

      it("preserves InvalidJsonResponseError for malformed non-2xx JSON when not throwing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser();

          await assertRejectsWithError(
            getRequest(`${baseUrl}/bad-json-error`, {
              responseParser: parser,
              responseParserScope: scope,
              logger: false,
            }),
            InvalidJsonResponseError,
            (error) => {
              assert.equal(error.status, 502);
              assert.equal(error.body, "{oops");
            },
          );
          assert.equal(calls.length, 0);
        });
      });

      it("throws HttpRequestError for a 500 text body without parsing when throwing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser(requireUser);

          await assertRejectsWithError(
            getRequest(`${baseUrl}/text-error`, {
              responseParser: parser,
              responseParserScope: scope,
              throwOnHttpError: true,
              logger: false,
            }),
            HttpRequestError,
            (error) => {
              assert.equal(error.status, 500);
              assert.equal(error.body, "upstream unavailable");
            },
          );
          assert.equal(calls.length, 0);
        });
      });

      it("runs the parser on an empty 204 response", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser(() => "no content");
          const result = await getRequest(`${baseUrl}/empty`, {
            responseParser: parser,
            responseParserScope: scope,
            logger: false,
          });

          assert.equal(result.status, 204);
          assert.equal(result.data, "no content");
          assert.deepEqual(calls, [{ body: undefined, status: 204 }]);
        });
      });

      it("treats a manual 3xx as non-2xx when throwing", async () => {
        await withLocalHttpServer(routes, async (baseUrl) => {
          const { parser, calls } = countingParser();

          await assertRejectsWithError(
            getRequest(`${baseUrl}/redirect`, {
              redirect: "manual",
              responseParser: parser,
              responseParserScope: scope,
              throwOnHttpError: true,
              logger: false,
            }),
            HttpRequestError,
            (error) => assert.equal(error.status, 302),
          );
          assert.equal(calls.length, 0);
        });
      });
    });
  }

  it("returns a non-2xx body unparsed with scope success when not throwing", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      for (const path of ["/missing", "/text-error", "/redirect"]) {
        const { parser, calls } = countingParser(requireUser);
        const result = await getRequest(`${baseUrl}${path}`, {
          redirect: "manual",
          responseParser: parser,
          responseParserScope: "success",
          logger: false,
        });

        assert.equal(result.ok, false);
        assert.equal(calls.length, 0, path);
      }

      const result = await getRequest(`${baseUrl}/missing`, {
        responseParser: requireUser,
        responseParserScope: "success",
        logger: false,
      });
      assert.deepEqual(result.data, problem);
    });
  });

  it("parses a non-2xx body with scope all when not throwing", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      const { parser, calls } = countingParser((body) => ({
        envelope: body,
      }));
      const result = await getRequest(`${baseUrl}/missing`, {
        responseParser: parser,
        responseParserScope: "all",
        logger: false,
      });

      assert.equal(result.status, 404);
      assert.deepEqual(result.data, { envelope: problem });
      assert.deepEqual(calls, [{ body: problem, status: 404 }]);
    });
  });

  it("defaults to scope all", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      const { parser, calls } = countingParser();

      await customRequest({
        method: "GET",
        url: `${baseUrl}/missing`,
        responseParser: parser,
        logger: false,
      });

      assert.equal(calls.length, 1);
    });
  });

  it("supports schema objects for both scopes", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      let parseCalls = 0;
      const schema = {
        async parse(body) {
          parseCalls += 1;
          return requireUser(body);
        },
      };

      const success = await getRequest(`${baseUrl}/user`, {
        responseParser: schema,
        responseParserScope: "success",
        logger: false,
      });
      const failure = await getRequest(`${baseUrl}/missing`, {
        responseParser: schema,
        responseParserScope: "success",
        logger: false,
      });

      assert.deepEqual(success.data, { ...user, parsed: true });
      assert.deepEqual(failure.data, problem);
      assert.equal(parseCalls, 1);

      await assertRejectsWithError(
        getRequest(`${baseUrl}/missing`, {
          responseParser: schema,
          responseParserScope: "all",
          logger: false,
        }),
        ResponseParserError,
        (error) => {
          assert.equal(error.status, 404);
          assert.equal(error.cause.message, "schema: id required");
        },
      );
      assert.equal(parseCalls, 2);
    });
  });

  it("lets request settings override client defaults", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      const { parser, calls } = countingParser(requireUser);
      const successClient = createClient({
        baseUrl,
        responseParser: parser,
        responseParserScope: "success",
        logger: false,
      });
      const allClient = createClient({
        baseUrl,
        responseParser: parser,
        logger: false,
      });

      const skipped = await successClient.getRequest("/missing");
      assert.deepEqual(skipped.data, problem);
      assert.equal(calls.length, 0);

      await assert.rejects(
        successClient.getRequest("/missing", { responseParserScope: "all" }),
        ResponseParserError,
      );
      assert.equal(calls.length, 1);

      await assert.rejects(
        allClient.getRequest("/missing"),
        ResponseParserError,
      );
      assert.equal(calls.length, 2);

      const overridden = await allClient.getRequest("/missing", {
        responseParserScope: "success",
      });
      assert.deepEqual(overridden.data, problem);
      assert.equal(calls.length, 2);

      await assert.rejects(
        successClient.getRequest("/missing", { throwOnHttpError: true }),
        HttpRequestError,
      );
      await assert.rejects(
        allClient.customRequest({
          method: "GET",
          url: "/missing",
          throwOnHttpError: true,
        }),
        HttpRequestError,
      );
      assert.equal(calls.length, 2);
    });
  });

  it("agrees between direct and client requests", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      const client = createClient({ baseUrl, logger: false });
      const paths = ["/user", "/missing", "/text-error", "/empty"];

      for (const path of paths) {
        for (const responseParserScope of scopes) {
          const config = {
            responseParser: (body) => ({ wrapped: body }),
            responseParserScope,
            logger: false,
          };
          const direct = await getRequest(`${baseUrl}${path}`, config);
          const viaClient = await client.getRequest(path, config);

          assert.equal(direct.status, viaClient.status);
          assert.deepEqual(direct.data, viaClient.data, path);
        }
      }
    });
  });

  it("rejects an unknown responseParserScope", async () => {
    await assert.rejects(
      customRequest({
        method: "GET",
        url: "http://127.0.0.1:9/never",
        responseParserScope: "errors",
        logger: false,
      }),
      {
        name: "TypeError",
        message: 'responseParserScope must be "success" or "all"',
      },
    );
  });

  it("summarizes parser failures in logs without the cause message", async () => {
    await withLocalHttpServer(routes, async (baseUrl) => {
      const entries = [];

      await assert.rejects(
        getRequest(`${baseUrl}/user`, {
          responseParser: () => {
            throw new Error("leaked secret-body-value");
          },
          logger: {
            level: "basic",
            requestEnd: (entry) => entries.push(entry),
          },
        }),
        ResponseParserError,
      );

      assert.deepEqual(entries[0].error, {
        name: "ResponseParserError",
        message: "Response parser rejected the response (status 200)",
      });
      assert.ok(!JSON.stringify(entries).includes("secret-body-value"));
    });
  });
});
