import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  captureSpellInspectorDraft,
  applySpellInspectorDraft
} from "../modules/custom-rolls.js";

function createMockContainer(elements = {}) {
  return {
    querySelector(selector) {
      if (selector === "#deductChargeToggle") return elements["#deductChargeToggle"] ?? null;
      if (selector === ".deduct-charge-toggle") return elements[".deduct-charge-toggle"] ?? elements["#deductChargeToggle"] ?? null;
      return elements[selector] ?? null;
    }
  };
}

describe("Spell Inspector Draft Persistence", () => {
  it("returns null when no spell slot/charge inputs are rendered", () => {
    const container = createMockContainer({});
    assert.equal(captureSpellInspectorDraft(container), null);
  });

  it("captures and restores cast level and slot toggle while ignoring extra atk/dmg modifiers", () => {
    const source = createMockContainer({
      "#castLevelSelect": { tagName: "SELECT", value: "4", options: [{ value: "3" }, { value: "4" }, { value: "5" }] },
      "#deductSlotToggle": { checked: true, disabled: false },
      "#spell-extra-atk": { value: "+1d4" },
      "#spell-extra-dmg": { value: "+2" }
    });

    const draft = captureSpellInspectorDraft(source);
    assert.deepEqual(draft, {
      castLevel: "4",
      deductSlot: true,
      deductChargeSourceId: null,
      deductCharge: null,
      deductChargeCost: null
    });

    const targetEls = {
      "#castLevelSelect": { tagName: "SELECT", value: "3", options: [{ value: "3" }, { value: "4" }, { value: "5" }] },
      "#deductSlotToggle": { checked: false, disabled: false },
      "#spell-extra-atk": { value: "" },
      "#spell-extra-dmg": { value: "" }
    };
    applySpellInspectorDraft(createMockContainer(targetEls), draft);

    assert.equal(targetEls["#castLevelSelect"].value, "4");
    assert.equal(targetEls["#deductSlotToggle"].checked, true);
    assert.equal(targetEls["#spell-extra-atk"].value, "");
    assert.equal(targetEls["#spell-extra-dmg"].value, "");
  });

  it("does not re-check deductSlotToggle when it is disabled (e.g. DDB slot lock)", () => {
    const targetEls = {
      "#castLevelSelect": { tagName: "SELECT", value: "3", options: [{ value: "3" }, { value: "4" }] },
      "#deductSlotToggle": { checked: false, disabled: true }
    };

    applySpellInspectorDraft(createMockContainer(targetEls), {
      castLevel: "4",
      deductSlot: true
    });

    assert.equal(targetEls["#castLevelSelect"].value, "4");
    assert.equal(targetEls["#deductSlotToggle"].checked, false);
  });

  it("restores selected charge source, syncs disabled state when exhausted, and enforces mutual exclusion", () => {
    const optWand = { value: "wand1", dataset: { cur: "5", max: "7", cost: "1" } };
    const optStaff = { value: "staff1", dataset: { cur: "0", max: "10", cost: "2" } };

    const toggleEl = {
      checked: false,
      disabled: false,
      style: {},
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; }
    };
    const costEl = { value: "1", max: "7", disabled: false };
    const rowEl = { style: { opacity: "1" } };
    const slotEl = { checked: true, disabled: false };

    const targetEls = {
      "#castLevelSelect": { tagName: "SELECT", value: "1", options: [{ value: "1" }, { value: "2" }] },
      "#deductSlotToggle": slotEl,
      "#deductChargeSourceSelect": { value: "wand1", options: [optWand, optStaff] },
      "#deductChargeToggle": toggleEl,
      "#deductChargeCostInput": costEl,
      "#charge-deduct-row": rowEl
    };

    // Case 1: Restore wand1 with charge checked & cost 2 -> unchecks deductSlotToggle
    applySpellInspectorDraft(createMockContainer(targetEls), {
      castLevel: "2",
      deductSlot: true,
      deductChargeSourceId: "wand1",
      deductCharge: true,
      deductChargeCost: "2"
    });

    assert.equal(targetEls["#deductChargeSourceSelect"].value, "wand1");
    assert.equal(toggleEl.disabled, false);
    assert.equal(toggleEl.checked, true);
    assert.equal(costEl.value, "2");
    assert.equal(slotEl.checked, false);

    // Case 2: Switch to exhausted staff1 -> disables charge toggle and keeps it unchecked
    applySpellInspectorDraft(createMockContainer(targetEls), {
      castLevel: "2",
      deductSlot: true,
      deductChargeSourceId: "staff1",
      deductCharge: true,
      deductChargeCost: "2"
    });

    assert.equal(targetEls["#deductChargeSourceSelect"].value, "staff1");
    assert.equal(toggleEl.disabled, true);
    assert.equal(toggleEl.checked, false);
    assert.equal(costEl.disabled, true);
    assert.equal(rowEl.style.opacity, "0.5");
    assert.equal(slotEl.checked, true);
  });
});
