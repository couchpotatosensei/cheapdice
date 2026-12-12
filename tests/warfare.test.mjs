import test from "node:test";
import assert from "node:assert/strict";
import { MODULE_ID, FLAGS } from "../src/constants.js";
import {
  WARFARE_SIZES,
  normalizeWarfareDetails,
  calculateWarfareStats,
  getComponentCategory,
  getReplacedItemIdsForDrop,
  canUserModifyWarfare,
  getWarfareSheetPermissions,
  getCompendiumFolderName,
  planCompendiumFolderSync,
  isWarfareEnabled
} from "../modules/warfare.js";

function makeComponent(id, name, category, modifiers = {}, type = "feat") {
  return {
    id,
    name,
    type,
    flags: {
      [MODULE_ID]: {
        [FLAGS.WARFARE_COMPONENT]: {
          category,
          modifiers
        }
      }
    },
    system: { description: { value: `<p>${name}</p>` } }
  };
}

test("calculateWarfareStats sums component modifiers and scales cost by size", () => {
  const items = [
    makeComponent("a1", "Dwarf", "ancestry", { atk: 3, def: 1, pow: 1, tou: 2, mor: 2, com: 0, cost: 60 }),
    makeComponent("e1", "Veteran", "experience", { atk: 1, tou: 1, mor: 3, com: 1, cost: 120 }),
    makeComponent("q1", "Heavy Equipment", "equipment", { def: 4, pow: 4, cost: 100 }),
    makeComponent("u1", "Infantry", "unitType", { def: 1, tou: 1, cost: 40 }),
    makeComponent("t1", "Stalwart", "trait", { tou: 1, mor: 1, cost: 30 })
  ];

  const calc = calculateWarfareStats({
    items,
    size: "1d8",
    overrides: {},
    hp: { value: 4, max: 8 }
  });

  assert.equal(calc.stats.atk.value, 4);
  assert.equal(calc.stats.atk.display, "+4");
  assert.equal(calc.stats.def.value, 16);
  assert.equal(calc.stats.pow.value, 5);
  assert.equal(calc.stats.tou.value, 15);
  assert.equal(calc.stats.mor.value, 6);
  assert.equal(calc.stats.com.value, 1);

  assert.equal(calc.slots.ancestry.name, "Dwarf");
  assert.equal(calc.slots.experience.name, "Veteran");
  assert.equal(calc.slots.equipment.name, "Heavy Equipment");
  assert.equal(calc.slots.unitType.name, "Infantry");
  assert.equal(calc.traits.length, 1);
  assert.equal(calc.traits[0].name, "Stalwart");

  // 350 * 1.33 = 465.5 -> 466
  assert.equal(calc.cost, 466);
  assert.equal(calc.maxCasualties, 8);
  assert.equal(calc.currentCasualties, 4);
  assert.equal(calc.isDiminished, true);
  assert.equal(calc.isBroken, false);
});

test("calculateWarfareStats marks manual overrides with breakdown tooltip", () => {
  const items = [
    makeComponent("a1", "Human", "ancestry", { atk: 2, mor: 1 })
  ];

  const calc = calculateWarfareStats({
    items,
    size: "1d6",
    overrides: { atk: 5, def: "" },
    hp: { value: 0, max: 6 }
  });

  assert.equal(calc.stats.atk.calculated, 2);
  assert.equal(calc.stats.atk.value, 5);
  assert.equal(calc.stats.atk.display, "+5");
  assert.equal(calc.stats.atk.isOverridden, true);
  assert.equal(calc.stats.atk.tooltip, "Calculated: +2 | Manual Override: +5");

  assert.equal(calc.stats.def.isOverridden, false);
  assert.equal(calc.isBroken, true);
  assert.equal(calc.isDiminished, false);
});

test("getReplacedItemIdsForDrop enforces single-slot replacement and keeps traits multi-slot", () => {
  const existing = [
    makeComponent("a1", "Human", "ancestry"),
    makeComponent("e1", "Regular", "experience"),
    makeComponent("t1", "Stalwart", "trait")
  ];

  const newAncestry = makeComponent("a2", "Elf", "ancestry");
  assert.deepEqual(getReplacedItemIdsForDrop(existing, newAncestry), ["a1"]);

  const newTrait = makeComponent("t2", "Courageous", "trait");
  assert.deepEqual(getReplacedItemIdsForDrop(existing, newTrait), []);
});

test("getComponentCategory falls back to trait for standard 5e feats", () => {
  assert.equal(getComponentCategory({ id: "f1", type: "feat", name: "Action Surge" }), "trait");
  assert.equal(getComponentCategory({ id: "w1", type: "weapon", name: "Longsword" }), null);
});

test("canUserModifyWarfare separates Owner vs GM permissions and respects lock", () => {
  const gm = { isGM: true };
  const owner = { isGM: false };
  const unlockedActor = { isOwner: true, flags: { [MODULE_ID]: { [FLAGS.WARFARE]: { locked: false } } } };
  const lockedActor = { isOwner: true, flags: { [MODULE_ID]: { [FLAGS.WARFARE]: { locked: true } } } };
  const nonOwnerActor = { isOwner: false, flags: { [MODULE_ID]: { [FLAGS.WARFARE]: { locked: false } } } };

  // Owners can roll, drop, remove, and step casualties when unlocked
  assert.equal(canUserModifyWarfare(owner, unlockedActor, "drop"), true);
  assert.equal(canUserModifyWarfare(owner, unlockedActor, "casualty"), true);
  assert.equal(canUserModifyWarfare(owner, unlockedActor, "roll"), true);

  // Only GM can override stats or lock/unlock
  assert.equal(canUserModifyWarfare(owner, unlockedActor, "override"), false);
  assert.equal(canUserModifyWarfare(owner, unlockedActor, "lock"), false);
  assert.equal(canUserModifyWarfare(gm, unlockedActor, "override"), true);
  assert.equal(canUserModifyWarfare(gm, unlockedActor, "lock"), true);

  // Locked actor blocks Owner edits (except rolling), but GM can still edit
  assert.equal(canUserModifyWarfare(owner, lockedActor, "drop"), false);
  assert.equal(canUserModifyWarfare(owner, lockedActor, "casualty"), false);
  assert.equal(canUserModifyWarfare(owner, lockedActor, "roll"), true);
  assert.equal(canUserModifyWarfare(gm, lockedActor, "drop"), true);

  // Non-owner cannot modify or roll
  assert.equal(canUserModifyWarfare(owner, nonOwnerActor, "drop"), false);
  assert.equal(canUserModifyWarfare(owner, nonOwnerActor, "roll"), false);
});

test("getCompendiumFolderName maps all warfare categories to folder names", () => {
  assert.equal(getCompendiumFolderName("ancestry"), "Ancestry");
  assert.equal(getCompendiumFolderName("experience"), "Experience");
  assert.equal(getCompendiumFolderName("equipment"), "Equipment");
  assert.equal(getCompendiumFolderName("unitType"), "Unit Type");
  assert.equal(getCompendiumFolderName("trait"), "Traits");
  assert.equal(getCompendiumFolderName("unknown"), null);
});

test("planCompendiumFolderSync identifies missing folders and missing starter items", () => {
  const existingFolders = [{ id: "fld1", name: "Ancestry" }];
  const existingItems = [{ id: "itm1", name: "Human" }];
  const starterComponents = [
    { name: "Human", category: "ancestry" },
    { name: "Dwarf", category: "ancestry" },
    { name: "Regular", category: "experience" }
  ];

  const plan = planCompendiumFolderSync({ existingFolders, existingItems, starterComponents });
  assert.equal(plan.folderByName.get("Ancestry"), "fld1");
  assert.deepEqual(
    plan.foldersToCreate.map((f) => f.name),
    ["Experience", "Equipment", "Unit Type", "Traits"]
  );
  assert.deepEqual(
    plan.itemsToCreate.map((i) => i.name),
    ["Dwarf", "Regular"]
  );
});

test("getWarfareSheetPermissions hides manual inputs in default Play Mode while allowing item drops", () => {
  const gm = { isGM: true };
  const owner = { isGM: false };
  const unlockedActor = { isOwner: true, flags: { [MODULE_ID]: { [FLAGS.WARFARE]: { locked: false } } } };
  const lockedActor = { isOwner: true, flags: { [MODULE_ID]: { [FLAGS.WARFARE]: { locked: true } } } };

  // Default Play Mode (isEditMode: false) for Owner: no manual inputs, but can drop & roll
  const ownerPlay = getWarfareSheetPermissions({ user: owner, actor: unlockedActor, isEditMode: false });
  assert.equal(ownerPlay.isEditMode, false);
  assert.equal(ownerPlay.canDropItems, true);
  assert.equal(ownerPlay.canRoll, true);
  assert.equal(ownerPlay.showFieldInputs, false);
  assert.equal(ownerPlay.showRemoveButtons, false);
  assert.equal(ownerPlay.showGmOverrides, false);

  // Edit Mode (isEditMode: true) for Owner: shows field inputs & remove buttons, still no GM overrides
  const ownerEdit = getWarfareSheetPermissions({ user: owner, actor: unlockedActor, isEditMode: true });
  assert.equal(ownerEdit.isEditMode, true);
  assert.equal(ownerEdit.showFieldInputs, true);
  assert.equal(ownerEdit.showRemoveButtons, true);
  assert.equal(ownerEdit.showGmOverrides, false);

  // Edit Mode for GM: shows GM overrides as well
  const gmEdit = getWarfareSheetPermissions({ user: gm, actor: unlockedActor, isEditMode: true });
  assert.equal(gmEdit.isEditMode, true);
  assert.equal(gmEdit.showGmOverrides, true);

  // Locked actor forces Owner out of Edit Mode and blocks drops
  const ownerLocked = getWarfareSheetPermissions({ user: owner, actor: lockedActor, isEditMode: true });
  assert.equal(ownerLocked.isEditMode, false);
  assert.equal(ownerLocked.canDropItems, false);
  assert.equal(ownerLocked.showFieldInputs, false);
});

test("WARFARE_SIZES includes 1d4 through 1d12 and excludes 1d20", () => {
  assert.deepEqual(Object.keys(WARFARE_SIZES), ["1d4", "1d6", "1d8", "1d10", "1d12"]);
  assert.equal(WARFARE_SIZES["1d20"], undefined);
});

test("isWarfareEnabled reads SETTINGS.FEATURES.WARFARE safely", () => {
  assert.equal(isWarfareEnabled(null), false);
  assert.equal(isWarfareEnabled({ settings: { get: () => false } }), false);
  assert.equal(isWarfareEnabled({ settings: { get: () => true } }), true);
});

test("normalizeWarfareDetails validates tier and commander", () => {
  assert.deepEqual(normalizeWarfareDetails({}), {
    commander: "",
    tier: "I"
  });

  assert.deepEqual(normalizeWarfareDetails({
    commander: "  Lady Sariel  ",
    tier: "IV"
  }), {
    commander: "Lady Sariel",
    tier: "IV"
  });
});
