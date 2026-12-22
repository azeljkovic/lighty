import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient, lightyAssert } from "../../dist/index.js";
import { sendEmpty, sendJson, withLocalHttpServer } from "../helpers/server.js";

/** Runs `test` with an app and a second server on another ephemeral port. */
async function withTwoOrigins(test) {
  const respond = async (_req, res) => sendJson(res, 200, { ok: true });

  await withLocalHttpServer(respond, async (otherUrl) => {
    await withLocalHttpServer(
      async (req, res) => {
        const { pathname } = new URL(req.url, "http://localhost");
        const locations = {
          "/account/relative": "../login?from=home",
          "/account/rooted": "/login?from=home",
          "/account/other-origin": `${otherUrl}/login?from=home`,
          "/account/sensitive": "/login?token=location-secret",
          "/account/fragment": "/login#form",
        };
        const location = locations[pathname];

        if (location) {
          sendEmpty(res, 302, { location });
        } else {
          await respond(req, res);
        }
      },
      async (baseUrl) => test({ baseUrl, otherUrl }),
    );
  });
}

describe("redirect assertions against local servers", () => {
  for (const [redirect, assertRedirect] of [
    ["manual", lightyAssert.responseRedirectsTo],
    ["follow", lightyAssert.responseWasRedirectedTo],
  ]) {
    it(`matches the destination with redirect: ${redirect}`, async () => {
      await withTwoOrigins(async ({ baseUrl, otherUrl }) => {
        const client = createClient({ baseUrl, redirect });

        for (const path of ["/account/relative", "/account/rooted"]) {
          const result = await client.getRequest(path);

          assertRedirect(result, "/login");
          assertRedirect(result, "/login?from=home", { match: "pathAndQuery" });
          assertRedirect(result, "/login?from=home", { match: "url" });
          assertRedirect(result, `${baseUrl}/login?from=home`, {
            match: "url",
          });

          for (const [expected, match] of [
            ["/login", "pathAndQuery"],
            ["/login?from=nav", "pathAndQuery"],
            [`${otherUrl}/login?from=home`, "url"],
          ]) {
            assert.throws(() => assertRedirect(result, expected, { match }), {
              name: "AssertionError",
            });
          }
        }
      });
    });

    it(`catches another origin with redirect: ${redirect}`, async () => {
      await withTwoOrigins(async ({ baseUrl, otherUrl }) => {
        const client = createClient({ baseUrl, redirect });
        const result = await client.getRequest("/account/other-origin");

        assertRedirect(result, "/login", { match: "path" });
        assertRedirect(result, `${otherUrl}/login?from=home`, { match: "url" });

        for (const expected of [
          "/login?from=home",
          `${baseUrl}/login?from=home`,
        ]) {
          assert.throws(
            () => assertRedirect(result, expected, { match: "url" }),
            {
              name: "AssertionError",
              message: /differs in origin/,
              actual: `${otherUrl}/login?from=home`,
              expected: `${baseUrl}/login?from=home`,
            },
          );
        }
      });
    });

    it(`redacts query values with redirect: ${redirect}`, async () => {
      await withTwoOrigins(async ({ baseUrl }) => {
        const client = createClient({ baseUrl, redirect });
        const result = await client.getRequest("/account/sensitive");

        assert.throws(
          () =>
            assertRedirect(result, "/login?token=expected-secret", {
              match: "url",
            }),
          (error) => {
            assert.match(error.message, /differs in query/);
            assert.doesNotMatch(
              [error.message, error.actual, error.expected].join(),
              /secret/,
            );
            return true;
          },
        );
      });
    });
  }

  it("sees the fragment only on the manual response", async () => {
    await withTwoOrigins(async ({ baseUrl }) => {
      const client = createClient({ baseUrl });
      const expected = `${baseUrl}/login#form`;

      lightyAssert.responseRedirectsTo(
        await client.getRequest("/account/fragment", { redirect: "manual" }),
        expected,
        { match: "url" },
      );

      const result = await client.getRequest("/account/fragment");
      lightyAssert.responseWasRedirectedTo(result, `${baseUrl}/login`, {
        match: "url",
      });
      assert.throws(
        () =>
          lightyAssert.responseWasRedirectedTo(result, expected, {
            match: "url",
          }),
        /fetch removes fragments/,
      );
    });
  });
});
