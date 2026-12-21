import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SpawnOptions } from "node:child_process";
import { afterEach, describe, it } from "node:test";
import {
  ensureOllamaRunning,
  isLocalOllamaUrl,
  resetOllamaProcessManagerForTesting,
  shouldAutoStartOllama,
  type ChildProcessLike,
  type FetchLike,
  type SpawnLike,
} from "../../server/lib/ollamaProcessManager.ts";
import { handleOllamaProxyRequest } from "../../server/handlers/ollamaProxyHandler.ts";

interface RecordedSpawn {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
  unrefCalls: number;
}

function createMockChild(onSpawn?: (child: EventEmitter & ChildProcessLike) => void) {
  const emitter = new EventEmitter() as EventEmitter & ChildProcessLike;
  let unrefCalls = 0;
  emitter.pid = 4242;
  emitter.unref = () => {
    unrefCalls += 1;
  };
  if (onSpawn) {
    onSpawn(emitter);
  }
  return {
    child: emitter,
    getUnrefCalls: () => unrefCalls,
  };
}

function createMockReq(method: string, url: string, body?: string): IncomingMessage {
  const stream = Readable.from(body ? [Buffer.from(body, "utf8")] : []) as unknown as IncomingMessage;
  (stream as unknown as { method: string }).method = method;
  (stream as unknown as { url: string }).url = url;
  (stream as unknown as { headers: Record<string, string> }).headers = body
    ? { "content-type": "application/json", accept: "application/json" }
    : { accept: "application/json" };
  (stream as unknown as { socket: { remoteAddress: string } }).socket = {
    remoteAddress: "127.0.0.1",
  };
  return stream;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let bodyBuffer = Buffer.alloc(0);
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(",") : String(value));
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: string | Buffer) {
      this.headersSent = true;
      if (chunk) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
        bodyBuffer = Buffer.concat([bodyBuffer, buf]);
      }
    },
  };
  return {
    res: res as unknown as ServerResponse,
    getStatus: () => res.statusCode,
    getJson: () => JSON.parse(bodyBuffer.toString("utf8")) as Record<string, unknown>,
  };
}

afterEach(() => {
  resetOllamaProcessManagerForTesting();
});

describe("Local Ollama Auto-Start & On-Demand Recovery", () => {
  it("1. Fast-path returns { running: true, startedByUs: false } with zero spawns when /api/tags is healthy", async () => {
    let spawnCount = 0;
    let probeCount = 0;

    const fetchFn: FetchLike = async (input) => {
      probeCount += 1;
      assert.equal(String(input), "http://127.0.0.1:11434/api/tags");
      return new Response(JSON.stringify({ models: [{ name: "qwen2.5:7b" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const spawnFn: SpawnLike = () => {
      spawnCount += 1;
      return createMockChild().child;
    };

    const result = await ensureOllamaRunning({
      baseUrl: "http://127.0.0.1:11434",
      fetchFn,
      spawnFn,
    });

    assert.equal(result.running, true);
    assert.equal(result.startedByUs, false);
    assert.equal(result.baseUrl, "http://127.0.0.1:11434");
    assert.equal(probeCount, 1);
    assert.equal(spawnCount, 0);
  });

  it("2. Cold-starts with windowsHide/shell:false, polls /api/tags, and deduplicates 3 concurrent callers to 1 spawn", async () => {
    let probeCount = 0;
    const spawns: RecordedSpawn[] = [];
    const childTrackers: Array<() => number> = [];

    const fetchFn: FetchLike = async () => {
      probeCount += 1;
      // Initial probe + first poll fail; second poll succeeds
      if (probeCount < 3) {
        throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), {
          code: "ECONNREFUSED",
        });
      }
      return new Response(JSON.stringify({ models: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const spawnFn: SpawnLike = (command, args, options) => {
      const { child, getUnrefCalls } = createMockChild();
      childTrackers.push(getUnrefCalls);
      spawns.push({ command, args, options, unrefCalls: 0 });
      return child;
    };

    const opts = {
      baseUrl: "http://127.0.0.1:11434",
      env: { OLLAMA_BIN: "ollama" } as NodeJS.ProcessEnv,
      pollIntervalMs: 5,
      startupTimeoutMs: 500,
      fetchFn,
      spawnFn,
      sleepFn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2));
      },
    };

    const [r1, r2, r3] = await Promise.all([
      ensureOllamaRunning(opts),
      ensureOllamaRunning(opts),
      ensureOllamaRunning(opts),
    ]);

    assert.equal(spawns.length, 1, "Concurrent callers must share a single spawn");
    assert.equal(spawns[0].command, "ollama");
    assert.deepEqual(spawns[0].args, ["serve"]);
    assert.equal(spawns[0].options.detached, true);
    assert.equal(spawns[0].options.stdio, "ignore");
    assert.equal(spawns[0].options.windowsHide, true);
    assert.equal(spawns[0].options.shell, false);
    assert.equal(childTrackers[0](), 1);

    for (const res of [r1, r2, r3]) {
      assert.equal(res.running, true);
      assert.equal(res.startedByUs, true);
      assert.equal(res.baseUrl, "http://127.0.0.1:11434");
    }
  });

  it("3. Enforces localhost-only and OLLAMA_AUTO_START=false guardrails without spawning", async () => {
    assert.equal(isLocalOllamaUrl("http://localhost:11434"), true);
    assert.equal(isLocalOllamaUrl("http://127.0.0.1:11434"), true);
    assert.equal(isLocalOllamaUrl("http://[::1]:11434"), true);
    assert.equal(isLocalOllamaUrl("https://remote-ollama.example.com:11434"), false);
    assert.equal(isLocalOllamaUrl("http://192.168.1.40:11434"), false);
    assert.equal(isLocalOllamaUrl("http://0.0.0.0:11434"), false);

    assert.equal(shouldAutoStartOllama("http://127.0.0.1:11434", { OLLAMA_AUTO_START: "false" }), false);
    assert.equal(shouldAutoStartOllama("http://localhost:11434", { OLLAMA_AUTO_START: "0" }), false);
    assert.equal(shouldAutoStartOllama("https://remote.example.com", {}), false);
    assert.equal(shouldAutoStartOllama("http://[::1]:11434", {}), true);

    let spawnCount = 0;
    const offlineFetch: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };
    const spawnFn: SpawnLike = () => {
      spawnCount += 1;
      return createMockChild().child;
    };

    const remoteRes = await ensureOllamaRunning({
      baseUrl: "https://remote-ollama.example.com:11434",
      env: {},
      fetchFn: offlineFetch,
      spawnFn,
    });
    assert.equal(remoteRes.running, false);
    assert.equal(remoteRes.startedByUs, false);
    assert.equal(spawnCount, 0);

    const optOutRes = await ensureOllamaRunning({
      baseUrl: "http://127.0.0.1:11434",
      env: { OLLAMA_AUTO_START: "false" },
      fetchFn: offlineFetch,
      spawnFn,
    });
    assert.equal(optOutRes.running, false);
    assert.equal(optOutRes.startedByUs, false);
    assert.equal(spawnCount, 0);
  });

  it("4. Handles missing ollama binary (ENOENT) cleanly without throwing or crashing", async () => {
    const fetchFn: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };

    const spawnFn: SpawnLike = () => {
      const { child } = createMockChild((emitter) => {
        queueMicrotask(() => {
          const err = Object.assign(new Error("spawn ollama ENOENT"), { code: "ENOENT" });
          emitter.emit("error", err);
        });
      });
      return child;
    };

    const result = await ensureOllamaRunning({
      baseUrl: "http://127.0.0.1:11434",
      binary: "missing-ollama-binary",
      pollIntervalMs: 25,
      startupTimeoutMs: 500,
      fetchFn,
      spawnFn,
    });

    assert.equal(result.running, false);
    assert.equal(result.startedByUs, false);
    assert.ok(result.error?.includes("ENOENT"));
    assert.ok(result.error?.includes("missing-ollama-binary"));
  });

  it("5. Ollama proxy recovers via ensureOllamaFn and returns structured 503 when auto-start fails", async () => {
    let ensureCalls = 0;
    const reqSuccess = createMockReq(
      "POST",
      "/api/ollama/generate",
      JSON.stringify({ model: "qwen2.5:7b", prompt: "Bonjour" })
    );
    const resSuccess = createMockRes();

    const handledOk = await handleOllamaProxyRequest(reqSuccess, resSuccess.res, {
      ensureOllamaFn: async ({ baseUrl } = {}) => {
        ensureCalls += 1;
        return {
          running: true,
          startedByUs: true,
          baseUrl: baseUrl || "http://127.0.0.1:11434",
        };
      },
      fetchFn: async () =>
        new Response(JSON.stringify({ response: "OK" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });

    assert.equal(handledOk, true);
    assert.equal(ensureCalls, 1);
    assert.equal(resSuccess.getStatus(), 200);
    assert.equal(resSuccess.getJson().response, "OK");

    const reqFail = createMockReq(
      "POST",
      "/api/ollama/generate",
      JSON.stringify({ model: "qwen2.5:7b", prompt: "Bonjour" })
    );
    const resFail = createMockRes();

    const handledFail = await handleOllamaProxyRequest(reqFail, resFail.res, {
      ensureOllamaFn: async ({ baseUrl } = {}) => ({
        running: false,
        startedByUs: false,
        baseUrl: baseUrl || "http://127.0.0.1:11434",
        error: 'Ollama executable "ollama" was not found (ENOENT).',
      }),
      fetchFn: async () => {
        throw new Error("Should not call upstream fetch when auto-start fails");
      },
    });

    assert.equal(handledFail, true);
    assert.equal(resFail.getStatus(), 503);
    const payload = resFail.getJson();
    assert.equal(payload.success, false);
    assert.equal(payload.code, "OLLAMA_UNAVAILABLE");
    assert.ok(typeof payload.error === "string" && payload.error.includes("ENOENT"));
  });
});
