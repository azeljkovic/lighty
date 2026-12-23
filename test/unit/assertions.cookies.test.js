import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookieExists } from "../../dist/index.js";

function responseSetting(...cookies) {
  return new Response(null, {
    headers: cookies.map((cookie) => ["set-cookie", cookie]),
  });
}

function failureOf(run) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof assert.AssertionError);
    return error;
  }
  return assert.fail("expected an assertion failure");
}

describe("cookieExists", () => {
  it("finds each cookie the response sets", () => {
    const response = responseSetting(
      "sid=a=b; Expires=Wed, 21 Oct 2099 07:28:00 GMT",
      " theme =; Path=/",
      "old=; Max-Age=0",
    );

    cookieExists(response, "sid");
    cookieExists(response, "theme");
    cookieExists(response, "old");
    cookieExists(
      { status: 200, ok: true, headers: {}, data: undefined, response },
      "sid",
    );
  });

  it("compares complete names case-sensitively", () => {
    const response = responseSetting("sid=other=1; Path=/");

    for (const name of ["SID", "si", "other", "Path", ""]) {
      assert.throws(() => cookieExists(response, name), assert.AssertionError);
    }
  });

  it("lists the names but never the values", () => {
    const error = failureOf(() =>
      cookieExists(
        responseSetting("theme=secret-1", "secret-2; Path=/", "=secret-3"),
        "sid",
      ),
    );

    assert.match(
      error.message,
      /Expected the response to set a cookie named 'sid'; it set 'theme', a cookie without a name, a cookie without a name/,
    );
    assert.doesNotMatch(
      [error.message, String(error.actual), error.stack].join(),
      /secret-/,
    );
    assert.match(error.stack.split("\n    at ")[1], /assertions\.cookies/);
  });

  it("says when the response set no cookies", () => {
    assert.match(
      failureOf(() => cookieExists(responseSetting(), "sid")).message,
      /it set no cookies/,
    );
  });
});
