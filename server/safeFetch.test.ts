/**
 * AI News Studio — Tests de la blocklist d'ingestion (AFP Factuel / Le Monde).
 *
 * L'audit du 26 décembre 2026 a établi que l'ingestion automatisée de
 * `factuel.afp.com`, `afp.com`, `afpforum.com` et `lemonde.fr` est interdite
 * par leurs conditions d'utilisation : référence humaine uniquement
 * (lien + citation courte), jamais de scraping, de RSS ni de HTML.
 * Le contrôle vit dans `server/safeFetch.ts` (`validateUrlSyntaxAndHost`),
 * point de passage unique de toutes les sorties HTTP, donc il couvre
 * aussi les cibles de redirection.
 *
 * Vérification locale en attente : `npx tsx --test server/safeFetch.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BLOCKED_INGESTION_HOSTNAMES,
  isBlockedIngestionUrl,
  isUrlForbidden,
  SafeFetchError,
  validateAndResolveUrl,
} from "./safeFetch.ts";

describe("Blocklist d'ingestion — AFP Factuel / Le Monde", () => {
  it("liste exactement les quatre domaines interdits", () => {
    assert.deepEqual(
      [...BLOCKED_INGESTION_HOSTNAMES].sort(),
      ["afp.com", "afpforum.com", "factuel.afp.com", "lemonde.fr"]
    );
  });

  it("bloque les quatre domaines, avec ou sans sous-domaine", () => {
    for (const url of [
      "https://www.lemonde.fr/rss/une.xml",
      "https://www.lemonde.fr/les-decodeurs/",
      "https://lemonde.fr/",
      "https://factuel.afp.com/",
      "https://www.afp.com/fr",
      "https://www.afpforum.com/AFPForum/",
      "https://fr.afp.com/article",
    ]) {
      assert.equal(isBlockedIngestionUrl(url), true, url);
    }
  });

  it("bloque sans tenir compte de la casse ni du point final", () => {
    assert.equal(isBlockedIngestionUrl("https://WWW.LEMONDE.FR/"), true);
    assert.equal(isBlockedIngestionUrl("https://lemonde.fr./rss/une.xml"), true);
    assert.equal(isBlockedIngestionUrl("https://Factuel.AFP.com/"), true);
  });

  it("ne bloque pas les domaines ressemblants mais distincts", () => {
    for (const url of [
      "https://www.franceinfo.fr/",
      "https://www.lemonde.fr.evil.com/",
      "https://afp.com.evil.com/",
      "https://notafp.com/",
      "https://lemonde-diplomatique.fr/",
      "https://www.bfmtv.com/rss/news-24-7/",
    ]) {
      assert.equal(isBlockedIngestionUrl(url), false, url);
    }
  });

  it("retourne false pour une URL malformée (la validation SSRF la rejette par ailleurs)", () => {
    assert.equal(isBlockedIngestionUrl("pas-une-url"), false);
    assert.equal(isBlockedIngestionUrl(""), false);
  });

  it("isUrlForbidden rejette un domaine bloqué (contrôle synchrone)", () => {
    assert.equal(isUrlForbidden("https://www.lemonde.fr/rss/une.xml"), true);
    assert.equal(isUrlForbidden("https://factuel.afp.com/"), true);
    assert.equal(isUrlForbidden("https://www.franceinfo.fr/"), false);
  });

  it("validateAndResolveUrl rejette un domaine bloqué sans résolution DNS", async () => {
    await assert.rejects(
      validateAndResolveUrl("https://www.lemonde.fr/rss/une.xml"),
      (err: unknown) => {
        assert.ok(err instanceof SafeFetchError);
        assert.equal((err as SafeFetchError).code, "BLOCKED_INGESTION_HOST");
        assert.equal((err as SafeFetchError).statusCode, 403);
        return true;
      }
    );
  });
});
