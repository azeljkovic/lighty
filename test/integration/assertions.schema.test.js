import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient, lightyAssert } from "../../dist/index.js";
import { sendJson, withLocalHttpServer } from "../helpers/server.js";

function objectSchema(fields) {
  return {
    async parse(body) {
      const issues = Object.entries(fields)
        .filter(([name, type]) => typeof body?.[name] !== type)
        .map(([name]) => ({ path: [name] }));

      if (issues.length > 0) {
        throw Object.assign(new Error("Invalid body"), { issues });
      }

      return Object.fromEntries(
        Object.keys(fields).map((name) => [name, body[name]]),
      );
    },
  };
}

const userSchema = objectSchema({ id: "number", name: "string" });
const problemSchema = objectSchema({ code: "string" });

describe("schema assertions over HTTP", () => {
  it("validates success and error responses with the same helper", async () => {
    await withLocalHttpServer(
      (req, res) =>
        req.url === "/users/1"
          ? sendJson(res, 200, { id: 1, name: "Ada", extra: true })
          : sendJson(res, 404, { code: "not_found", extra: true }),
      async (baseUrl) => {
        const client = createClient({ baseUrl });

        const found = await client.getRequest("/users/1");
        assert.deepEqual(
          await lightyAssert.bodyMatchesSchema(found, userSchema),
          { id: 1, name: "Ada" },
        );
        assert.deepEqual(found.data, { id: 1, name: "Ada", extra: true });

        const missing = await client.getRequest("/users/missing");
        lightyAssert.responseIsNotFound(missing);
        assert.deepEqual(
          await lightyAssert.bodyMatchesSchema(missing, problemSchema),
          { code: "not_found" },
        );

        await assert.rejects(
          lightyAssert.bodyMatchesSchema(missing, userSchema),
          (error) => {
            assert.ok(error instanceof assert.AssertionError);
            assert.equal(
              error.message,
              [
                `GET ${baseUrl}/users/missing → 404 · bodyMatchesSchema`,
                "Response body did not match the schema: Error with 2 issues (see error.cause)",
                "First issue at $.id, which is not in the response body",
              ].join("\n"),
            );
            return true;
          },
        );
      },
    );
  });
});
