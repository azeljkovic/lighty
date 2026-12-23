import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  createClient,
  customRequest,
  deleteRequest,
  getRequest,
  headRequest,
  lightyAssert,
  optionsRequest,
  patchRequest,
  postRequest,
  putRequest,
} from "../../dist/index.js";
import { sendEmpty, sendJson, withLocalHttpServer } from "../helpers/server.js";

/** Records every step of a request, including the server handling it. */
function createTrace() {
  const events = [];
  const step = (name) => async () => {
    events.push(`${name} started`);
    await nextTick();
    events.push(`${name} finished`);
  };

  return {
    events,
    handler: (_req, res) => {
      events.push("server");
      sendJson(res, 200, { id: 1 });
    },
    hooks: (owner) => ({
      beforeRequest: [step(`${owner} before 1`), step(`${owner} before 2`)],
      afterResponse: [step(`${owner} after 1`), step(`${owner} after 2`)],
    }),
    rest: {
      responseParser: (body) => {
        events.push("parser");
        return body;
      },
      logger: {
        level: "verbose",
        requestStart: () => void events.push("log requestStart"),
        response: () => void events.push("log response"),
        requestEnd: () => void events.push("log requestEnd"),
      },
    },
  };
}

function expectedTrace(owners) {
  const steps = (phase) =>
    owners.flatMap((owner) =>
      [1, 2].flatMap((index) => [
        `${owner} ${phase} ${index} started`,
        `${owner} ${phase} ${index} finished`,
      ]),
    );

  return [
    ...steps("before"),
    "log requestStart",
    "server",
    ...steps("after"),
    "parser",
    "log response",
    "log requestEnd",
  ];
}

const directHelpers = {
  customRequest: (url, config) =>
    customRequest({ ...config, method: "GET", url }),
  getRequest,
  postRequest,
  putRequest,
  patchRequest,
  deleteRequest,
  headRequest,
  optionsRequest,
};

describe("request hooks over HTTP", () => {
  it("runs hooks in order around direct requests", async () => {
    for (const [name, send] of Object.entries(directHelpers)) {
      const trace = createTrace();

      await withLocalHttpServer(trace.handler, async (baseUrl) => {
        await send(baseUrl, { ...trace.hooks("request"), ...trace.rest });
      });

      assert.deepEqual(trace.events, expectedTrace(["request"]), name);
    }
  });

  it("runs client hooks before request hooks for every client method", async () => {
    for (const name of Object.keys(directHelpers)) {
      const trace = createTrace();

      await withLocalHttpServer(trace.handler, async (baseUrl) => {
        const client = createClient({
          baseUrl,
          ...trace.hooks("client"),
          ...trace.rest,
        });
        const hooks = trace.hooks("request");

        await (name === "customRequest"
          ? client.customRequest({ ...hooks, method: "GET", url: "/" })
          : client[name]("/", hooks));
      });

      assert.deepEqual(
        trace.events,
        expectedTrace(["client", "request"]),
        name,
      );
    }
  });

  it("authenticates with a token fetched for one origin", async () => {
    let issued = 0;

    await withLocalHttpServer(
      (req, res) => {
        if (req.url === "/token") {
          return sendJson(res, 200, { value: `token-${++issued}` });
        }
        return req.headers.authorization === `Bearer token-${issued}`
          ? sendJson(res, 200, { authenticated: true })
          : sendEmpty(res, 401);
      },
      async (baseUrl) => {
        await withLocalHttpServer(
          (req, res) =>
            sendJson(res, 200, { received: req.headers.authorization ?? null }),
          async (otherUrl) => {
            const client = createClient({
              baseUrl,
              beforeRequest: [
                async ({ url, headers, signal }) => {
                  if (url.origin !== baseUrl) return;
                  const token = await getRequest(`${baseUrl}/token`, {
                    signal,
                  });
                  headers.set("authorization", `Bearer ${token.data.value}`);
                },
              ],
            });

            lightyAssert.responseIsOk(await client.getRequest("/me"));
            lightyAssert.responseIsOk(await client.getRequest("/me"));
            assert.equal(issued, 2);

            const other = await client.getRequest(`${otherUrl}/`);
            lightyAssert.bodyEquals(other, { received: null });
            assert.equal(issued, 2);
          },
        );
      },
    );
  });
});
