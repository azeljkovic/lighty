// Compile-only consumer fixtures for response duration types. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  getRequest,
  lightyAssert,
  responseTimeIsBelow,
  type RequestResult,
} from "@azeljkovic/lighty";

interface User {
  id: number;
}

declare const response: Response;

const typed = await getRequest<User>("https://example.test/users/1");
const durationMs: number | undefined = typed.durationMs;
void durationMs;

responseTimeIsBelow(typed, 500);
lightyAssert.responseTimeIsBelow(
  await getRequest("https://example.test/users/1"),
  500,
);

const scoped = await getRequest<User>("https://example.test/users/1", {
  responseParserScope: "success",
});
responseTimeIsBelow(scoped, 500);

// Hand-built results stay valid with or without a duration.
const untimed: RequestResult<User> = {
  status: 200,
  ok: true,
  headers: {},
  data: { id: 1 },
  response,
};
responseTimeIsBelow({ ...untimed, durationMs: 12.5 }, 500);

// @ts-expect-error -- a native Response has no duration
responseTimeIsBelow(response, 500);

// @ts-expect-error -- the limit is required
responseTimeIsBelow(typed);

// @ts-expect-error -- the limit is a number of milliseconds
responseTimeIsBelow(typed, "500ms");
