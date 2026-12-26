// Compile-only consumer fixtures for schema assertions.
// Run with `pnpm run test:types` after building; nothing here is executed.
import {
  bodyMatchesSchema,
  getRequest,
  lightyAssert,
  type ResponseSchema,
} from "@azeljkovic/lighty";

interface User {
  id: number;
  createdAt: Date;
}

interface Problem {
  code: string;
}

declare const userSchema: ResponseSchema<User>;
declare const problemSchema: { parse(body: unknown): Problem };
declare const asyncSchema: { parse(body: unknown): Promise<User> };

const result = await getRequest("https://example.test/users/1");

// The parsed type is inferred from the schema, not from the result.
const user: User = await bodyMatchesSchema(result, userSchema);
const problem: Problem = await lightyAssert.bodyMatchesSchema(
  result,
  problemSchema,
);
const asyncUser: User = await bodyMatchesSchema(result, asyncSchema);
const fromRaw: User = await bodyMatchesSchema(result.data, userSchema);
const fromTyped: User = await bodyMatchesSchema(
  await getRequest<{ id: string }>("https://example.test/users/1"),
  userSchema,
);
void [user, problem, asyncUser, fromRaw, fromTyped];

// A validator with a standalone parse function needs a small adapter.
declare function parseWith<T>(schema: { type: T }, body: unknown): T;
declare const standalone: { type: Problem };
const adapted = await bodyMatchesSchema(result, {
  parse: (body) => parseWith(standalone, body),
});
const code: string = adapted.code;
void code;

// @ts-expect-error -- the promise must be awaited before using the value
const notAwaited: User = bodyMatchesSchema(result, userSchema);
void notAwaited;

// @ts-expect-error -- the parsed type comes from the schema
const wrongType: Problem = await bodyMatchesSchema(result, userSchema);
void wrongType;

// @ts-expect-error -- functions are not schemas; pass { parse }
await bodyMatchesSchema(result, (body: unknown) => body as User);

// @ts-expect-error -- the schema is required
await bodyMatchesSchema(result);
