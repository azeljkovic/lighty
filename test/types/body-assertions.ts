// Compile-only consumer fixtures for body assertion types. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  bodyArrayContains,
  bodyArrayContainsItemMatching,
  bodyArrayIsEmpty,
  bodyArrayIsNotEmpty,
  bodyArrayLengthIs,
  bodyContains,
  bodyEquals,
  bodyHasLength,
  bodyHasProperty,
  bodyIncludesProperties,
  bodyIsArray,
  bodyIsPng,
  bodyIsSvg,
  bodyMatches,
  bodyPathEquals,
  bodyTextContains,
  bodyTextMatches,
  createClient,
  getRequest,
  lightyAssert,
  type RequestResult,
} from "@azeljkovic/lighty";

interface User {
  id: number;
  name: string;
  nickname?: string;
}

type Role = {
  name: string;
  permissions: string[];
};

declare const unknownBody: unknown;

// Plan acceptance fixture.
const user = await getRequest<User>("https://example.test/users/1");
bodyHasProperty(user, "id", 1);
bodyHasProperty(await getRequest("https://example.test/users/1"), "id");
// @ts-expect-error — id is numeric
bodyHasProperty(user, "id", "1");
// @ts-expect-error — missing is not a User property
bodyHasProperty(user, "missing");

// Typed results: interfaces and type aliases.
const role = await getRequest<Role>("https://example.test/roles/admin");
bodyHasProperty(user, "nickname", undefined);
bodyHasProperty(role, "permissions", ["read"]);
bodyIncludesProperties(user, { id: 1 });
bodyIncludesProperties(role, { name: "admin" });
bodyEquals(user, { id: 1, name: "Ada" });
bodyContains(user, { name: "Ada" });
bodyMatches(user, (body) => body.id > 0);
// @ts-expect-error — name is a string
bodyIncludesProperties(user, { name: 1 });
// @ts-expect-error — missing is not a User property
bodyIncludesProperties(user, { missing: true });
// @ts-expect-error — the expected body must be a complete User
bodyEquals(user, { id: 1 });
// @ts-expect-error — id is numeric
bodyContains(user, { id: "1" });
// @ts-expect-error — body is typed, so the predicate cannot read unknown fields
bodyMatches(user, (body) => body.missing === true);

// Untyped results accept any property, value or predicate after narrowing.
const untyped = await getRequest("https://example.test/anything");
bodyHasProperty(untyped, "id", 1);
bodyIncludesProperties(untyped, { id: 1, name: "Ada" });
bodyEquals(untyped, { anything: true });
bodyContains(untyped, { anything: true });
bodyPathEquals(untyped, "$.profile.role", "admin");
bodyMatches(
  untyped,
  (body) => typeof body === "object" && body !== null && "roles" in body,
);
// @ts-expect-error — predicate arguments stay unknown until narrowed
bodyMatches(untyped, (body) => body.roles.includes("admin"));

// Raw bodies.
const rawUser: User = { id: 1, name: "Ada" };
bodyHasProperty(rawUser, "id", 1);
bodyHasProperty({ id: 1 }, "id", 1);
bodyHasProperty(unknownBody, "id");
bodyIncludesProperties(rawUser, { name: "Ada" });
bodyTextContains("hello world", "hello");
bodyTextMatches(unknownBody, "hello");
bodyHasLength("abc", 3);
bodyHasLength([1, 2, 3], 3);
bodyArrayContains([1, 2, 3], 2);
// @ts-expect-error — missing is not a User property
bodyHasProperty(rawUser, "missing");
// @ts-expect-error — the array contains numbers
bodyArrayContains([1, 2, 3], "2");

// Arrays.
const users = await getRequest<User[]>("https://example.test/users");
const readonlyUsers = {} as RequestResult<readonly User[]>;
bodyArrayContains(users, { id: 1, name: "Ada" });
bodyArrayContains(readonlyUsers, { id: 1, name: "Ada" });
bodyArrayContainsItemMatching(users, (item) => item.id === 2);
bodyArrayLengthIs(users, 2);
bodyArrayIsEmpty(users);
bodyArrayIsNotEmpty(users);
bodyHasLength(users, 2);
bodyArrayContains(untyped, { id: 1 });
bodyArrayContainsItemMatching(
  untyped,
  (item) => typeof item === "object" && item !== null && "id" in item,
);
bodyArrayLengthIs(untyped, 2);
bodyArrayIsEmpty(untyped);
const maybeArray = await getRequest("https://example.test/maybe-array");
bodyIsArray<User>(maybeArray);
bodyArrayContainsItemMatching(maybeArray, (item) => item.id === 2);
// @ts-expect-error — items are Users
bodyArrayContains(users, 1);
// @ts-expect-error — item arguments stay unknown until narrowed
bodyArrayContainsItemMatching(untyped, (item) => item.id === 2);
// @ts-expect-error — the body is not an array
bodyArrayContains(user, 1);
// @ts-expect-error — the body is not an array
bodyArrayIsEmpty(user);
// @ts-expect-error — the body is not an array
bodyArrayLengthIs(user, 1);
// @ts-expect-error — the body is not an array
bodyArrayContainsItemMatching(user, () => true);

// Shape guards on typed bodies.
const text = await getRequest<string>("https://example.test/text", {
  responseType: "text",
});
const count = await getRequest<number>("https://example.test/count");
bodyTextContains(text, "hello");
bodyTextMatches(untyped, "hello");
bodyHasLength(text, 5);
// @ts-expect-error — the body is not text
bodyTextContains(user, "hello");
// @ts-expect-error — the body is not an object
bodyHasProperty(text, "length");
// @ts-expect-error — the body has no length
bodyHasLength(count, 1);
// @ts-expect-error — the body has no length
bodyHasLength(user, 1);

// Image helpers require a full result.
const png = await getRequest<ArrayBuffer>("https://example.test/logo.png", {
  responseType: "arrayBuffer",
});
bodyIsPng(png);
bodyIsPng(untyped);
bodyIsSvg(text);
// @ts-expect-error — the body is not an ArrayBuffer
bodyIsPng(text);
// @ts-expect-error — the body is not SVG text
bodyIsSvg(png);

// The lightyAssert namespace exposes the same signatures.
lightyAssert.bodyHasProperty(user, "id", 1);
lightyAssert.bodyHasProperty(untyped, "id");
lightyAssert.bodyIncludesProperties(user, { id: 1 });
lightyAssert.bodyArrayContainsItemMatching(users, (item) => item.id === 2);
// @ts-expect-error — id is numeric
lightyAssert.bodyHasProperty(user, "id", "1");
// @ts-expect-error — missing is not a User property
lightyAssert.bodyIncludesProperties(user, { missing: 1 });

// Client methods, with and without a default response type.
const client = createClient({ baseUrl: "https://example.test" });
const clientUser = await client.getRequest<User>("/users/1");
const clientUntyped = await client.postRequest("/users", {
  body: { name: "Ada" },
});
bodyHasProperty(clientUser, "name", "Ada");
bodyHasProperty(clientUntyped, "id");
// @ts-expect-error — name is a string
bodyHasProperty(clientUser, "name", 1);

const userClient = createClient<User>({ baseUrl: "https://example.test" });
const defaultUser = await userClient.getRequest("/users/1");
bodyHasProperty(defaultUser, "id", 1);
// @ts-expect-error — missing is not a User property
bodyHasProperty(defaultUser, "missing");
