import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  applySpellBuffOnActor,
  buildSpellBuffButtonHtml,
  clearLongRestSpellBuffs,
  clearTurnStartSpellBuffs,
  getSpellBuffConfig,
  toggleSpellBuffOnActor,
  validateSpellBuffTarget
} from "../modules/spell-buffs.js";
import { shouldAutoTargetHostile } from "../modules/socket-handlers.js";
import { buildDdbCustomChatCardHtml } from "../modules/ddb-listener.js";

describe("spell-buffs: Mage Armor", () => {
  it("looks up Mage Armor by name, parenthetical variant, or key", () => {
    const cfg1 = getSpellBuffConfig("Mage Armor");
    const cfg2 = getSpellBuffConfig("mage armor (2024)");
    const cfg3 = getSpellBuffConfig("mage-armor");
    assert.ok(cfg1);
    assert.equal(cfg1.key, "mage-armor");
    assert.equal(cfg2?.key, "mage-armor");
    assert.equal(cfg3?.key, "mage-armor");
    assert.equal(getSpellBuffConfig("Fireball"), null);
  });

  it("allows unarmored actors and actors using only a shield", () => {
    const wizard = {
      name: "Gale",
      system: { attributes: { ac: { calc: "default" } } },
      items: [
        { name: "Shield", type: "equipment", system: { equipped: true, type: { value: "shield" } } },
        { name: "Leather Armor", type: "equipment", system: { equipped: false, type: { value: "light" } } }
      ],
      effects: []
    };
    const res = validateSpellBuffTarget(wizard, "Mage Armor");
    assert.equal(res.valid, true);
    assert.equal(res.alreadyActive, false);
  });

  it("blocks actors wearing light, medium, or heavy armor (including Set values)", () => {
    const fighter = {
      name: "Lae'zel",
      system: { attributes: { ac: { calc: "default" } } },
      items: [
        { name: "Half Plate", type: "equipment", system: { equipped: true, type: { value: new Set(["medium"]) } } }
      ],
      effects: []
    };
    const res = validateSpellBuffTarget(fighter, "Mage Armor");
    assert.equal(res.valid, false);
    assert.match(res.reason, /wearing armor/i);
  });

  it("blocks Barbarian/Monk Unarmored Defense via ac.calc or feat", () => {
    const barb = {
      name: "Karlach",
      system: { attributes: { ac: { calc: "unarmoredBarb" } } },
      items: [],
      effects: []
    };
    assert.equal(validateSpellBuffTarget(barb, "Mage Armor").valid, false);

    const monk = {
      name: "Shadow",
      system: { attributes: { ac: { calc: "default" } } },
      items: [{ name: "Unarmored Defense", type: "feat" }],
      effects: []
    };
    const monkRes = validateSpellBuffTarget(monk, "Mage Armor");
    assert.equal(monkRes.valid, false);
    assert.match(monkRes.reason, /Unarmored Defense/i);
  });

  it("toggles Mage Armor Active Effect on and off", async () => {
    const created = [];
    let deleted = false;
    const actor = {
      name: "Gale",
      uuid: "Actor.123",
      system: { attributes: { ac: { calc: "default" } } },
      items: [],
      effects: [],
      async createEmbeddedDocuments(_type, docs) {
        for (const d of docs) {
          const eff = {
            ...d,
            id: "eff1",
            async delete() {
              deleted = true;
              actor.effects = [];
            }
          };
          actor.effects.push(eff);
          created.push(eff);
        }
        return created;
      }
    };

    const applied = await toggleSpellBuffOnActor(actor, "Mage Armor");
    assert.equal(applied.action, "applied");
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].duration, {});
    assert.equal(created[0].changes[0].key, "system.attributes.ac.calc");
    assert.equal(created[0].changes[0].value, "mage");

    const removed = await toggleSpellBuffOnActor(actor, "Mage Armor");
    assert.equal(removed.action, "removed");
    assert.equal(deleted, true);
  });

  it("clears spell card buffs on long rest while preserving unrelated effects", async () => {
    const deletedIds = [];
    const actor = {
      name: "Gale",
      effects: [
        { id: "buff1", name: "Mage Armor", flags: { cheapdice: { spellBuffKey: "mage-armor", expiresOnLongRest: true } } },
        { id: "other1", name: "Bless", flags: {} }
      ],
      async deleteEmbeddedDocuments(_type, ids) {
        deletedIds.push(...ids);
        actor.effects = actor.effects.filter((e) => !ids.includes(e.id));
      }
    };
    const removed = await clearLongRestSpellBuffs(actor);
    assert.deepEqual(removed, ["Mage Armor"]);
    assert.deepEqual(deletedIds, ["buff1"]);
    assert.equal(actor.effects.length, 1);
    assert.equal(actor.effects[0].id, "other1");
  });

  it("disables hostile auto-targeting for Mage Armor and utility buff spells", () => {
    assert.equal(shouldAutoTargetHostile({ spellName: "Mage Armor", resolutionMethod: "other" }), false);
    assert.equal(shouldAutoTargetHostile({ spellName: "Mage Armor" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "other" }), false);
  });

  it("builds interactive button HTML and DDB fallback spell card with Mage Armor button", () => {
    const btnHtml = buildSpellBuffButtonHtml("Mage Armor", { casterActorId: "a1", itemId: "i1" });
    assert.match(btnHtml, /cheapdice-spell-buff-btn/);
    assert.match(btnHtml, /data-buff-key="mage-armor"/);

    const ddbCard = buildDdbCustomChatCardHtml(
      {
        rollType: "spell",
        actionName: "Mage Armor",
        characterName: "Gale",
        formula: "",
        resultText: "",
        total: 0
      },
      { id: "a1", name: "Gale" }
    );
    assert.match(ddbCard, /Mage Armor/);
    assert.match(ddbCard, /cheapdice-spell-buff-btn/);
  });
});

describe("spell-buffs: Shield", () => {
  it("looks up Shield by name, parenthetical variant, or key", () => {
    const cfg1 = getSpellBuffConfig("Shield");
    const cfg2 = getSpellBuffConfig("shield (2024)");
    const cfg3 = getSpellBuffConfig("shield");
    assert.ok(cfg1);
    assert.equal(cfg1.key, "shield");
    assert.equal(cfg1.autoApplyOnCast, true);
    assert.equal(cfg1.expiresOnTurnStart, true);
    assert.equal(cfg1.selfOnly, true);
    assert.equal(cfg2?.key, "shield");
    assert.equal(cfg3?.key, "shield");
  });

  it("applies +5 AC Active Effect idempotently and allows manual toggle removal", async () => {
    const created = [];
    let deleted = false;
    const actor = {
      name: "Gale",
      uuid: "Actor.123",
      system: { attributes: { ac: { calc: "default" } } },
      items: [],
      effects: [],
      async createEmbeddedDocuments(_type, docs) {
        for (const d of docs) {
          const eff = {
            ...d,
            id: "shield1",
            async delete() {
              deleted = true;
              actor.effects = [];
            }
          };
          actor.effects.push(eff);
          created.push(eff);
        }
        return created;
      }
    };

    const first = await applySpellBuffOnActor(actor, "Shield");
    assert.equal(first.action, "applied");
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].duration, { rounds: 1 });
    assert.equal(created[0].changes[0].key, "system.attributes.ac.bonus");
    assert.equal(created[0].changes[0].mode, 2);
    assert.equal(created[0].changes[0].value, "+5");
    assert.equal(created[0].flags.cheapdice.expiresOnTurnStart, true);

    const second = await applySpellBuffOnActor(actor, "Shield");
    assert.equal(second.action, "already-active");
    assert.equal(created.length, 1);

    const toggledOff = await toggleSpellBuffOnActor(actor, "Shield");
    assert.equal(toggledOff.action, "removed");
    assert.equal(deleted, true);
  });

  it("clears Shield on turn start while preserving Mage Armor and unrelated effects", async () => {
    const deletedIds = [];
    const actor = {
      name: "Gale",
      effects: [
        { id: "shield1", name: "Shield", flags: { cheapdice: { spellBuffKey: "shield", expiresOnTurnStart: true, expiresOnLongRest: true } } },
        { id: "mage1", name: "Mage Armor", flags: { cheapdice: { spellBuffKey: "mage-armor", expiresOnTurnStart: false, expiresOnLongRest: true } } },
        { id: "other1", name: "Bless", flags: {} }
      ],
      async deleteEmbeddedDocuments(_type, ids) {
        deletedIds.push(...ids);
        actor.effects = actor.effects.filter((e) => !ids.includes(e.id));
      }
    };

    const removed = await clearTurnStartSpellBuffs(actor);
    assert.deepEqual(removed, ["Shield"]);
    assert.deepEqual(deletedIds, ["shield1"]);
    assert.deepEqual(actor.effects.map((e) => e.id), ["mage1", "other1"]);
  });

  it("disables hostile auto-targeting and builds DDB fallback card for Shield", () => {
    assert.equal(shouldAutoTargetHostile({ spellName: "Shield", resolutionMethod: "other" }), false);
    assert.equal(shouldAutoTargetHostile({ spellName: "Shield" }), false);

    const ddbCard = buildDdbCustomChatCardHtml(
      {
        rollType: "spell",
        actionName: "Shield",
        characterName: "Gale",
        formula: "",
        resultText: "",
        total: 0
      },
      { id: "a1", name: "Gale" }
    );
    assert.match(ddbCard, /Shield/);
    assert.match(ddbCard, /cheapdice-spell-buff-btn/);
    assert.match(ddbCard, /data-buff-key="shield"/);
  });

  it("blocks cross-caster Mage Armor/Shield clicks while allowing Mage Armor + Shield to stack", async () => {
    const actor = {
      id: "p1",
      name: "Player 1",
      uuid: "Actor.p1",
      system: { attributes: { ac: { calc: "default" } } },
      items: [],
      effects: [],
      async createEmbeddedDocuments(_type, docs) {
        for (const d of docs) {
          const eff = {
            ...d,
            id: `eff_${actor.effects.length + 1}`,
            async delete() {
              actor.effects = actor.effects.filter((e) => e !== eff);
            }
          };
          actor.effects.push(eff);
        }
        return actor.effects;
      }
    };

    const mageApplied = await toggleSpellBuffOnActor(actor, "Mage Armor", { casterActorId: "p1" });
    assert.equal(mageApplied.action, "applied");

    // Another player's Mage Armor card cannot stack or toggle off Player 1's active Mage Armor
    const crossCasterMage = await toggleSpellBuffOnActor(actor, "Mage Armor", { casterActorId: "p2" });
    assert.equal(crossCasterMage.action, "blocked");
    assert.match(crossCasterMage.summary, /already benefits from Mage Armor/i);
    assert.equal(actor.effects.length, 1);

    // Shield legally stacks alongside Mage Armor
    const shieldApplied = await applySpellBuffOnActor(actor, "Shield", { casterActorId: "p1" });
    assert.equal(shieldApplied.action, "applied");
    assert.equal(actor.effects.length, 2);

    // Another caster cannot overwrite or toggle Player 1's active Shield
    const crossCasterShield = await toggleSpellBuffOnActor(actor, "Shield", { casterActorId: "p2" });
    assert.equal(crossCasterShield.action, "blocked");
    assert.equal(actor.effects.length, 2);

    // Player 1's own Mage Armor card can still toggle it off
    const selfRemoved = await toggleSpellBuffOnActor(actor, "Mage Armor", { casterActorId: "p1" });
    assert.equal(selfRemoved.action, "removed");
    assert.equal(actor.effects.length, 1);
    assert.equal(actor.effects[0].name, "Shield");
  });
});

describe("spell-buffs: Shield of Faith", () => {
  it("looks up Shield of Faith, applies +2 AC with 600s duration, and blocks cross-caster toggle", async () => {
    const cfg = getSpellBuffConfig("Shield of Faith (2024)");
    assert.ok(cfg);
    assert.equal(cfg.key, "shield-of-faith");

    const actor = {
      id: "paladin1",
      name: "Minthara",
      uuid: "Actor.paladin1",
      system: { attributes: { ac: { calc: "default" } } },
      items: [
        { name: "Plate", type: "equipment", system: { equipped: true, type: { value: "heavy" } } }
      ],
      effects: [],
      async createEmbeddedDocuments(_type, docs) {
        for (const d of docs) {
          const eff = {
            ...d,
            id: `eff_${actor.effects.length + 1}`,
            async delete() {
              actor.effects = actor.effects.filter((e) => e !== eff);
            }
          };
          actor.effects.push(eff);
        }
        return actor.effects;
      }
    };

    const applied = await toggleSpellBuffOnActor(actor, "Shield of Faith", { casterActorId: "cleric1" });
    assert.equal(applied.action, "applied");
    assert.equal(actor.effects.length, 1);
    assert.deepEqual(actor.effects[0].duration, { seconds: 600 });
    assert.equal(actor.effects[0].changes[0].key, "system.attributes.ac.bonus");
    assert.equal(actor.effects[0].changes[0].value, "+2");

    const blocked = await toggleSpellBuffOnActor(actor, "Shield of Faith", { casterActorId: "cleric2" });
    assert.equal(blocked.action, "blocked");
    assert.equal(actor.effects.length, 1);

    const removed = await toggleSpellBuffOnActor(actor, "Shield of Faith", { casterActorId: "cleric1" });
    assert.equal(removed.action, "removed");
    assert.equal(actor.effects.length, 0);
  });
});
