/**
 * AI News Studio — Tests P7 : champ `searchKeyword` optionnel du schéma Pass 2.
 *
 * Vérification locale en attente : `npx tsx --test src/lib/scriptEngine/pass2SearchKeyword.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pass2ScriptSchema, toOllamaFormatSchema } from "./schemas";

const BASE_SCRIPT = {
  hooks: [{ variant: "concrete_number_or_fact" as const, text: "Pourquoi le prix du pain augmente-t-il ?" }],
  selectedHookIndex: 0,
  beats: [],
  closingSynthesis: "Le prix du pain restera sous surveillance.",
};

describe("P7 — searchKeyword optionnel", () => {
  it("accepte un script avec searchKeyword", () => {
    const parsed = pass2ScriptSchema.parse({ ...BASE_SCRIPT, searchKeyword: "prix du pain" });
    assert.equal(parsed.searchKeyword, "prix du pain");
  });

  it("accepte un script sans searchKeyword (rétro-compatible)", () => {
    const parsed = pass2ScriptSchema.parse(BASE_SCRIPT);
    assert.equal(parsed.searchKeyword, undefined);
  });

  it("expose searchKeyword dans le schéma JSON Ollama", () => {
    const jsonSchema = toOllamaFormatSchema(pass2ScriptSchema) as {
      properties?: Record<string, unknown>;
    };
    assert.ok(
      jsonSchema.properties && "searchKeyword" in jsonSchema.properties,
      "searchKeyword absent du schéma JSON"
    );
  });
});
