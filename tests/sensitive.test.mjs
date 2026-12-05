import { test } from "node:test";
import assert from "node:assert/strict";
import { isSecretPath } from "../plugins/agy/scripts/lib/sensitive.mjs";

test("secret file names and directory segments match case-insensitively on every platform", () => {
  for (const path of [".env", "src/.ENV.Local", "ssl/example.PEM", "credentials/token.txt", "src\\.Secrets\\file.txt", ".credentials/.env.example", "id_rsa_test"]) {
    assert.equal(isSecretPath(path), true, path);
  }
  for (const path of [".ENV.Example", ".env.sample", "keys/id_ED25519.PUB", "src/mycredentials/token", "src/config.js"]) {
    assert.equal(isSecretPath(path), false, path);
  }
});
