import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { deckPresetIssues } from "../packages/shared/src/deck-preset.ts";

const deck = (hp: string): unknown =>
  JSON.parse(`{
    "schemaVersion": 2,
    "presetId": "user-a",
    "name": "x",
    "description": "",
    "cardPoolVersion": "v",
    "cards": [{ "cardDefinitionId": "bronze-club", "weight": 1 }],
    "customCards": [{
      "cardDefinitionId": "custom-a",
      "name": "zz",
      "category": "GOODS",
      "element": "PHYSICAL",
      "price": 1,
      "hp": ${hp},
      "mp": 5,
      "cure": "NONE"
    }]
  }`);

// A deck holding -0 used to differ from its own stored copy, which made every
// later save fail and stopped the whole server.
test("T-076 negative zero in a custom card is refused", () => {
  assert.deepEqual(deckPresetIssues(deck("0")), []);
  assert.deepEqual(
    deckPresetIssues(deck("-0")).map(({ code }) => code),
    ["CUSTOM_HP"]
  );
});

test("T-076 a draw does not depend on the locale of the server", () => {
  const order = (locale: string): string =>
    execFileSync(process.execPath, [
      "--input-type=module",
      "-e",
      `const original = String.prototype.localeCompare;
       String.prototype.localeCompare = function (other, locales) {
         return original.call(this, other, locales ?? "${locale}");
       };
       const { createRng, drawWeighted } = await import(${JSON.stringify(
         new URL("../packages/shared/src/rng.ts", import.meta.url).href
       )});
       let state = createRng("t076");
       const drawn = [];
       for (let index = 0; index < 20; index += 1) {
         const selection = drawWeighted(
           state,
           ["custom-aa", "custom-b", "custom-ch", "custom-d"].map((key) => ({
             key, weight: 1, value: key
           })),
           "OTHER",
           0
         );
         state = selection.state;
         drawn.push(selection.value);
       }
       console.log(drawn.join());`
    ], { encoding: "utf8" });
  assert.equal(order("da"), order("en"));
  assert.equal(order("cs"), order("en"));
});
