// Compile-only consumer fixtures for HTTP errors and response parser scopes.
// Run with `pnpm run test:types` after building; nothing here is executed.
import {
  HttpRequestError,
  ResponseParserError,
  bodyHasProperty,
  createClient,
  customRequest,
  getRequest,
  lightyAssert,
  lightyRequest,
  postRequest,
  type Client,
  type RequestResult,
  type ResponseSchema,
  type SuccessScopedRequestResult,
} from "@azeljkovic/lighty";

interface User {
  id: number;
  name: string;
}

declare const userSchema: ResponseSchema<User>;
const parseUser = async (body: unknown): Promise<User> => body as User;

// Plan example: a success-only parser discriminates the result on `ok`.
const client = createClient({ baseUrl: "https://example.test" });
const result = await client.getRequest("/users/42", {
  responseParser: userSchema,
  responseParserScope: "success",
  throwOnHttpError: false,
});

if (result.ok) {
  const user: User = result.data;
  bodyHasProperty(result, "id");
  void user;
} else {
  lightyAssert.responseIsNotFound(result);
  lightyAssert.bodyContains(result, { code: "not_found" });
  const failureData: unknown = result.data;
  // @ts-expect-error -- failure data is not validated as a User
  const notUser: User = result.data;
  void failureData;
  void notUser;
}

// @ts-expect-error -- data must be narrowed with `ok` before use as a User
const unnarrowed: User = result.data;
void unnarrowed;

// Direct shortcuts and customRequest discriminate the same way.
const direct = await getRequest("https://example.test/users/1", {
  responseParser: parseUser,
  responseParserScope: "success",
});
const directScoped: SuccessScopedRequestResult<User> = direct;
void directScoped;

const custom = await customRequest({
  method: "GET",
  url: "https://example.test/users/1",
  responseParser: userSchema,
  responseParserScope: "success",
});
if (custom.ok) {
  const id: number = custom.data.id;
  void id;
}

const viaNamespace = await lightyRequest.postRequest("https://example.test", {
  body: { name: "Ada" },
  responseParser: parseUser,
  responseParserScope: "success",
});
if (!viaNamespace.ok) {
  // @ts-expect-error -- failure data is unknown
  void viaNamespace.data.id;
}

// Explicit generics still select the scoped overload.
const explicit = await getRequest<User>("https://example.test/users/1", {
  responseParser: userSchema,
  responseParserScope: "success",
});
if (explicit.ok) {
  const name: string = explicit.data.name;
  void name;
}

// Requests without a scope keep the existing generic.
const untouched: RequestResult<User> = await getRequest<User>(
  "https://example.test/users/1",
);
const untouchedName: string = untouched.data.name;
void untouchedName;

const allScope: RequestResult<User> = await postRequest(
  "https://example.test/users",
  { responseParser: parseUser, responseParserScope: "all" },
);
void allScope;

// A success-scoped client discriminates by default; "all" overrides it.
const successClient = createClient({
  baseUrl: "https://example.test",
  responseParser: userSchema,
  responseParserScope: "success",
});
const successClientTyped: Client<User, "success"> = successClient;
void successClientTyped;

const fromClient = await successClient.getRequest("/users/1");
const fromClientScoped: SuccessScopedRequestResult<User> = fromClient;
void fromClientScoped;
// @ts-expect-error -- client results are discriminated until narrowed
const fromClientUser: User = fromClient.data;
void fromClientUser;

const overridden: RequestResult<User> = await successClient.getRequest(
  "/users/1",
  { responseParserScope: "all" },
);
void overridden;

// Default clients keep plain results.
const plainClient = createClient<User>({ responseParser: userSchema });
const plain: RequestResult<User> = await plainClient.getRequest("/users/1");
void plain;

// Unknown scopes are rejected.
await getRequest("https://example.test", {
  // @ts-expect-error -- "errors" is not a ResponseParserScope
  responseParserScope: "errors",
});

// Error classes expose their context.
declare const thrown: unknown;
if (thrown instanceof HttpRequestError) {
  const status: number = thrown.status;
  const cause: unknown = thrown.cause;
  void status;
  void cause;
}
if (thrown instanceof ResponseParserError) {
  const url: string = thrown.request.url;
  const body: unknown = thrown.body;
  void url;
  void body;
}
