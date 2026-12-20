// Compile-only consumer fixtures for failure diagnostics types. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  headerIsAbsent,
  lightyAssert,
  statusCodeIs,
  type RequestMetadata,
  type RequestResult,
} from "@azeljkovic/lighty";

declare const result: RequestResult<{ id: number }>;
declare const response: Response;

// Results from lighty requests carry optional request metadata.
const metadata: RequestMetadata | undefined = result.request;
if (metadata) {
  const method: string = metadata.method;
  const url: string = metadata.url;
  void method;
  void url;
}

// Hand-built results without metadata remain valid.
const handBuilt: RequestResult<{ id: number }> = {
  status: 200,
  ok: true,
  headers: {},
  data: { id: 1 },
  response,
};
statusCodeIs(handBuilt, 200);

// Request metadata must use a known HTTP method.
const invalidMetadata: RequestMetadata = {
  // @ts-expect-error -- "FETCH" is not an HttpMethod
  method: "FETCH",
  url: "https://example.test",
};
void invalidMetadata;

headerIsAbsent(result, "x-debug");
headerIsAbsent(response, "x-debug");
lightyAssert.headerIsAbsent(result, "x-debug");

// @ts-expect-error -- headerIsAbsent needs a Response or a request result
headerIsAbsent({ id: 1 }, "x-debug");

// @ts-expect-error -- header names are strings
headerIsAbsent(result, 1);
