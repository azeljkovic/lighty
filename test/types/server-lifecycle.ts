// Compile-only consumer fixtures for withServer. Run with
// `pnpm run test:types` after building; nothing here is executed.
import { createServer, type RequestListener } from "node:http";
import { createServer as createTcpServer } from "node:net";
import {
  lightyAssert,
  lightyRequest,
  withServer,
  type Client,
} from "@azeljkovic/lighty";

interface User {
  id: number;
  name: string;
}

const handler: RequestListener = (_req, res) => res.end();

// The callback's awaited value is returned with its type.
const user: User = await withServer(handler, async (client) => {
  const result = await client.getRequest<User>("/users/1");
  lightyAssert.bodyHasProperty(result, "id", 1);
  return result.data;
});
const count: number = await withServer(createServer(handler), () => user.id);
const nothing: void = await lightyRequest.withServer(
  async (_req, res) => {
    res.end();
  },
  async (client: Client) => {
    await client.getRequest("/");
  },
);

// @ts-expect-error -- the callback returns a number
const text: string = await withServer(handler, () => count);

// @ts-expect-error -- a TCP server is not an HTTP server
await withServer(createTcpServer(), () => nothing);

// @ts-expect-error -- the callback is required
await withServer(handler);

await withServer(handler, async (client) => {
  // @ts-expect-error -- GET requests have no body
  await client.getRequest("/", { body: text });
});
