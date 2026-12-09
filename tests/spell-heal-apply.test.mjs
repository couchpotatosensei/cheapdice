import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  shouldAutoTargetHostile,
  computeHpApplication,
  buildHealApplyButtonHtml
} from "../modules/socket-handlers.js";

describe("Spell Healing / Temp HP / Max HP Auto-Target & Toggle Apply", () => {
  it("shouldAutoTargetHostile disables auto-targeting for heal, temp_hp, max_hp, self, and point spells", () => {
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "heal" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "temp_hp" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "max_hp" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "attack", damageType: "healing" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "attack", selectedDamageType: "temphp" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "other", targetType: "self" }), false);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "save", targetType: "point" }), false);

    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "attack", damageType: "fire", targetType: "creature" }), true);
    assert.equal(shouldAutoTargetHostile({ resolutionMethod: "save", damageType: "necrotic" }), true);
    assert.equal(shouldAutoTargetHostile({}), true);
  });

  it("computeHpApplication applies and unapplies healing capped at effectiveMax", () => {
    const hp = { value: 18, max: 20, temp: 0, tempmax: 5 };
    const applied = computeHpApplication(hp, "heal", 10);
    assert.equal(applied.action, "apply");
    assert.equal(applied.updates["system.attributes.hp.value"], 25);
    assert.equal(applied.nextRecord.deltaValue, 7);

    const hpAfter = { ...hp, value: 25 };
    const unapplied = computeHpApplication(hpAfter, "heal", 10, applied.nextRecord);
    assert.equal(unapplied.action, "unapply");
    assert.equal(unapplied.updates["system.attributes.hp.value"], 18);
    assert.equal(unapplied.nextRecord, null);

    const atFull = computeHpApplication(hpAfter, "heal", 10);
    assert.deepEqual(atFull.updates, {});
    assert.equal(atFull.nextRecord, null);
    assert.match(atFull.summary, /already at full HP/);
  });

  it("computeHpApplication applies Temp HP only when higher and restores previous Temp HP on unapply", () => {
    const hp = { value: 20, max: 20, temp: 3, tempmax: 0 };
    const applied = computeHpApplication(hp, "temp_hp", 8);
    assert.equal(applied.updates["system.attributes.hp.temp"], 8);
    assert.equal(applied.nextRecord.appliedTemp, true);
    assert.equal(applied.nextRecord.prevTemp, 3);

    const unapplied = computeHpApplication({ ...hp, temp: 8 }, "temp_hp", 8, applied.nextRecord);
    assert.equal(unapplied.updates["system.attributes.hp.temp"], 3);

    const lowerAttempt = computeHpApplication({ ...hp, temp: 12 }, "temp_hp", 8);
    assert.deepEqual(lowerAttempt.updates, {});
    assert.equal(lowerAttempt.nextRecord, null);
    assert.match(lowerAttempt.summary, /already has 12 Temp HP/);
  });

  it("computeHpApplication applies and unapplies Max HP + Current HP increase (e.g. Aid)", () => {
    const hp = { value: 22, max: 25, temp: 0, tempmax: 0 };
    const applied = computeHpApplication(hp, "max_hp", 5);
    assert.equal(applied.updates["system.attributes.hp.tempmax"], 5);
    assert.equal(applied.updates["system.attributes.hp.value"], 27);
    assert.deepEqual(applied.nextRecord, { mode: "max_hp", deltaValue: 5, deltaTempMax: 5 });

    const hpAfter = { value: 27, max: 25, temp: 0, tempmax: 5 };
    const unapplied = computeHpApplication(hpAfter, "max_hp", 5, applied.nextRecord);
    assert.equal(unapplied.updates["system.attributes.hp.tempmax"], 0);
    assert.equal(unapplied.updates["system.attributes.hp.value"], 22);
    assert.equal(unapplied.nextRecord, null);
  });

  it("buildHealApplyButtonHtml renders toggle button markup for heal, temp_hp, and max_hp", () => {
    const healHtml = buildHealApplyButtonHtml("heal", 11, "Cure Wounds", { casterActorId: "caster-1", itemId: "item-cw" });
    assert.match(healHtml, /cheapdice-spell-apply-hp-btn/);
    assert.match(healHtml, /data-apply-mode="heal"/);
    assert.match(healHtml, /data-amount="11"/);
    assert.match(healHtml, /data-caster-actor-id="caster-1"/);
    assert.match(healHtml, /data-item-id="item-cw"/);
    assert.match(healHtml, /Apply Healing \(\+11 HP\)/);

    const tempHtml = buildHealApplyButtonHtml("temp_hp", 7, "False Life");
    assert.match(tempHtml, /data-apply-mode="temp_hp"/);
    assert.match(tempHtml, /Apply Temp HP \(\+7\)/);

    const aidHtml = buildHealApplyButtonHtml("max_hp", 10, "Aid");
    assert.match(aidHtml, /data-apply-mode="max_hp"/);
    assert.match(aidHtml, /Apply Max & Current HP \(\+10\)/);
  });
});
