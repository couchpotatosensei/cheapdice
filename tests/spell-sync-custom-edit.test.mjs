import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  syncSpellsWithSheet,
  buildSpellConfigFromItem,
  resolveSpellDamageTypeChoices,
  DEFAULT_SPELL_DAMAGE_TYPE_CHOICES
} from "../modules/custom-rolls.js";

describe("syncSpellsWithSheet custom edit preservation", () => {
  const prevGame = globalThis.game;
  const prevFoundry = globalThis.foundry;

  beforeEach(() => {
    const profileStore = {};
    globalThis.foundry = {
      utils: {
        deepClone: (obj) => structuredClone(obj)
      }
    };
    globalThis.game = {
      user: { isGM: true, id: "gm1" },
      settings: {
        settings: new Map([["world.customRollProfiles", {}]]),
        get: (scope, key) => (scope === "world" && key === "customRollProfiles" ? profileStore : null),
        set: async (scope, key, val) => {
          if (scope === "world" && key === "customRollProfiles") {
            Object.assign(profileStore, val);
          }
        }
      }
    };
  });

  afterEach(() => {
    globalThis.game = prevGame;
    globalThis.foundry = prevFoundry;
  });

  it("preserves spells marked isCustomEdited while refreshing unedited sheet spells", async () => {
    const savedFlags = {};
    const initialSpellConfigs = {
      Fireball: {
        spellName: "Fireball",
        itemId: "sp-fireball",
        damageDiceCount: 12,
        damageDieSize: "d6",
        damageType: "cold",
        isFavorite: true,
        isCustomEdited: true
      },
      "Magic Missile": {
        spellName: "Magic Missile",
        itemId: "sp-mm",
        damageDiceCount: 99,
        damageDieSize: "d4",
        damageType: "force",
        isFavorite: true,
        isCustomEdited: false
      }
    };

    const actor = {
      id: "actor-1",
      name: "Test Wizard",
      system: {
        attributes: { spellcasting: "int" },
        abilities: { int: { mod: 4 } }
      },
      itemTypes: {
        spell: [
          {
            id: "sp-fireball",
            name: "Fireball",
            type: "spell",
            system: {
              level: 3,
              preparation: { prepared: true, mode: "prepared" },
              actionType: "save",
              save: { ability: new Set(["dex"]) },
              damage: { parts: [["8d6", "fire"]] }
            }
          },
          {
            id: "sp-mm",
            name: "Magic Missile",
            type: "spell",
            system: {
              level: 1,
              preparation: { prepared: true, mode: "prepared" },
              actionType: "other",
              damage: { parts: [["1d4 + 1", "force"]] }
            }
          }
        ]
      },
      getFlag: (scope, key) => (scope === "world" && key === "spellConfigs" ? initialSpellConfigs : null),
      setFlag: async (scope, key, val) => {
        if (scope === "world") savedFlags[key] = val;
      }
    };

    // Seed world.customRollProfiles with initial configs
    await globalThis.game.settings.set("world", "customRollProfiles", {
      [actor.id]: { spellConfigs: structuredClone(initialSpellConfigs) }
    });

    const updated = await syncSpellsWithSheet(actor, { promptUser: false });
    assert.equal(updated, true);

    const result = savedFlags.spellConfigs;
    assert.ok(result, "Expected spellConfigs flag to be saved");

    // Custom-edited spell must NOT be overwritten
    assert.equal(result.Fireball.damageDiceCount, 12);
    assert.equal(result.Fireball.damageType, "cold");
    assert.equal(result.Fireball.isCustomEdited, true);
    assert.equal(result.Fireball.isFavorite, true);

    // Unedited spell should be refreshed from sheet while keeping isFavorite
    assert.notEqual(result["Magic Missile"].damageDiceCount, 99);
    assert.equal(result["Magic Missile"].isFavorite, true);
  });
});

describe("resolveSpellDamageTypeChoices", () => {
  it("returns empty for static/chaos spells and non-damaging healing modes", () => {
    assert.deepEqual(resolveSpellDamageTypeChoices({ damageMode: "static", resolutionMethod: "attack" }), []);
    assert.deepEqual(resolveSpellDamageTypeChoices({ damageMode: "chaos", resolutionMethod: "attack" }), []);
    assert.deepEqual(resolveSpellDamageTypeChoices({ damageMode: "choice", resolutionMethod: "heal" }), []);
    assert.deepEqual(resolveSpellDamageTypeChoices({ damageMode: "choice", resolutionMethod: "temp_hp" }), []);
    assert.deepEqual(resolveSpellDamageTypeChoices({ damageMode: "choice", resolutionMethod: "max_hp" }), []);
  });

  it("returns default 10 types when damageMode is choice and no custom list is set", () => {
    assert.deepEqual(
      resolveSpellDamageTypeChoices({ damageMode: "choice", resolutionMethod: "attack" }),
      DEFAULT_SPELL_DAMAGE_TYPE_CHOICES
    );
  });

  it("returns normalized damageTypeChoices when provided", () => {
    assert.deepEqual(
      resolveSpellDamageTypeChoices({
        damageMode: "choice",
        resolutionMethod: "save",
        damageTypeChoices: ["Acid", " Cold ", "Fire"]
      }),
      ["acid", "cold", "fire"]
    );
  });

  it("supports legacy hasDamageTypeChoice + damageTypes", () => {
    assert.deepEqual(
      resolveSpellDamageTypeChoices({
        damageMode: "static",
        hasDamageTypeChoice: true,
        damageTypes: ["lightning", "thunder"]
      }),
      ["lightning", "thunder"]
    );
  });
});

describe("buildSpellConfigFromItem save activity damage isolation", () => {
  it("does not attach secondary burn damage activity onto a non-damaging save spell like Web", () => {
    const webItem = {
      id: "sp-web",
      name: "Web",
      type: "spell",
      system: {
        level: 2,
        school: "con",
        properties: new Set(["vocal", "somatic", "material", "concentration"]),
        activities: new Map([
          ["saveAct", {
            id: "saveAct",
            type: "save",
            save: { ability: new Set(["dex"]), scaling: "" },
            damage: { parts: [] }
          }],
          ["burnAct", {
            id: "burnAct",
            type: "damage",
            damage: {
              parts: [{ number: 2, denomination: 4, types: new Set(["fire"]) }]
            }
          }]
        ])
      }
    };

    const cfg = buildSpellConfigFromItem(webItem, { system: { attributes: { spellcasting: "int" } } });
    assert.equal(cfg.resolutionMethod, "save");
    assert.equal(cfg.saveAbility, "dex");
    assert.equal(cfg.damageDiceCount, 0);
    assert.equal(cfg.flatDamageBonus, 0);
  });
});
