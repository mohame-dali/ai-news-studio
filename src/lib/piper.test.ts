/**
 * AI News Studio — Tests ciblés pour Piper TTS (worker persistant + CLI one-shot).
 *
 * Aucun Python externe requis : tous les processus sont simulés (mocked spawn).
 * Le worker réel (PiperVoice.load + synthesize_wav) n'est jamais lancé ici ;
 * son protocole JSON-lines est simulé fidèlement par `FakePiperWorkerChild`.
 * Vérification locale en attente : `npx tsx --test src/lib/piper.test.ts`.
 */

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  PIPER_WORKER_SCRIPT,
  PiperTtsError,
  getPiperWorkerStatus,
  isValidRiffWaveBuffer,
  runPiperSubprocess,
  runPiperWorkerRequest,
  shutdownPiperWorkerForTesting,
  spawnPersistentPiperWorker,
  synthesizeWithPiperWav,
  validatePiperModelFile,
  validatePiperPythonPath,
  type PiperSpawnFn,
  type PiperWorkerSpawnFn,
} from "../../server/handlers/piperTts";

const tempDirs: string[] = [];

after(async () => {
  await shutdownPiperWorkerForTesting();
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
});

function makeTempModel(): { dir: string; modelPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-test-"));
  tempDirs.push(dir);
  const modelPath = path.join(dir, "fr-test-medium.onnx");
  fs.writeFileSync(modelPath, "fake-onnx-model-bytes");
  return { dir, modelPath };
}

function makeValidWav(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  return buf;
}

function makeInvalidWav(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write("NOPE", 0, "ascii");
  buf.write("WAVE", 8, "ascii");
  return buf;
}

/** Minimal fake ChildProcess: EventEmitter + stdin/stdout/stderr pipes. */
class FakeChild extends EventEmitter {
  pid = 4242;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdinWrites: string[] = [];
  stdinEndedText: string | null = null;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin: {
    write: (chunk: string) => boolean;
    end: (chunk?: string) => void;
    on: (event: string, listener: () => void) => void;
    destroyed: boolean;
  };

  constructor() {
    super();
    this.stdin = {
      write: (chunk: string) => {
        this.stdinWrites.push(String(chunk));
        this.onStdinWrite(String(chunk));
        return true;
      },
      end: (chunk?: string) => {
        if (chunk !== undefined) this.stdinEndedText = String(chunk);
        this.onStdinEnd();
      },
      on: () => undefined,
      destroyed: false,
    };
  }

  onStdinWrite(_chunk: string): void {
    // Overridden by subclasses / tests.
  }

  onStdinEnd(): void {
    // Overridden by subclasses / tests.
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  unref(): void {
    // No-op in tests.
  }
}

function asChildProcess(fake: FakeChild): ChildProcess {
  return fake as unknown as ChildProcess;
}

/**
 * Fake persistent Piper worker: answers each JSON-line request on stdin
 * with a JSON-line response on stdout, writing a valid WAV to `req.out`
 * first — exactly like `PIPER_WORKER_SCRIPT` does.
 */
class FakePiperWorkerChild extends FakeChild {
  override onStdinWrite(chunk: string): void {
    for (const line of chunk.split("\n")) {
      if (!line.trim()) continue;
      let req: { id?: string; cmd?: string; text?: string; out?: string };
      try {
        req = JSON.parse(line) as typeof req;
      } catch {
        continue;
      }
      if (req.cmd === "shutdown") {
        setImmediate(() => this.emit("close", 0, null));
        continue;
      }
      if (req.cmd === "ping") {
        setImmediate(() =>
          this.stdout.emit(
            "data",
            Buffer.from(JSON.stringify({ id: req.id, ok: true, ready: true }) + "\n", "utf8")
          )
        );
        continue;
      }
      setImmediate(() => {
        if (req.out) fs.writeFileSync(req.out, makeValidWav());
        this.stdout.emit(
          "data",
          Buffer.from(JSON.stringify({ id: req.id, ok: true, path: req.out }) + "\n", "utf8")
        );
      });
    }
  }
}

describe("Piper TTS — CLI one-shot", () => {
  it("1. Le texte voyage uniquement via stdin, jamais en argument CLI", async () => {
    const { modelPath } = makeTempModel();
    const text = "Bonjour, ceci est un test de synthèse vocale.";
    let capturedArgs: string[] = [];
    let capturedOptions: { shell: boolean; windowsHide: boolean } | null = null;
    const fake = new FakeChild();
    fake.onStdinEnd = () => {
      setImmediate(() => fake.emit("close", 0, null));
    };
    const spawnImpl: PiperSpawnFn = ((cmd, args, opts) => {
      assert.equal(cmd, "python");
      capturedArgs = args;
      capturedOptions = { shell: opts.shell, windowsHide: opts.windowsHide };
      return asChildProcess(fake);
    }) as PiperSpawnFn;

    await runPiperSubprocess({
      pythonPath: "python",
      modelPath,
      text,
      outWavPath: path.join(os.tmpdir(), "out.wav"),
      timeoutMs: 5000,
      killGraceMs: 100,
      spawnImpl,
    });

    assert.ok(!capturedArgs.includes(text), "le texte ne doit pas figurer dans les arguments CLI");
    assert.ok(capturedArgs.includes("--output_file"), "le chemin de sortie reste un argument CLI");
    assert.equal(fake.stdinEndedText, text);
    assert.deepEqual(capturedOptions, { shell: false, windowsHide: true });
  });

  it("2. Modèle manquant : erreur PIPER_MODEL_MISSING sans spawn", async () => {
    const missing = path.join(os.tmpdir(), "ainews-piper-test-modele-absent.onnx");
    assert.throws(
      () => validatePiperModelFile(missing),
      (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_MODEL_MISSING"
    );
    let spawnCalls = 0;
    const spawnImpl: PiperSpawnFn = (() => {
      spawnCalls += 1;
      throw new Error("spawn must not be called");
    }) as unknown as PiperSpawnFn;
    await assert.rejects(
      synthesizeWithPiperWav({
        text: "Bonjour.",
        modelPath: missing,
        pythonPath: "python",
        spawnImpl,
        useWorker: false,
      }),
      (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_MODEL_MISSING"
    );
    assert.equal(spawnCalls, 0);
  });

  it("3. Caractères métacaractères Windows rejetés dans PIPER_PYTHON", () => {
    for (const bad of ["python.exe & del", "python.exe|calc", 'python.exe"evil', "python.exe\nmalicieux"]) {
      assert.throws(
        () => validatePiperPythonPath(bad),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_INVALID_PYTHON",
        bad
      );
    }
    assert.equal(validatePiperPythonPath("C:\\Python312\\python.exe"), "C:\\Python312\\python.exe");
    assert.equal(validatePiperPythonPath("python"), "python");
  });

  it("4. Validation RIFF/WAVE : accepte un WAV valide, rejette le reste", () => {
    assert.equal(isValidRiffWaveBuffer(makeValidWav()), true);
    assert.equal(isValidRiffWaveBuffer(makeInvalidWav()), false);
    assert.equal(isValidRiffWaveBuffer(Buffer.alloc(10)), false);
    assert.equal(isValidRiffWaveBuffer(Buffer.alloc(0)), false);
  });

  it("5. Un WAV invalide produit par le runner est rejeté (PIPER_INVALID_WAV)", async () => {
    const { modelPath } = makeTempModel();
    await assert.rejects(
      synthesizeWithPiperWav({
        text: "Bonjour.",
        modelPath,
        pythonPath: "python",
        runner: async ({ outWavPath }) => {
          fs.writeFileSync(outWavPath, makeInvalidWav());
        },
      }),
      (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_INVALID_WAV"
    );
  });

  it("6. Le répertoire temporaire est nettoyé en cas de succès comme d'échec", async () => {
    const { modelPath } = makeTempModel();
    let seenDir: string | undefined;
    const ok = await synthesizeWithPiperWav({
      text: "Bonjour.",
      modelPath,
      pythonPath: "python",
      onTempDirCreated: (dir) => {
        seenDir = dir;
      },
      runner: async ({ outWavPath }) => {
        fs.writeFileSync(outWavPath, makeValidWav());
      },
    });
    assert.ok(ok.wavBuffer.length >= 44);
    assert.ok(seenDir && !fs.existsSync(seenDir), "le répertoire temporaire doit être supprimé après succès");

    let failedDir: string | undefined;
    await assert.rejects(
      synthesizeWithPiperWav({
        text: "Bonjour.",
        modelPath,
        pythonPath: "python",
        onTempDirCreated: (dir) => {
          failedDir = dir;
        },
        runner: async () => {
          throw new Error("échec simulé du runner");
        },
      })
    );
    assert.ok(failedDir && !fs.existsSync(failedDir), "le répertoire temporaire doit être supprimé après échec");
  });
});

describe("Piper TTS — worker persistant", () => {
  it("7. Le worker charge le modèle une fois : deux requêtes, un seul spawn", async () => {
    const { modelPath } = makeTempModel();
    let spawnCalls = 0;
    let lastFake: FakePiperWorkerChild | null = null;
    const spawnImpl: PiperWorkerSpawnFn = ((cmd: string, args: string[]) => {
      spawnCalls += 1;
      assert.equal(cmd, "python");
      assert.ok(!args.join(" ").includes("Bonjour"), "le texte ne doit pas figurer dans les arguments CLI");
      lastFake = new FakePiperWorkerChild();
      return asChildProcess(lastFake);
    }) as unknown as PiperWorkerSpawnFn;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-test-worker-"));
    tempDirs.push(tmpDir);
    const out1 = path.join(tmpDir, "out1.wav");
    const out2 = path.join(tmpDir, "out2.wav");

    await runPiperWorkerRequest("python", modelPath, "Bonjour le monde.", out1, { spawnImpl });
    assert.equal(spawnCalls, 1);
    assert.equal(getPiperWorkerStatus().running, true);
    assert.equal(getPiperWorkerStatus().warm, true);
    assert.ok(fs.existsSync(out1), "le worker doit écrire le WAV demandé");
    assert.ok(isValidRiffWaveBuffer(fs.readFileSync(out1)));

    await runPiperWorkerRequest("python", modelPath, "Deuxième phrase.", out2, { spawnImpl });
    assert.equal(spawnCalls, 1, "le modèle ne doit pas être rechargé pour le deuxième segment");
    assert.ok(fs.existsSync(out2));
    assert.ok(lastFake);
    // Le texte voyage dans une ligne JSON sur stdin, jamais en argument.
    const written = lastFake!.stdinWrites.join("");
    // Le texte et le chemin voyagent dans une ligne JSON : sur Windows,
    // JSON.stringify échappe `\` en `\\`, donc une comparaison brute
    // du flux échouerait sur un chemin comme C:\\Users\\... — on parse
    // la ligne et on compare les champs décodés.
    const requestLines = written.split("\n").filter((line) => line.trim().length > 0);
    assert.ok(requestLines.length > 0, "le worker doit recevoir une ligne JSON");
    // Deux requêtes transitent par ce worker : la dernière ligne est la
    // deuxième phrase (out2).
    const request = JSON.parse(requestLines[requestLines.length - 1]) as { text?: string; out?: string };
    assert.equal(request.text, "Deuxième phrase.");
    assert.equal(request.out, out2);
  });

  it("8. Le runner injecté garde la priorité sur le worker (comportement existant)", async () => {
    const { modelPath } = makeTempModel();
    let workerSpawnCalls = 0;
    const workerSpawnImpl: PiperWorkerSpawnFn = (() => {
      workerSpawnCalls += 1;
      const fake = new FakeChild();
      setImmediate(() => fake.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" })));
      return asChildProcess(fake);
    }) as unknown as PiperWorkerSpawnFn;

    const result = await synthesizeWithPiperWav({
      text: "Bonjour, runner prioritaire.",
      modelPath,
      pythonPath: "python",
      workerSpawnImpl,
      runner: async ({ outWavPath }) => {
        fs.writeFileSync(outWavPath, makeValidWav());
      },
    });
    assert.ok(result.wavBuffer.length >= 44);
    assert.equal(workerSpawnCalls, 0, "le runner injecté court-circuite le worker, comme avant");
  });

  it("9. Worker en erreur puis one-shot : la synthèse aboutit quand même", async () => {
    const { modelPath } = makeTempModel();
    const failingWorkerSpawn: PiperWorkerSpawnFn = (() => {
      const fake = new FakePiperWorkerChild();
      // Le worker répond une erreur protocole au lieu d'un WAV.
      fake.onStdinWrite = (chunk: string) => {
        for (const line of chunk.split("\n")) {
          if (!line.trim()) continue;
          const req = JSON.parse(line) as { id?: string };
          setImmediate(() =>
            fake.stdout.emit(
              "data",
              Buffer.from(
                JSON.stringify({ id: req.id, ok: false, error: "ModuleNotFoundError: module piper introuvable", kind: "missing_module" }) + "\n",
                "utf8"
              )
            )
          );
        }
      };
      return asChildProcess(fake);
    }) as unknown as PiperWorkerSpawnFn;

    let oneShotCalls = 0;
    const result = await synthesizeWithPiperWav({
      text: "Bonjour, repli après erreur worker.",
      modelPath,
      pythonPath: "python",
      workerSpawnImpl: failingWorkerSpawn,
      spawnImpl: ((cmd: string, args: string[]) => {
        oneShotCalls += 1;
        const fake = new FakeChild();
        fake.onStdinEnd = () => {
          setImmediate(() => fake.emit("close", 0, null));
        };
        // Le one-shot simulé écrit le WAV à la place du vrai binaire piper.
        const outIdx = args.indexOf("--output_file");
        if (outIdx >= 0) fs.writeFileSync(args[outIdx + 1], makeValidWav());
        return asChildProcess(fake);
      }) as unknown as PiperSpawnFn,
    });
    assert.ok(result.wavBuffer.length >= 44);
    assert.equal(oneShotCalls, 1, "le CLI one-shot doit être appelé en repli du worker");
  });

  it("10. Délai dépassé du worker : PIPER_TIMEOUT et worker détruit", async () => {
    const { modelPath } = makeTempModel();
    const silentSpawn: PiperWorkerSpawnFn = (() => {
      // Ne répond jamais : le worker reste silencieux.
      return asChildProcess(new FakeChild());
    }) as unknown as PiperWorkerSpawnFn;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-test-timeout-"));
    tempDirs.push(tmpDir);
    await assert.rejects(
      runPiperWorkerRequest("python", modelPath, "Bonjour.", path.join(tmpDir, "out.wav"), {
        timeoutMs: 50,
        spawnImpl: silentSpawn,
      }),
      (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_TIMEOUT"
    );
    assert.equal(getPiperWorkerStatus().running, false, "le worker en délai dépassé doit être détruit");
  });

  it("11. Le script du worker embarqué charge PiperVoice une fois", () => {
    assert.ok(PIPER_WORKER_SCRIPT.includes("PiperVoice.load"), "le script doit charger le modèle via PiperVoice.load");
    assert.ok(PIPER_WORKER_SCRIPT.includes("synthesize_wav"), "le script doit synthétiser via synthesize_wav");
    assert.ok(!PIPER_WORKER_SCRIPT.includes("subprocess"), "le script worker ne doit pas relancer de sous-processus");
    // Aucun message de démarrage sans id : la réponse "ready" n'existe
    // que pour la commande ping, toujours avec l'id de la requête.
    assert.ok(
      !PIPER_WORKER_SCRIPT.includes('_emit({"ok": True, "ready": True})'),
      "aucun message de démarrage sans id ne doit polluer le protocole"
    );
  });

  it("12. Arrêt du worker : statut running=false et script temporaire supprimé", async () => {
    const { modelPath } = makeTempModel();
    let fake: FakePiperWorkerChild | null = null;
    const spawnImpl: PiperWorkerSpawnFn = (() => {
      fake = new FakePiperWorkerChild();
      return asChildProcess(fake);
    }) as unknown as PiperWorkerSpawnFn;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-test-stop-"));
    tempDirs.push(tmpDir);
    const worker = spawnPersistentPiperWorker("python", modelPath, { spawnImpl });
    assert.equal(getPiperWorkerStatus().running, true);
    assert.ok(fs.existsSync(worker.scriptPath), "le script du worker existe tant qu'il tourne");
    assert.ok(fs.existsSync(worker.scriptDir));
    await shutdownPiperWorkerForTesting();
    assert.equal(getPiperWorkerStatus().running, false);
    assert.ok(!fs.existsSync(worker.scriptDir), "le script temporaire du worker doit être supprimé à l'arrêt");
    assert.ok(fake);
  });
});
