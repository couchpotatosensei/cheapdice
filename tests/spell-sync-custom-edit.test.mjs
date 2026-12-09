import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  syncSpellsWithSheet,
  buildSpellConfigFromItem,
  applySpellUpcastToConfig,
  resolveSpellDamageTypeChoices,
  DEFAULT_SPELL_DAMAGE_TYPE_CHOICES
} from "../modules/custom-rolls.js";
import { setSpellQuirks } from "../modules/spell-adapter.js";
import { buildSpellRidersHtml } from "../modules/socket-handlers.js";
import { buildSpellRiderEditorHtml, parseSpellRiderEditorInputs } from "../modules/action-editors.js";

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

  it("sets resolutionMethod to auto for autoHit multi-projectile spells like Magic Missile", () => {
    setSpellQuirks({
      "magic missile": {
        projectileCount: 3,
        upcastProjectiles: 1,
        upcastMode: "extra_projectiles",
        projectileLabel: "Dart",
        autoHit: true
      }
    });

    const mmItem = {
      id: "sp-mm",
      name: "Magic Missile",
      type: "spell",
      system: {
        level: 1,
        school: "evo",
        activities: new Map([
          ["dmgAct", {
            id: "dmgAct",
            type: "damage",
            damage: {
              parts: [{ number: 1, denomination: 4, bonus: "1", types: new Set(["force"]) }]
            }
          }]
        ])
      }
    };

    const cfg = buildSpellConfigFromItem(mmItem, { system: { attributes: { spellcasting: "int" } } });
    assert.equal(cfg.resolutionMethod, "auto");
    assert.equal(cfg.autoHit, true);
    assert.equal(cfg.isMultiAttack, false);
    assert.equal(cfg.projectileCount, 3);
    assert.equal(cfg.damageDiceCount, 1);
    assert.equal(cfg.damageDieSize, "d4");
    assert.equal(cfg.flatDamageBonus, 1);
  });

  it("carries quirk metadata and applies upcast scaling via applySpellUpcastToConfig", () => {
    setSpellQuirks({
      "aid": {
        category: "heal",
        upcastMode: "flat_bonus",
        flatPerLevel: 5,
        effectSummary: "+5 max HP (+5 per slot above 2nd)"
      },
      "bless": {
        category: "buff",
        upcastTargets: 1,
        effectSummary: "+1d4 to attacks & saves"
      },
      "hex": {
        category: "debuff",
        durationScaling: { "3": "8 hours", "5": "24 hours" }
      }
    });

    const aidItem = {
      id: "sp-aid",
      name: "Aid",
      type: "spell",
      system: {
        level: 2,
        activities: new Map([["h1", { id: "h1", type: "heal", healing: { bonus: "5", types: new Set(["healing"]) } }]])
      }
    };
    const aidCfg = buildSpellConfigFromItem(aidItem, { system: { attributes: { spellcasting: "wis" } } });
    assert.equal(aidCfg.flatPerLevel, 5);
    assert.equal(aidCfg.effectSummary, "+5 max HP (+5 per slot above 2nd)");
    const aidUpcast = applySpellUpcastToConfig(aidCfg, 4);
    assert.equal(aidUpcast.cfg.flatDamageBonus, 15);

    const blessItem = { id: "sp-bless", name: "Bless", type: "spell", system: { level: 1 } };
    const blessCfg = buildSpellConfigFromItem(blessItem, {});
    assert.equal(blessCfg.category, "buff");
    assert.equal(applySpellUpcastToConfig(blessCfg, 3).cfg.extraTargets, 2);

    const hexItem = { id: "sp-hex", name: "Hex", type: "spell", system: { level: 1, duration: { value: 1, units: "hour" } } };
    const hexCfg = buildSpellConfigFromItem(hexItem, {});
    assert.equal(applySpellUpcastToConfig(hexCfg, 5).cfg.effectiveDuration, "24 hours");

    const codItem = {
      id: "sp-cod",
      name: "Cloud of Daggers",
      type: "spell",
      system: {
        level: 2,
        activities: new Map([["d1", { id: "d1", type: "damage", damage: { parts: [{ number: 4, denomination: 4, types: new Set(["slashing"]) }] } }]])
      }
    };
    const codCfg = buildSpellConfigFromItem(codItem, {});
    assert.equal(codCfg.resolutionMethod, "damage");
  });

  it("buildSpellRidersHtml renders interactive save, roll, and heal rider buttons", () => {
    const iceHtml = buildSpellRidersHtml({
      spellName: "Ice Knife",
      riders: [{ trigger: "always", kind: "save", saveAbility: "dex", formula: "2d6", damageType: "cold" }]
    }, 15, 7, "act1");
    assert.ok(iceHtml.includes("DC 15 DEX Save"));
    assert.ok(iceHtml.includes('class="cheapdice-spell-rider-btn"'));
    assert.ok(iceHtml.includes('data-rider-kind="roll"'));
    assert.ok(iceHtml.includes('data-formula="2d6"'));

    const vtHtml = buildSpellRidersHtml({
      spellName: "Vampiric Touch",
      riders: [{ trigger: "on_hit", kind: "heal", effectSummary: "Regain HP equal to half necrotic damage dealt" }]
    }, 15, 13, "act1");
    assert.ok(vtHtml.includes('data-rider-kind="heal"'));
    assert.ok(vtHtml.includes('data-heal-amount="6"'));
    assert.ok(vtHtml.includes("Apply +6 HP"));

    assert.equal(buildSpellRidersHtml({ spellName: "Fireball", riders: [] }, 15, 28, "act1"), "");
  });

  it("scales Ice Knife cold rider dice on upcast without scaling primary piercing dice", () => {
    setSpellQuirks({
      "ice knife": {
        category: "damage",
        tags: ["attack", "save", "damage"],
        upcastMode: "rider_dice",
        resolutionMethod: "attack",
        executionMode: "custom",
        riders: [
          {
            trigger: "always",
            kind: "save",
            saveAbility: "dex",
            saveSuccess: "none",
            formula: "2d6",
            damageType: "cold",
            upcastDice: 1
          }
        ]
      }
    });

    const iceKnifeItem = {
      id: "sp-ik",
      name: "Ice Knife",
      type: "spell",
      system: {
        level: 1,
        activities: new Map([
          ["a1", { id: "a1", type: "attack", attack: { type: { value: "ranged" } }, damage: { parts: [{ number: 1, denomination: 10, types: new Set(["piercing"]) }] } }],
          ["s1", { id: "s1", type: "save", save: { ability: new Set(["dex"]), dc: { calculation: "spell" } }, damage: { onSave: "none", parts: [{ number: 2, denomination: 6, types: new Set(["cold"]) }] } }]
        ])
      }
    };

    const baseCfg = buildSpellConfigFromItem(iceKnifeItem, {});
    assert.equal(baseCfg.resolutionMethod, "attack");
    assert.equal(baseCfg.damageDiceCount, 1);
    assert.equal(baseCfg.damageDieSize, "d10");
    assert.equal(baseCfg.damageType, "piercing");
    assert.equal(baseCfg.riders[0].formula, "2d6");

    const upcast3 = applySpellUpcastToConfig(baseCfg, 3).cfg;
    assert.equal(upcast3.damageDiceCount, 1);
    assert.equal(upcast3.damageDieSize, "d10");
    assert.equal(upcast3.extraDiceFormula, "");
    assert.equal(upcast3.riders[0].formula, "4d6");
  });

  it("sets damageMode to choice when quirk defines damageTypeChoices (e.g. Sorcerous Burst)", () => {
    setSpellQuirks({
      "sorcerous burst": {
        isCantripScale: true,
        resolutionMethod: "attack",
        explodeCondition: "x",
        category: "damage",
        tags: ["attack", "damage"],
        damageTypeChoices: ["acid", "cold", "fire", "lightning", "poison", "psychic", "thunder"]
      }
    });

    const sbItem = {
      id: "sp-sb",
      name: "Sorcerous Burst",
      type: "spell",
      system: {
        level: 0,
        activities: new Map([
          ["a1", { id: "a1", type: "attack", attack: { type: { value: "ranged" } }, damage: { parts: [{ number: 1, denomination: 8, types: new Set(["acid"]) }] } }]
        ])
      }
    };

    const cfg = buildSpellConfigFromItem(sbItem, {});
    assert.equal(cfg.damageMode, "choice");
    assert.equal(cfg.explodeCondition, "x");
    assert.deepEqual(cfg.damageTypeChoices, ["acid", "cold", "fire", "lightning", "poison", "psychic", "thunder"]);
  });

  it("resolves saveSuccess from damage.onSave and defaults non-save spells to none", () => {
    const dwItem = {
      id: "sp-dw",
      name: "Dissonant Whispers",
      type: "spell",
      system: {
        level: 1,
        activities: new Map([[
          "s1",
          {
            id: "s1",
            type: "save",
            save: { ability: new Set(["wis"]), dc: { calculation: "spell" } },
            damage: { onSave: "half", parts: [{ number: 3, denomination: 6, types: new Set(["psychic"]) }] }
          }
        ]])
      }
    };
    const dwCfg = buildSpellConfigFromItem(dwItem, { system: { attributes: { spellcasting: "cha" } } });
    assert.equal(dwCfg.resolutionMethod, "save");
    assert.equal(dwCfg.saveAbility, "wis");
    assert.equal(dwCfg.saveSuccess, "half");

    const setOnSaveItem = {
      id: "sp-custom-save",
      name: "Custom Half Save",
      type: "spell",
      system: {
        level: 2,
        activities: new Map([[
          "s1",
          {
            id: "s1",
            type: "save",
            save: { ability: new Set(["con"]), dc: { calculation: "spell" } },
            damage: { onSave: new Set(["half"]), parts: [{ number: 2, denomination: 8, types: new Set(["thunder"]) }] }
          }
        ]])
      }
    };
    const setOnSaveCfg = buildSpellConfigFromItem(setOnSaveItem, {});
    assert.equal(setOnSaveCfg.saveSuccess, "half");

    const noSaveDmgItem = {
      id: "sp-save-none",
      name: "Sacred Flame",
      type: "spell",
      system: {
        level: 0,
        activities: new Map([[
          "s1",
          {
            id: "s1",
            type: "save",
            save: { ability: new Set(["dex"]), dc: { calculation: "spell" } },
            damage: { onSave: "none", parts: [{ number: 1, denomination: 8, types: new Set(["radiant"]) }] }
          }
        ]])
      }
    };
    const noSaveCfg = buildSpellConfigFromItem(noSaveDmgItem, {});
    assert.equal(noSaveCfg.saveSuccess, "none");

    const hexDmgItem = {
      id: "sp-hex-dmg",
      name: "Hex",
      type: "spell",
      system: {
        level: 1,
        activities: new Map([[
          "d1",
          {
            id: "d1",
            type: "damage",
            damage: { parts: [{ number: 1, denomination: 6, types: new Set(["necrotic"]) }] }
          }
        ]])
      }
    };
    const hexDmgCfg = buildSpellConfigFromItem(hexDmgItem, {});
    assert.equal(hexDmgCfg.resolutionMethod, "damage");
    assert.equal(hexDmgCfg.saveSuccess, "none");
  });

  it("distinguishes Legacy vs 2024 spell quirks while preserving parenthetical fallback", () => {
    const quirksJson = JSON.parse(fs.readFileSync(new URL("../data/spell-quirks.json", import.meta.url), "utf8"));
    setSpellQuirks(quirksJson, false);

    const modernRos = buildSpellConfigFromItem({
      id: "sp-ros-2024",
      name: "Ray of Sickness",
      type: "spell",
      system: { level: 1 }
    }, {});
    assert.equal(modernRos.riders.length, 1);
    assert.equal(modernRos.riders[0].kind, "effect");

    const legacyRos = buildSpellConfigFromItem({
      id: "sp-ros-2014",
      name: "Ray of Sickness (Legacy)",
      type: "spell",
      system: { level: 1 }
    }, {});
    assert.equal(legacyRos.riders.length, 1);
    assert.equal(legacyRos.riders[0].kind, "save");
    assert.equal(legacyRos.riders[0].saveAbility, "con");

    const legacyHex = buildSpellConfigFromItem({
      id: "sp-hex-legacy",
      name: "Hex (Legacy)",
      type: "spell",
      system: { level: 1, duration: { value: 1, units: "hour" } }
    }, {});
    assert.equal(applySpellUpcastToConfig(legacyHex, 5).cfg.effectiveDuration, "24 hours");

    const ensnaringStrike = buildSpellConfigFromItem({
      id: "sp-ensnaring-strike",
      name: "Ensnaring Strike",
      type: "spell",
      system: {
        level: 1,
        activities: new Map([
          ["save1", {
            type: "save",
            save: { ability: new Set(["str"]) },
            damage: { parts: [{ number: 1, denomination: 6, types: new Set(["piercing"]) }] }
          }]
        ])
      }
    }, {});
    assert.equal(ensnaringStrike.resolutionMethod, "other");
    assert.equal(ensnaringStrike.category, "utility");

    const searingSmite = buildSpellConfigFromItem({
      id: "sp-searing-smite",
      name: "Searing Smite",
      type: "spell",
      system: {
        level: 1,
        activities: new Map([
          ["dmg1", {
            type: "damage",
            damage: { parts: [{ number: 1, denomination: 6, types: new Set(["fire"]) }] }
          }],
          ["save1", {
            type: "save",
            save: { ability: new Set(["con"]) },
            damage: { parts: [{ number: 1, denomination: 6, types: new Set(["fire"]) }] }
          }]
        ])
      }
    }, {});
    assert.equal(searingSmite.resolutionMethod, "damage");
    assert.equal(searingSmite.damageDiceCount, 1);
    assert.equal(searingSmite.damageDieSize, "d6");
    assert.equal(searingSmite.damageType, "fire");
  });

  it("buildSpellRidersHtml renders uncovered spell conditions without duplicating explicit riders", () => {
    const colorSprayHtml = buildSpellRidersHtml({
      spellName: "Color Spray",
      resolutionMethod: "save",
      conditions: ["blinded"],
      riders: []
    }, 15, 0, "act1");
    assert.ok(colorSprayHtml.includes("<strong>On Fail:</strong> Applies Blinded"));

    const rayHtml = buildSpellRidersHtml({
      spellName: "Ray of Sickness",
      resolutionMethod: "attack",
      conditions: ["poisoned"],
      riders: [{ trigger: "on_hit", kind: "effect", effectSummary: "Target is Poisoned", conditions: ["poisoned"] }]
    }, 15, 10, "act1");
    assert.ok(rayHtml.includes("Target is Poisoned (Poisoned)"));
    assert.ok(!rayHtml.includes("Applies Poisoned"));

    assert.equal(buildSpellRidersHtml({ spellName: "Fireball", resolutionMethod: "save", conditions: [], riders: [] }, 15, 28, "act1"), "");

    const slowHtml = buildSpellRidersHtml({
      spellName: "Slow",
      resolutionMethod: "save",
      conditions: [],
      riders: [],
      effectSummary: "-2 AC/DEX saves, halved speed, no reactions"
    }, 15, 0, "act1");
    assert.ok(slowHtml.includes("<strong>On Fail:</strong> -2 AC/DEX saves, halved speed, no reactions"));
  });

  it("buildSpellRiderEditorHtml and parseSpellRiderEditorInputs round-trip spell riders and conditions", () => {
    const html = buildSpellRiderEditorHtml({
      riders: [{ trigger: "on_hit", kind: "save", saveAbility: "con", formula: "2d6", damageType: "poison", conditions: ["poisoned"] }],
      conditions: ["poisoned"],
      effectSummary: "Poisoned on failed save"
    });
    assert.ok(html.includes('name="riderKind"'));
    assert.ok(html.includes('value="2d6"'));
    assert.ok(html.includes('value="poisoned"'));

    const parsed = parseSpellRiderEditorInputs((name) => ({
      riderKind: "save",
      riderTrigger: "on_fail",
      riderSaveAbility: "dex",
      riderFormula: "2d6",
      riderDamageType: "cold",
      riderEffectSummary: "AoE burst",
      spellConditions: "blinded, prone",
      spellEffectSummary: "Fallback text"
    }[name]));
    assert.deepEqual(parsed.riders, [{
      trigger: "on_fail",
      kind: "save",
      saveAbility: "dex",
      formula: "2d6",
      damageType: "cold",
      effectSummary: "AoE burst",
      conditions: ["blinded", "prone"]
    }]);
    assert.deepEqual(parsed.conditions, ["blinded", "prone"]);
    assert.equal(parsed.effectSummary, "Fallback text");

    const cleared = parseSpellRiderEditorInputs((name) => ({
      riderKind: "",
      spellConditions: "blinded",
      spellEffectSummary: ""
    }[name]));
    assert.deepEqual(cleared.riders, []);
    assert.deepEqual(cleared.conditions, ["blinded"]);
  });
});
