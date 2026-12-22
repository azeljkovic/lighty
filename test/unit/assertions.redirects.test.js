import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lightyAssert } from "../../dist/index.js";

const REQUEST_URL = "https://app.example.test/account/settings?tab=1";

/** A response received with `redirect: "manual"`. */
function manual(location, { url = REQUEST_URL, request } = {}) {
  const response = {
    status: 302,
    headers: new Headers(location === undefined ? {} : { location }),
    redirected: false,
    url,
  };

  return request ? asResult(response, request) : response;
}

/** A response received after fetch followed a redirect to `url`. */
function followed(url, { request } = {}) {
  const response = {
    status: 200,
    headers: new Headers(),
    redirected: true,
    url,
  };

  return request ? asResult(response, request) : response;
}

function asResult(response, requestUrl) {
  return {
    status: response.status,
    ok: response.status < 300,
    headers: {},
    data: undefined,
    response,
    request: { method: "GET", url: requestUrl },
  };
}

function failure(run) {
  let caught;
  assert.throws(run, (error) => {
    caught = error;
    return true;
  });
  assert.equal(caught.name, "AssertionError", caught.stack);

  return caught;
}

const helpers = [
  ["responseRedirectsTo", lightyAssert.responseRedirectsTo, manual],
  ["responseWasRedirectedTo", lightyAssert.responseWasRedirectedTo, followed],
];

describe("redirect matching", () => {
  for (const [name, assertRedirect, redirectTo] of helpers) {
    describe(name, () => {
      const target = "https://app.example.test/login?from=home&from=nav&x=1";

      it("compares only the path by default and with match: path", () => {
        for (const options of [
          undefined,
          {},
          { match: undefined },
          { match: "path" },
        ]) {
          assertRedirect(redirectTo(target), "/login", options);
          assertRedirect(redirectTo(target), "login", options);
          assertRedirect(redirectTo(target), "/login?other=1", options);
          assertRedirect(
            redirectTo(target),
            new URL("http://other.example.test:8080/login#top"),
            options,
          );

          assert.match(
            failure(() => assertRedirect(redirectTo(target), "/home", options))
              .message,
            /does not match the expected path '\/home'/,
          );
        }
      });

      it("compares the path and exact query with match: pathAndQuery", () => {
        const options = { match: "pathAndQuery" };

        assertRedirect(
          redirectTo(target),
          "/login?from=home&from=nav&x=1",
          options,
        );
        assertRedirect(
          redirectTo(target),
          "http://other.example.test/login?from=home&from=nav&x=1#top",
          options,
        );

        for (const expected of [
          "/login",
          "/login?from=home&from=nav&x=2",
          "/login?from=home&x=1",
          "/login?from=nav&from=home&x=1",
          "/login?x=1&from=home&from=nav",
        ]) {
          const error = failure(() =>
            assertRedirect(redirectTo(target), expected, options),
          );
          assert.match(
            error.message,
            /does not match the expected path and query .*differs in query/,
          );
          assert.equal(error.actual, "/login?from=home&from=nav&x=1");
          assert.equal(error.expected, expected);
          assert.equal(error.operator, "strictEqual");
        }

        assert.match(
          failure(() =>
            assertRedirect(
              redirectTo(target),
              "/home?from=home&from=nav&x=1",
              options,
            ),
          ).message,
          /differs in path(\n|$)/,
        );
      });

      it("compares origin, path and query with match: url", () => {
        const options = { match: "url" };

        assertRedirect(redirectTo(target), target, options);
        assertRedirect(redirectTo(target), new URL(target), options);
        // Default ports, host case and dot segments are normalized.
        assertRedirect(
          redirectTo(target),
          "HTTPS://APP.example.test:443/a/../login?from=home&from=nav&x=1",
          options,
        );

        for (const [expected, difference] of [
          [target.replace("app.", "evil."), "origin"],
          [target.replace("https:", "http:"), "origin"],
          [target.replace(".test/", ".test:8443/"), "origin"],
          [target.replace("/login", "/home"), "path"],
          [target.replace("x=1", "x=2"), "query"],
          ["http://evil.example.test/", "origin, path, query"],
        ]) {
          const error = failure(() =>
            assertRedirect(redirectTo(target), expected, options),
          );
          assert.ok(
            error.message.includes(`differs in ${difference}`),
            error.message,
          );
          assert.equal(error.actual, target);
          assert.equal(error.expected, expected);
        }
      });

      it("compares custom schemes, whose URL origin is opaque", () => {
        const options = { match: "url" };
        const deepLink = "lighty://callback/done?code=1";

        assertRedirect(redirectTo(deepLink), deepLink, options);

        for (const expected of [
          "other://callback/done?code=1",
          "lighty://elsewhere/done?code=1",
        ]) {
          assert.match(
            failure(() =>
              assertRedirect(redirectTo(deepLink), expected, options),
            ).message,
            /differs in origin/,
          );
        }
      });

      it("keeps sensitive query values and credentials out of failures", () => {
        for (const match of ["path", "pathAndQuery", "url"]) {
          const error = failure(() =>
            assertRedirect(
              redirectTo(
                "https://user:actual-pass@app.example.test/cb?token=actual-secret",
              ),
              "https://user:expected-pass@app.example.test/other?token=expected-secret",
              { match },
            ),
          );
          const output = [error.message, error.actual, error.expected].join();

          assert.doesNotMatch(output, /secret|pass/);
        }

        // Both sides print as [REDACTED], so the message names the query.
        assert.match(
          failure(() =>
            assertRedirect(
              redirectTo("https://app.example.test/cb?token=actual-secret"),
              "https://app.example.test/cb?token=expected-secret",
              { match: "url" },
            ),
          ).message,
          /differs in query/,
        );
      });

      it("fails for expected URLs that cannot be parsed", () => {
        for (const match of ["path", "pathAndQuery", "url"]) {
          const error = failure(() =>
            assertRedirect(redirectTo(target), "https://[secret", { match }),
          );
          assert.match(error.message, /Expected redirect URL .* is not valid/);
          assert.doesNotMatch(error.message, /secret/);
        }
      });

      it("rejects unknown match modes", () => {
        for (const match of ["origin", "", null, 1, "toString"]) {
          assert.throws(
            () => assertRedirect(redirectTo(target), target, { match }),
            {
              name: "TypeError",
              message: 'match must be "path", "pathAndQuery" or "url"',
            },
          );
        }
      });
    });
  }

  describe("responseRedirectsTo", () => {
    it("resolves relative locations against the response URL", () => {
      for (const [location, resolved] of [
        ["/login?a=1", "https://app.example.test/login?a=1"],
        ["profile?a=1", "https://app.example.test/account/profile?a=1"],
        ["../login?a=1", "https://app.example.test/login?a=1"],
        ["?tab=2", "https://app.example.test/account/settings?tab=2"],
        ["#top", `${REQUEST_URL}#top`],
        ["//cdn.example.test/x", "https://cdn.example.test/x"],
      ]) {
        const { pathname, search } = new URL(resolved);

        lightyAssert.responseRedirectsTo(manual(location), resolved, {
          match: "url",
        });
        lightyAssert.responseRedirectsTo(manual(location), location, {
          match: "url",
        });
        lightyAssert.responseRedirectsTo(
          manual(location),
          `${pathname}${search}`,
          { match: "pathAndQuery" },
        );
      }
    });

    it("resolves relative expectations against the request, not the location", () => {
      const error = failure(() =>
        lightyAssert.responseRedirectsTo(
          manual("https://evil.example.test/login"),
          "/login",
          { match: "url" },
        ),
      );

      assert.match(error.message, /differs in origin/);
      assert.equal(error.expected, "https://app.example.test/login");
    });

    it("compares the location fragment with match: url", () => {
      const location = "https://app.example.test/docs#install";

      lightyAssert.responseRedirectsTo(manual(location), location, {
        match: "url",
      });
      const { message } = failure(() =>
        lightyAssert.responseRedirectsTo(
          manual(location),
          "https://app.example.test/docs#usage",
          { match: "url" },
        ),
      );
      assert.match(message, /differs in fragment \(value not shown\)/);
      assert.doesNotMatch(message, /install|usage/);
    });

    it("keeps status and location checks in every mode", () => {
      for (const match of ["path", "pathAndQuery", "url"]) {
        assert.match(
          failure(() =>
            lightyAssert.responseRedirectsTo(manual(undefined), "/login", {
              match,
            }),
          ).message,
          /Response redirect location header was empty; expected '\/login'/,
        );
        assert.match(
          failure(() =>
            lightyAssert.responseRedirectsTo(
              { ...manual("/login"), status: 200 },
              "/login",
              { match },
            ),
          ).message,
          /was not between 300 and 399/,
        );
      }
    });

    it("fails without printing locations that cannot be parsed", () => {
      for (const match of ["path", "pathAndQuery", "url"]) {
        const { message } = failure(() =>
          lightyAssert.responseRedirectsTo(manual("https://[secret"), "/", {
            match,
          }),
        );
        assert.match(message, /Response redirect location .* is not valid/);
        assert.doesNotMatch(message, /secret/);
      }
    });

    it("uses request metadata when the response has no URL", () => {
      const target = manual("profile", { url: "", request: REQUEST_URL });

      lightyAssert.responseRedirectsTo(
        target,
        "https://app.example.test/account/profile",
        { match: "url" },
      );
      lightyAssert.responseRedirectsTo(target, "profile", { match: "url" });
    });

    it("explains when a base URL is needed but unavailable", () => {
      const options = { match: "url" };

      // Rooted paths and absolute URLs need no base for path and query.
      lightyAssert.responseRedirectsTo(
        manual("/login?a=1", { url: "" }),
        "/login?a=1",
        { match: "pathAndQuery" },
      );
      lightyAssert.responseRedirectsTo(
        manual("https://app.example.test/login", { url: "" }),
        "https://app.example.test/login",
        options,
      );

      assert.match(
        failure(() =>
          lightyAssert.responseRedirectsTo(
            manual("https://app.example.test/login", { url: "" }),
            "/login",
            options,
          ),
        ).message,
        /Expected redirect URL '\/login' is relative.*pass an absolute URL/,
      );
      assert.match(
        failure(() =>
          lightyAssert.responseRedirectsTo(
            manual("/login", { url: "" }),
            "https://app.example.test/login",
            options,
          ),
        ).message,
        /Response redirect location '\/login' is relative.*response URL is unknown/,
      );
      failure(() =>
        lightyAssert.responseRedirectsTo(
          manual("login?a=1", { url: "" }),
          "/login?a=1",
          { match: "pathAndQuery" },
        ),
      );
    });
  });

  describe("responseWasRedirectedTo", () => {
    it("resolves relative expectations against the original request URL", () => {
      const options = { match: "url" };
      const request = REQUEST_URL;

      lightyAssert.responseWasRedirectedTo(
        followed("https://app.example.test/login", { request }),
        "/login",
        options,
      );
      lightyAssert.responseWasRedirectedTo(
        followed("https://app.example.test/account/profile", { request }),
        "profile",
        options,
      );

      const error = failure(() =>
        lightyAssert.responseWasRedirectedTo(
          followed("https://evil.example.test/login", { request }),
          "/login",
          options,
        ),
      );
      assert.match(error.message, /differs in origin/);
      assert.equal(error.expected, "https://app.example.test/login");
    });

    it("asks for an absolute expectation when the request URL is unknown", () => {
      assert.match(
        failure(() =>
          lightyAssert.responseWasRedirectedTo(
            followed("https://app.example.test/login"),
            "/login",
            { match: "url" },
          ),
        ).message,
        /Expected redirect URL '\/login' is relative.*pass an absolute URL/,
      );
    });

    it("does not inherit a query from the sanitized request URL", () => {
      const request = "https://app.example.test/cb?token=%5BREDACTED%5D";

      assert.match(
        failure(() =>
          lightyAssert.responseWasRedirectedTo(
            followed(request, { request }),
            "#done",
            { match: "url" },
          ),
        ).message,
        /pass an absolute URL/,
      );
    });

    it("explains that followed responses have no fragment", () => {
      assert.match(
        failure(() =>
          lightyAssert.responseWasRedirectedTo(
            followed("https://app.example.test/docs"),
            "https://app.example.test/docs#install",
            { match: "url" },
          ),
        ).message,
        /differs in fragment \(value not shown\).*fetch removes fragments/s,
      );
    });

    it("keeps the redirected and empty URL checks in every mode", () => {
      for (const match of ["path", "pathAndQuery", "url"]) {
        assert.match(
          failure(() =>
            lightyAssert.responseWasRedirectedTo(
              {
                ...followed("https://app.example.test/login"),
                redirected: false,
              },
              "/login",
              { match },
            ),
          ).message,
          /Response was not redirected to '\/login'/,
        );
        assert.match(
          failure(() =>
            lightyAssert.responseWasRedirectedTo(followed(""), "/login", {
              match,
            }),
          ).message,
          /Response redirect target URL was empty; expected '\/login'/,
        );
      }
    });
  });
});
