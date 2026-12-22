// Compile-only consumer fixtures for redirect matching options. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  lightyAssert,
  responseRedirectsTo,
  responseWasRedirectedTo,
  type RedirectMatch,
  type RedirectMatchOptions,
  type RequestResult,
} from "@azeljkovic/lighty";

declare const result: RequestResult<{ id: number }>;
declare const response: Response;

responseRedirectsTo(result, "/login");
responseRedirectsTo(result, "/login", {});
responseRedirectsTo(response, "/login", { match: "path" });
responseWasRedirectedTo(result, "/login?from=home", { match: "pathAndQuery" });
lightyAssert.responseWasRedirectedTo(
  response,
  new URL("https://app.example.test/login"),
  { match: "url" },
);

const match: RedirectMatch = "url";
const options: RedirectMatchOptions = { match };
lightyAssert.responseRedirectsTo(result, "https://app.example.test/", options);

// @ts-expect-error -- "origin" is not a match mode
responseRedirectsTo(result, "/login", { match: "origin" });

// @ts-expect-error -- the mode is passed in an options object
responseWasRedirectedTo(result, "/login", "url");
