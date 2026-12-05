import test from "node:test";
import assert from "node:assert/strict";
import {
  isHudSpellFromItem,
  prepareHudSpellSlotConfig,
  resolveHudSummaryActor,
  buildHudSummaryHtml,
  handleHudChatCommand
} from "../modules/token-hud.js";
import { MODULE_ID, FLAGS } from "../src/constants.js";

function makeActor({ ddbSlots = false, slots = {}, items = [] } = {}) {
  const itemMap = new Map(items.map((it) => [it.id, it]));
  return {
    name: "Test Caster",
    system: {
      spells: slots
    },
    items: {
      get: (id) => itemMap.get(id) || null
    },
    getFlag: (scope, key) => {
      if ((scope === MODULE_ID || scope === "cheapdice") && key === FLAGS.DDB_SPELL_SLOTS_ENABLED) {
        return ddbSlots;
      }
      return undefined;
    }
  };
}

test("isHudSpellFromItem detects item-sourced spells and ignores standard spellbook spells", () => {
  const itemActor = makeActor({
    items: [{ id: "wand1", type: "equipment", name: "Wand of Fireballs" }]
  });

  assert.equal(isHudSpellFromItem({ baseLevel: 3, hasSpellbookSource: false }), true);
  assert.equal(isHudSpellFromItem({ baseLevel: 3, sourceTags: ["Item"] }), true);
  assert.equal(isHudSpellFromItem({ baseLevel: 3, chargeSourceItemId: "wand1" }), true);
  assert.equal(isHudSpellFromItem({ baseLevel: 3, itemId: "wand1" }, itemActor), true);

  assert.equal(isHudSpellFromItem({ baseLevel: 3, hasSpellbookSource: true, sourceTags: ["SB"] }), false);
  assert.equal(isHudSpellFromItem({ baseLevel: 3, hasSpellbookSource: true, chargeSourceItemId: "wand1", sourceTags: ["SB", "Item"] }), false);
});

test("prepareHudSpellSlotConfig defaults to deducting a slot for leveled spells when not synced to DDB", async () => {
  const actor = makeActor({
    ddbSlots: false,
    slots: { spell2: { value: 2, max: 3 } }
  });
  const rollConfig = { spellName: "Misty Step", baseLevel: 2, hasSpellbookSource: true };

  const ok = await prepareHudSpellSlotConfig(rollConfig, actor);
  assert.equal(ok, true);
  assert.equal(rollConfig.castLevel, 2);
  assert.equal(rollConfig.skipSlotDeduction, undefined);
});

test("prepareHudSpellSlotConfig skips slot deduction when synced to DDB or casting a cantrip", async () => {
  const ddbActor = makeActor({
    ddbSlots: true,
    slots: { spell2: { value: 2, max: 3 } }
  });
  const leveledCfg = { spellName: "Misty Step", baseLevel: 2, hasSpellbookSource: true };
  assert.equal(await prepareHudSpellSlotConfig(leveledCfg, ddbActor), true);
  assert.equal(leveledCfg.castLevel, 2);
  assert.equal(leveledCfg.skipSlotDeduction, true);

  const normalActor = makeActor({ ddbSlots: false });
  const cantripCfg = { spellName: "Fire Bolt", baseLevel: 0, hasSpellbookSource: true };
  assert.equal(await prepareHudSpellSlotConfig(cantripCfg, normalActor), true);
  assert.equal(cantripCfg.castLevel, 0);
  assert.equal(cantripCfg.skipSlotDeduction, true);
});

test("prepareHudSpellSlotConfig prompts when 0 slots remain and respects cancel/confirm", async () => {
  const actor = makeActor({
    ddbSlots: false,
    slots: { spell1: { value: 0, max: 4 } }
  });

  const cancelledCfg = { spellName: "Magic Missile", baseLevel: 1, hasSpellbookSource: true };
  const cancelledOk = await prepareHudSpellSlotConfig(cancelledCfg, actor, {
    confirmNoSlots: async () => false
  });
  assert.equal(cancelledOk, false);

  const confirmedCfg = { spellName: "Magic Missile", baseLevel: 1, hasSpellbookSource: true };
  const confirmedOk = await prepareHudSpellSlotConfig(confirmedCfg, actor, {
    confirmNoSlots: async () => true
  });
  assert.equal(confirmedOk, true);
  assert.equal(confirmedCfg.castLevel, 1);
  assert.equal(confirmedCfg.skipSlotDeduction, true);
});

test("prepareHudSpellSlotConfig leaves item-sourced spells untouched (neither charge nor slot deducted)", async () => {
  const actor = makeActor({
    ddbSlots: false,
    slots: { spell3: { value: 2, max: 2 } }
  });
  const itemSpellCfg = {
    spellName: "Fireball",
    baseLevel: 3,
    hasSpellbookSource: false,
    sourceTags: ["Item"],
    chargeSourceItemId: "wand1"
  };

  const ok = await prepareHudSpellSlotConfig(itemSpellCfg, actor);
  assert.equal(ok, true);
  assert.equal(itemSpellCfg.castLevel, undefined);
  assert.equal(itemSpellCfg.skipSlotDeduction, undefined);
  assert.equal(itemSpellCfg.deductChargeItemId, undefined);
});

test("resolveHudSummaryActor prefers controlled token actor over user character", () => {
  const tokenActor = { name: "Token Hero" };
  const charActor = { name: "Assigned Hero" };

  assert.equal(
    resolveHudSummaryActor({ controlledTokens: [{ actor: tokenActor }], userCharacter: charActor }),
    tokenActor
  );
  assert.equal(
    resolveHudSummaryActor({ controlledTokens: [], userCharacter: charActor }),
    charActor
  );
  assert.equal(
    resolveHudSummaryActor({ controlledTokens: [], userCharacter: null }),
    null
  );
});

test("buildHudSummaryHtml lists assigned Weapon, Spell, Macro, and Unassigned slots", () => {
  const prevGame = globalThis.game;
  const prevWindow = globalThis.window;
  try {
    globalThis.window = {};
    globalThis.game = {
      user: { isGM: false, hotbar: { 49: "macro-3" } },
      macros: new Map([["macro-3", { name: "Dash Macro" }]]),
      modules: new Map()
    };
    const actor = {
      name: "Aelar <Rogue>",
      flags: {
        [MODULE_ID]: {
          hudAssignedSlots: {
            1: { name: "Rapier", category: "weapons" },
            2: { name: "Booming Blade", category: "spells" }
          }
        }
      }
    };

    const html = buildHudSummaryHtml(actor);
    assert.match(html, /HUD Actions — Aelar &lt;Rogue&gt;/);
    assert.match(html, /Rapier/);
    assert.match(html, /Weapon/);
    assert.match(html, /Booming Blade/);
    assert.match(html, /Spell/);
    assert.match(html, /Dash Macro/);
    assert.match(html, /Macro/);
    assert.match(html, /Unassigned/);
  } finally {
    globalThis.game = prevGame;
    globalThis.window = prevWindow;
  }
});

test("handleHudChatCommand intercepts /hud and whispers summary only to the user", async () => {
  const prevGame = globalThis.game;
  const prevWindow = globalThis.window;
  const createdMessages = [];
  try {
    globalThis.window = {};
    globalThis.game = {
      user: { id: "player-1", isGM: false, hotbar: {} },
      macros: new Map(),
      modules: new Map()
    };
    const actor = {
      name: "Lyra",
      flags: {
        [MODULE_ID]: {
          hudAssignedSlots: {
            1: { name: "Longbow", category: "weapons" }
          }
        }
      }
    };
    const chatMessageApi = {
      getSpeaker: ({ actor: a }) => ({ alias: a.name }),
      create: async (data) => {
        createdMessages.push(data);
        return data;
      }
    };

    assert.equal(handleHudChatCommand({}, "/r 1d20", {}, { actor, chatMessageApi }), true);
    assert.equal(handleHudChatCommand({}, "/hudfoo", {}, { actor, chatMessageApi }), true);
    assert.equal(createdMessages.length, 0);

    const handled = handleHudChatCommand({}, "<p>/hud</p>", {}, { actor, chatMessageApi });
    assert.equal(handled, false);
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(createdMessages.length, 1);
    assert.deepEqual(createdMessages[0].whisper, ["player-1"]);
    assert.equal(createdMessages[0].user, "player-1");
    assert.match(createdMessages[0].content, /Longbow/);
  } finally {
    globalThis.game = prevGame;
    globalThis.window = prevWindow;
  }
});
