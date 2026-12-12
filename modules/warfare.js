// =============================================================================
// CHEAP DICE: WARFARE UNIT CARDS, DRAG-AND-DROP BUILDER & COMPENDIUM SEEDER
// =============================================================================

import { MODULE_ID, FLAGS, SETTINGS } from "../src/constants.js";

export const WARFARE_STATS = Object.freeze(["atk", "def", "pow", "tou", "mor", "com"]);
export const SIGNED_STATS = new Set(["atk", "pow", "mor", "com"]);

export const WARFARE_STAT_LABELS = Object.freeze({
  atk: "ATK",
  def: "DEF",
  pow: "POW",
  tou: "TOU",
  mor: "MOR",
  com: "COM"
});

export const WARFARE_CATEGORIES = Object.freeze({
  ANCESTRY: "ancestry",
  EXPERIENCE: "experience",
  EQUIPMENT: "equipment",
  UNIT_TYPE: "unitType",
  TRAIT: "trait"
});

export const WARFARE_CATEGORY_LABELS = Object.freeze({
  ancestry: "Ancestry",
  experience: "Experience",
  equipment: "Equipment",
  unitType: "Unit Type",
  trait: "Trait"
});

export const SINGLE_SLOT_CATEGORIES = new Set([
  WARFARE_CATEGORIES.ANCESTRY,
  WARFARE_CATEGORIES.EXPERIENCE,
  WARFARE_CATEGORIES.EQUIPMENT,
  WARFARE_CATEGORIES.UNIT_TYPE
]);

export const WARFARE_SIZES = Object.freeze({
  "1d4": { label: "1d4", max: 4, costMult: 0.66 },
  "1d6": { label: "1d6", max: 6, costMult: 1.0 },
  "1d8": { label: "1d8", max: 8, costMult: 1.33 },
  "1d10": { label: "1d10", max: 10, costMult: 1.66 },
  "1d12": { label: "1d12", max: 12, costMult: 2.0 }
});

export const WARFARE_TIERS = Object.freeze(["I", "II", "III", "IV", "V"]);

export function normalizeWarfareDetails(warfare = {}) {
  const commander = String(warfare?.commander ?? "").trim();
  const tier = WARFARE_TIERS.includes(warfare?.tier) ? warfare.tier : "I";
  return {
    commander,
    tier
  };
}

export const BASE_WARFARE_STATS = Object.freeze({
  atk: 0,
  def: 10,
  pow: 0,
  tou: 10,
  mor: 0,
  com: 0,
  cost: 0
});

// -----------------------------------------------------------------------------
// Pure Helper Functions (Unit-Testable)
// -----------------------------------------------------------------------------

function readFlag(doc, key) {
  if (!doc) return undefined;
  if (typeof doc.getFlag === "function") {
    return doc.getFlag(MODULE_ID, key);
  }
  return doc.flags?.[MODULE_ID]?.[key];
}

export function formatWarfareStat(stat, value) {
  const num = Number(value) || 0;
  if (SIGNED_STATS.has(stat)) {
    return num >= 0 ? `+${num}` : `${num}`;
  }
  return `${num}`;
}

export function getComponentCategory(item) {
  if (!item) return null;
  const meta = readFlag(item, FLAGS.WARFARE_COMPONENT);
  const raw = meta?.category;
  if (typeof raw === "string" && Object.values(WARFARE_CATEGORIES).includes(raw)) {
    return raw;
  }
  // Allow standard 5e feats to act as droppable unit traits
  if (item.type === "feat") {
    return WARFARE_CATEGORIES.TRAIT;
  }
  return null;
}

export function getComponentModifiers(item) {
  const meta = readFlag(item, FLAGS.WARFARE_COMPONENT);
  const mods = meta?.modifiers ?? {};
  const toNum = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    atk: toNum(mods.atk),
    def: toNum(mods.def),
    pow: toNum(mods.pow),
    tou: toNum(mods.tou),
    mor: toNum(mods.mor),
    com: toNum(mods.com),
    cost: toNum(mods.cost)
  };
}

export function getReplacedItemIdsForDrop(existingItems = [], droppedItem) {
  const category = getComponentCategory(droppedItem);
  if (!category || !SINGLE_SLOT_CATEGORIES.has(category)) return [];
  const droppedId = droppedItem?.id ?? droppedItem?._id ?? null;
  const ids = [];
  for (const item of existingItems) {
    const itemId = item?.id ?? item?._id;
    if (!itemId || itemId === droppedId) continue;
    if (getComponentCategory(item) === category) {
      ids.push(itemId);
    }
  }
  return ids;
}

export function canUserModifyWarfare(user, actor, action) {
  const isGM = Boolean(user?.isGM);
  if (action === "override" || action === "lock") {
    return isGM;
  }
  const warfare = readFlag(actor, FLAGS.WARFARE) ?? {};
  const isLocked = Boolean(warfare.locked);
  const isOwner = Boolean(isGM || actor?.isOwner);
  if (action === "roll") {
    return isOwner;
  }
  if (isLocked && !isGM) {
    return false;
  }
  return isOwner;
}

export function getWarfareSheetPermissions({ user, actor, isEditMode = false } = {}) {
  const isGM = Boolean(user?.isGM);
  const canModify = canUserModifyWarfare(user, actor, "drop");
  const editActive = Boolean(isEditMode && canModify);

  return {
    isGM,
    canModify,
    canToggleEdit: canModify,
    isEditMode: editActive,
    canDropItems: canModify,
    canRoll: canUserModifyWarfare(user, actor, "roll"),
    canStepCasualties: canUserModifyWarfare(user, actor, "casualty"),
    showFieldInputs: editActive,
    showRemoveButtons: editActive,
    showGmOverrides: Boolean(isGM && editActive)
  };
}

export function calculateWarfareStats({ items = [], size = "1d6", overrides = {}, hp = null } = {}) {
  const totals = { ...BASE_WARFARE_STATS };
  const slots = {
    ancestry: null,
    experience: null,
    equipment: null,
    unitType: null
  };
  const traits = [];

  for (const item of items) {
    const category = getComponentCategory(item);
    if (!category) continue;

    const mods = getComponentModifiers(item);
    for (const key of WARFARE_STATS) {
      totals[key] += mods[key];
    }
    totals.cost += mods.cost;

    const entry = {
      id: item.id ?? item._id ?? "",
      name: item.name ?? "Unnamed",
      img: item.img ?? "icons/svg/mystery-man.svg",
      category,
      modifiers: mods,
      description: item.system?.description?.value ?? ""
    };

    if (SINGLE_SLOT_CATEGORIES.has(category)) {
      slots[category] = entry;
    } else if (category === WARFARE_CATEGORIES.TRAIT) {
      traits.push(entry);
    }
  }

  const stats = {};
  for (const stat of WARFARE_STATS) {
    const calculated = totals[stat];
    const rawOverride = overrides?.[stat];
    const hasOverride = rawOverride !== null && rawOverride !== undefined && rawOverride !== "" && Number.isFinite(Number(rawOverride));
    const value = hasOverride ? Number(rawOverride) : calculated;
    const calcDisplay = formatWarfareStat(stat, calculated);
    const valDisplay = formatWarfareStat(stat, value);

    stats[stat] = {
      key: stat,
      label: WARFARE_STAT_LABELS[stat],
      calculated,
      value,
      display: valDisplay,
      isOverridden: hasOverride,
      tooltip: hasOverride
        ? `Calculated: ${calcDisplay} | Manual Override: ${valDisplay}`
        : `Calculated: ${calcDisplay}`,
      rollable: SIGNED_STATS.has(stat)
    };
  }

  const sizeInfo = WARFARE_SIZES[size] ?? WARFARE_SIZES["1d6"];
  const maxCasualties = sizeInfo.max;
  const rawHp = hp?.value;
  const currentCasualties = Number.isFinite(Number(rawHp))
    ? Math.max(0, Math.min(maxCasualties, Number(rawHp)))
    : maxCasualties;

  const isBroken = currentCasualties <= 0;
  const isDiminished = !isBroken && currentCasualties <= Math.floor(maxCasualties / 2);
  const scaledCost = Math.max(0, Math.round(totals.cost * sizeInfo.costMult));

  return {
    slots,
    traits,
    stats,
    cost: scaledCost,
    size: sizeInfo.label,
    maxCasualties,
    currentCasualties,
    isDiminished,
    isBroken
  };
}

// -----------------------------------------------------------------------------
// Starter OGL Compendium Data
// -----------------------------------------------------------------------------

export const STARTER_WARFARE_COMPONENTS = [
  // Ancestries
  { name: "Human", category: "ancestry", img: "icons/environment/people/infantry.webp", modifiers: { atk: 2, def: 0, pow: 0, tou: 0, mor: 1, com: 0, cost: 30 }, description: "<p>Versatile and disciplined troops.</p>" },
  { name: "Dwarf", category: "ancestry", img: "icons/equipment/shield/heater-steel-worn.webp", modifiers: { atk: 3, def: 1, pow: 1, tou: 2, mor: 2, com: 0, cost: 60 }, description: "<p>Stalwart defenders with heavy armor discipline.</p>" },
  { name: "Elf", category: "ancestry", img: "icons/weapons/bows/longbow-recurve-brown.webp", modifiers: { atk: 2, def: 0, pow: 0, tou: 0, mor: 1, com: 1, cost: 45 }, description: "<p>Swift, perceptive, and precise.</p>" },
  { name: "Orc", category: "ancestry", img: "icons/weapons/axes/axe-battle-double-edged.webp", modifiers: { atk: 2, def: 1, pow: 1, tou: 1, mor: 2, com: 0, cost: 50 }, description: "<p>Fierce shock troops who thrive in melee.</p>" },
  { name: "Goblin", category: "ancestry", img: "icons/weapons/daggers/dagger-curved-serrated.webp", modifiers: { atk: -1, def: 0, pow: -1, tou: 0, mor: -1, com: 0, cost: 10 }, description: "<p>Numerous skirmishers, cheap to muster.</p>" },
  { name: "Undead", category: "ancestry", img: "icons/magic/death/skull-horned-glow-purple.webp", modifiers: { atk: -2, def: -1, pow: -1, tou: 1, mor: 4, com: 0, cost: 20 }, description: "<p>Relentless animated dead who rarely rout.</p>" },

  // Experience
  { name: "Green", category: "experience", img: "icons/skills/melee/strike-sword-gray.webp", modifiers: { atk: 0, def: 0, pow: 0, tou: 0, mor: 0, com: 0, cost: 0 }, description: "<p>Untested recruits.</p>" },
  { name: "Regular", category: "experience", img: "icons/skills/melee/sword-shield-stylized-white.webp", modifiers: { atk: 1, def: 0, pow: 0, tou: 1, mor: 1, com: 0, cost: 40 }, description: "<p>Trained standing soldiers.</p>" },
  { name: "Seasoned", category: "experience", img: "icons/skills/melee/blades-crossed-silver-white.webp", modifiers: { atk: 1, def: 0, pow: 0, tou: 1, mor: 2, com: 1, cost: 80 }, description: "<p>Battle-tested soldiers.</p>" },
  { name: "Veteran", category: "experience", img: "icons/skills/melee/weapons-crossed-swords-yellow.webp", modifiers: { atk: 1, def: 0, pow: 0, tou: 1, mor: 3, com: 1, cost: 120 }, description: "<p>Hardened campaigners.</p>" },
  { name: "Elite", category: "experience", img: "icons/equipment/head/helm-barbute-gold.webp", modifiers: { atk: 2, def: 0, pow: 0, tou: 2, mor: 4, com: 2, cost: 180 }, description: "<p>Among the finest fighting forces in the realm.</p>" },

  // Equipment
  { name: "Light Equipment", category: "equipment", img: "icons/equipment/chest/shirt-leather-brown.webp", modifiers: { atk: 0, def: 1, pow: 1, tou: 0, mor: 0, com: 0, cost: 20 }, description: "<p>Leather armor and light arms.</p>" },
  { name: "Medium Equipment", category: "equipment", img: "icons/equipment/chest/breastplate-banded-steel.webp", modifiers: { atk: 0, def: 2, pow: 2, tou: 0, mor: 0, com: 0, cost: 50 }, description: "<p>Chainmail, shields, and standard weapons.</p>" },
  { name: "Heavy Equipment", category: "equipment", img: "icons/equipment/chest/breastplate-cuirass-steel.webp", modifiers: { atk: 0, def: 4, pow: 4, tou: 0, mor: 0, com: 0, cost: 100 }, description: "<p>Plate armor and heavy polearms or greatswords.</p>" },
  { name: "Super-Heavy Equipment", category: "equipment", img: "icons/equipment/chest/breastplate-plated-gold.webp", modifiers: { atk: 0, def: 6, pow: 6, tou: 0, mor: 0, com: 0, cost: 200 }, description: "<p>Masterwork full plate and siege-grade arms.</p>" },

  // Unit Types
  { name: "Levies", category: "unitType", img: "icons/weapons/polearms/spear-simple-wood.webp", modifiers: { atk: 0, def: 0, pow: 0, tou: 0, mor: -1, com: -1, cost: 15 }, description: "<p>Conscripted militia armed with simple spears.</p>" },
  { name: "Infantry", category: "unitType", img: "icons/equipment/shield/round-wooden-boss-steel.webp", modifiers: { atk: 0, def: 1, pow: 0, tou: 1, mor: 0, com: 0, cost: 40 }, description: "<p>Front-line foot soldiers.</p>" },
  { name: "Archers", category: "unitType", img: "icons/weapons/bows/shortbow-wood.webp", modifiers: { atk: 1, def: 0, pow: 0, tou: 0, mor: 0, com: 0, cost: 50 }, description: "<p>Ranged bowmen and crossbowmen.</p>" },
  { name: "Cavalry", category: "unitType", img: "icons/creatures/mammals/horse-brown-mane.webp", modifiers: { atk: 1, def: 0, pow: 1, tou: 0, mor: 1, com: 0, cost: 90 }, description: "<p>Fast-moving mounted shock troops.</p>" },
  { name: "Siege", category: "unitType", img: "icons/weapons/artillery/cannon-ball-iron.webp", modifiers: { atk: 1, def: 0, pow: 2, tou: 0, mor: 0, com: 0, cost: 110 }, description: "<p>Catapults, trebuchets, and heavy engines.</p>" },
  { name: "Flying", category: "unitType", img: "icons/creatures/abilities/wing-feathered-white.webp", modifiers: { atk: 1, def: 1, pow: 1, tou: 0, mor: 1, com: 0, cost: 140 }, description: "<p>Aerial scouts and winged combatants.</p>" },

  // Traits
  { name: "Stalwart", category: "trait", img: "icons/skills/melee/shield-block-bash-blue.webp", modifiers: { atk: 0, def: 0, pow: 0, tou: 1, mor: 1, com: 0, cost: 30 }, description: "<p>Enemy battle magic has disadvantage on Power tests against this unit.</p>" },
  { name: "Bred for War", category: "trait", img: "icons/skills/melee/strike-axe-red.webp", modifiers: { atk: 1, def: 0, pow: 1, tou: 0, mor: 0, com: 0, cost: 40 }, description: "<p>This unit cannot be diminished and ignores morale penalties from casualties.</p>" },
  { name: "Courageous", category: "trait", img: "icons/magic/holy/chalice-glowing-gold.webp", modifiers: { atk: 0, def: 0, pow: 0, tou: 0, mor: 2, com: 0, cost: 35 }, description: "<p>Once per battle, this unit can succeed on a Morale check it just failed.</p>" },
  { name: "Martial", category: "trait", img: "icons/skills/melee/sword-damaged-broken-red.webp", modifiers: { atk: 1, def: 0, pow: 0, tou: 0, mor: 0, com: 1, cost: 45 }, description: "<p>If this unit succeeds on a Power check and its size is greater than the target's, it inflicts 2 casualties.</p>" },
  { name: "Horrify", category: "trait", img: "icons/magic/unholy/strike-body-explode-disintegrate.webp", modifiers: { atk: 0, def: 0, pow: 0, tou: 0, mor: 1, com: 0, cost: 50 }, description: "<p>Inflicting a casualty forces the target to make a Morale check or become Diminished.</p>" }
];

// -----------------------------------------------------------------------------
// Styles
// -----------------------------------------------------------------------------

function injectWarfareStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById("cheapdice-warfare-styles")) return;

  const style = document.createElement("style");
  style.id = "cheapdice-warfare-styles";
  style.textContent = `
    .warfare-unit-sheet .window-content {
      padding: 0;
      background: #1a1b20;
      color: #e6e2d8;
      font-family: "Signika", "Palatino Linotype", sans-serif;
    }
    .wf-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      height: 100%;
      box-sizing: border-box;
    }
    .wf-header {
      display: flex;
      align-items: center;
      gap: 10px;
      border-bottom: 2px solid #8b6d3b;
      padding-bottom: 8px;
    }
    .wf-portrait {
      width: 56px;
      height: 56px;
      border-radius: 6px;
      border: 2px solid #8b6d3b;
      object-fit: cover;
      cursor: pointer;
      flex-shrink: 0;
    }
    .wf-title-block {
      flex: 1;
      min-width: 0;
    }
    .wf-name-input {
      width: 100%;
      font-size: 1.25em;
      font-weight: 700;
      background: transparent;
      border: 1px solid transparent;
      color: #f4e8c1;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .wf-name-input:focus {
      background: rgba(255,255,255,0.06);
      border-color: #8b6d3b;
    }
    .wf-subbar {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 4px;
      flex-wrap: wrap;
      font-size: 0.85em;
      color: #b7b0a0;
    }
    .wf-size-select {
      background: #272932;
      color: #f4e8c1;
      border: 1px solid #4b5063;
      border-radius: 4px;
      padding: 2px 6px;
      height: auto;
      font-size: 0.95em;
      cursor: pointer;
    }
    .wf-size-select option {
      background: #1a1b20;
      color: #f4e8c1;
    }
    .wf-badge {
      padding: 2px 7px;
      border-radius: 4px;
      font-weight: 700;
      font-size: 0.78em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .wf-badge-diminished { background: #92400e; color: #fef3c7; }
    .wf-badge-broken { background: #7f1d1d; color: #fee2e2; }
    .wf-badge-locked { background: #374151; color: #d1d5db; }
    .wf-header-actions {
      display: flex;
      gap: 4px;
    }
    .wf-icon-btn {
      background: #272932;
      border: 1px solid #4b5063;
      color: #e6e2d8;
      border-radius: 4px;
      padding: 4px 8px;
      cursor: pointer;
      font-size: 0.85em;
    }
    .wf-icon-btn:hover { background: #343744; border-color: #8b6d3b; }
    .wf-icon-btn.active { background: #8b6d3b; border-color: #fbbf24; color: #1a1b20; font-weight: 700; }
    .wf-name-display {
      font-size: 1.25em;
      font-weight: 700;
      color: #f4e8c1;
      padding: 2px 4px;
    }
    .wf-slots {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }
    .wf-slot {
      background: #23252d;
      border: 1px dashed #4b5063;
      border-radius: 6px;
      padding: 6px 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-height: 44px;
    }
    .wf-slot.filled {
      border-style: solid;
      border-color: #6b5633;
    }
    .wf-slot-label {
      font-size: 0.72em;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9e9684;
    }
    .wf-slot-value {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      font-weight: 600;
      font-size: 0.9em;
      color: #f4e8c1;
    }
    .wf-slot-empty {
      font-size: 0.8em;
      color: #6d7280;
      font-style: italic;
    }
    .wf-remove-btn {
      background: transparent;
      border: none;
      color: #9ca3af;
      cursor: pointer;
      padding: 0 3px;
      font-size: 0.95em;
      line-height: 1;
    }
    .wf-remove-btn:hover { color: #f87171; }
    .wf-casualties {
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: #23252d;
      border: 1px solid #3c3f4d;
      border-radius: 6px;
      padding: 6px 10px;
      gap: 10px;
    }
    .wf-cas-controls {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .wf-cas-pips {
      display: flex;
      gap: 3px;
      flex-wrap: wrap;
      flex: 1;
      justify-content: center;
    }
    .wf-pip {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 1px solid #8b6d3b;
      background: #8b6d3b;
    }
    .wf-pip.lost {
      background: transparent;
      border-color: #4b5063;
    }
    .wf-stats-grid {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 6px;
    }
    .wf-stat-box {
      background: #23252d;
      border: 1px solid #4b5063;
      border-radius: 6px;
      padding: 6px 4px;
      text-align: center;
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
    }
    .wf-stat-box.overridden {
      border-color: #d97706;
      background: #29231a;
    }
    .wf-stat-label {
      font-size: 0.72em;
      font-weight: 700;
      color: #9e9684;
      letter-spacing: 0.05em;
    }
    .wf-stat-val {
      font-size: 1.35em;
      font-weight: 700;
      color: #f4e8c1;
      line-height: 1.1;
    }
    .wf-stat-val.rollable {
      cursor: pointer;
    }
    .wf-stat-val.rollable:hover {
      color: #fbbf24;
    }
    .wf-asterisk {
      color: #fbbf24;
      font-weight: 800;
      margin-left: 1px;
    }
    .wf-stat-gm-tools {
      display: flex;
      gap: 4px;
      margin-top: 2px;
    }
    .wf-mini-btn {
      background: transparent;
      border: none;
      color: #9ca3af;
      cursor: pointer;
      font-size: 0.78em;
      padding: 1px 3px;
    }
    .wf-mini-btn:hover { color: #fbbf24; }
    .wf-traits {
      flex: 1;
      overflow-y: auto;
      background: #23252d;
      border: 1px solid #3c3f4d;
      border-radius: 6px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .wf-traits-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.8em;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9e9684;
      border-bottom: 1px solid #3c3f4d;
      padding-bottom: 4px;
    }
    .wf-trait-row {
      background: #1b1d24;
      border: 1px solid #343744;
      border-radius: 5px;
      padding: 6px 8px;
    }
    .wf-trait-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 600;
      color: #f4e8c1;
    }
    .wf-trait-desc {
      font-size: 0.84em;
      color: #c5bfb2;
      margin-top: 3px;
    }
    .wf-trait-desc p { margin: 0; }
    .wf-drop-hint {
      text-align: center;
      font-size: 0.82em;
      color: #6d7280;
      padding: 10px;
      border: 1px dashed #3c3f4d;
      border-radius: 4px;
    }
    .wf-inline-input {
      background: #272932;
      color: #f4e8c1;
      border: 1px solid #4b5063;
      border-radius: 4px;
      padding: 2px 6px;
      font-size: 0.9em;
    }
  `;
  document.head.appendChild(style);
}

// -----------------------------------------------------------------------------
// Foundry Sheet & Dialogs
// -----------------------------------------------------------------------------

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function handleWarfareItemDrop(actor, data) {
  if (!canUserModifyWarfare(game.user, actor, "drop")) {
    ui.notifications?.warn("This unit is locked by the GM.");
    return false;
  }
  const item = await Item.implementation.fromDropData(data);
  if (!item) return false;

  const category = getComponentCategory(item);
  if (!category) {
    ui.notifications?.warn(`"${item.name}" is not a Warfare Component or Feature.`);
    return false;
  }

  const replaceIds = getReplacedItemIdsForDrop(Array.from(actor.items ?? []), item);
  if (replaceIds.length > 0) {
    await actor.deleteEmbeddedDocuments("Item", replaceIds);
  }

  const itemData = item.toObject();
  delete itemData._id;
  return actor.createEmbeddedDocuments("Item", [itemData]);
}

function renderWarfareSheetHtml(sheet) {
  injectWarfareStyles();
  const actor = sheet.actor ?? sheet.document;
  const warfare = actor.getFlag(MODULE_ID, FLAGS.WARFARE) ?? {};
  const size = warfare.size ?? "1d6";
  const overrides = warfare.overrides ?? {};
  const locked = Boolean(warfare.locked);
  const details = normalizeWarfareDetails(warfare);
  const hp = actor.system?.attributes?.hp ?? { value: 6, max: 6 };

  const calc = calculateWarfareStats({
    items: Array.from(actor.items ?? []),
    size,
    overrides,
    hp
  });

  const perms = getWarfareSheetPermissions({
    user: game.user,
    actor,
    isEditMode: sheet._warfareEditMode
  });
  sheet._warfareEditMode = perms.isEditMode;

  const sizeOptions = Object.keys(WARFARE_SIZES).map((s) =>
    `<option value="${s}" ${s === calc.size ? "selected" : ""}>${s}</option>`
  ).join("");

  const tierOptions = WARFARE_TIERS.map((t) =>
    `<option value="${t}" ${t === details.tier ? "selected" : ""}>${t}</option>`
  ).join("");

  const slotHtml = [
    WARFARE_CATEGORIES.ANCESTRY,
    WARFARE_CATEGORIES.EXPERIENCE,
    WARFARE_CATEGORIES.EQUIPMENT,
    WARFARE_CATEGORIES.UNIT_TYPE
  ].map((cat) => {
    const entry = calc.slots[cat];
    const label = WARFARE_CATEGORY_LABELS[cat];
    if (entry) {
      return `
        <div class="wf-slot filled" data-category="${cat}">
          <span class="wf-slot-label">${label}</span>
          <div class="wf-slot-value">
            <span>${escapeHtml(entry.name)}</span>
            ${perms.showRemoveButtons ? `<button type="button" class="wf-remove-btn" data-action="remove-item" data-item-id="${escapeHtml(entry.id)}" title="Remove ${label}">&times;</button>` : ""}
          </div>
        </div>
      `;
    }
    return `
      <div class="wf-slot" data-category="${cat}">
        <span class="wf-slot-label">${label}</span>
        <span class="wf-slot-empty">Drop ${label}</span>
      </div>
    `;
  }).join("");

  const pipsHtml = Array.from({ length: calc.maxCasualties }, (_, idx) => {
    const lost = idx >= calc.currentCasualties;
    return `<span class="wf-pip ${lost ? "lost" : ""}"></span>`;
  }).join("");

  const statsHtml = WARFARE_STATS.map((statKey) => {
    const st = calc.stats[statKey];
    return `
      <div class="wf-stat-box ${st.isOverridden ? "overridden" : ""}" title="${escapeHtml(st.tooltip)}">
        <span class="wf-stat-label">${st.label}</span>
        <span class="wf-stat-val ${st.rollable ? "rollable" : ""}" ${st.rollable ? `data-action="roll-stat" data-stat="${st.key}"` : ""}>
          ${escapeHtml(st.display)}${st.isOverridden ? `<span class="wf-asterisk">*</span>` : ""}
        </span>
        ${perms.showGmOverrides ? `
          <div class="wf-stat-gm-tools">
            <button type="button" class="wf-mini-btn" data-action="override-stat" data-stat="${st.key}" title="Override ${st.label}">&#9998;</button>
            ${st.isOverridden ? `<button type="button" class="wf-mini-btn" data-action="reset-stat" data-stat="${st.key}" title="Reset ${st.label} to calculated">&#8634;</button>` : ""}
          </div>
        ` : ""}
      </div>
    `;
  }).join("");

  const traitsHtml = calc.traits.length > 0
    ? calc.traits.map((t) => `
        <div class="wf-trait-row">
          <div class="wf-trait-top">
            <span>${escapeHtml(t.name)}</span>
            ${perms.showRemoveButtons ? `<button type="button" class="wf-remove-btn" data-action="remove-item" data-item-id="${escapeHtml(t.id)}" title="Remove Trait">&times;</button>` : ""}
          </div>
          ${t.description ? `<div class="wf-trait-desc">${t.description}</div>` : ""}
        </div>
      `).join("")
    : `<div class="wf-drop-hint">Drag &amp; drop Unit Traits, Ancestries, Experience, Equipment, or Unit Types here.</div>`;

  const nameBlock = perms.showFieldInputs
    ? `<input class="wf-name-input" type="text" name="name" value="${escapeHtml(actor.name)}" />`
    : `<div class="wf-name-display">${escapeHtml(actor.name)}</div>`;

  const sizeBlock = perms.showFieldInputs
    ? `<label>Size: <select class="wf-size-select" data-action="change-size">${sizeOptions}</select></label>`
    : `<span>Size: <strong>${escapeHtml(calc.size)}</strong></span>`;

  const headerControls = `
    <div class="wf-header-actions">
      ${perms.canToggleEdit ? `<button type="button" class="wf-icon-btn ${perms.isEditMode ? "active" : ""}" data-action="toggle-edit-mode" title="${perms.isEditMode ? "Switch to Play Mode" : "Switch to Edit Mode"}">${perms.isEditMode ? "&#9998; Editing" : "&#9998; Edit"}</button>` : ""}
      ${perms.isGM ? `<button type="button" class="wf-icon-btn" data-action="toggle-lock" title="${locked ? "Unlock Unit" : "Lock Unit (Prevent Player Edits)"}">${locked ? "&#128274;" : "&#128275;"}</button>` : ""}
    </div>
  `;

  const commanderHtml = perms.showFieldInputs
    ? `<input class="wf-inline-input" type="text" data-action="change-commander" value="${escapeHtml(details.commander)}" placeholder="Commander name..." />`
    : `<span>${escapeHtml(details.commander || "—")}</span>`;

  const tierControlHtml = perms.showFieldInputs
    ? `<select class="wf-size-select" data-action="change-tier">${tierOptions}</select>`
    : `<span>${escapeHtml(details.tier)}</span>`;

  return `
    <form class="wf-card" autocomplete="off">
      <div class="wf-header">
        <img class="wf-portrait" src="${escapeHtml(actor.img)}" ${perms.showFieldInputs ? `data-edit="img"` : ""} title="${escapeHtml(actor.name)}" />
        <div class="wf-title-block">
          ${nameBlock}
          <div class="wf-subbar">
            ${sizeBlock}
            <span>Cost: <strong>${calc.cost} gp</strong></span>
            <span>Tier: <strong>${tierControlHtml}</strong></span>
            ${details.commander || perms.showFieldInputs ? `<span>Cmdr: ${commanderHtml}</span>` : ""}
            ${calc.isDiminished ? `<span class="wf-badge wf-badge-diminished">Diminished</span>` : ""}
            ${calc.isBroken ? `<span class="wf-badge wf-badge-broken">Broken</span>` : ""}
            ${locked ? `<span class="wf-badge wf-badge-locked">Locked</span>` : ""}
          </div>
        </div>
        ${headerControls}
      </div>

      <div class="wf-slots">${slotHtml}</div>

      <div class="wf-casualties">
        <span><strong>Casualty Dice:</strong> ${calc.currentCasualties} / ${calc.maxCasualties} (${calc.size})</span>
        <div class="wf-cas-pips">${pipsHtml}</div>
        <div class="wf-cas-controls">
          ${perms.canStepCasualties ? `
            <button type="button" class="wf-icon-btn" data-action="step-casualty" data-delta="-1" title="Inflict 1 Casualty">-1</button>
            <button type="button" class="wf-icon-btn" data-action="step-casualty" data-delta="1" title="Recover 1 Casualty">+1</button>
          ` : ""}
        </div>
      </div>

      <div class="wf-stats-grid">${statsHtml}</div>

      <div class="wf-traits">
        <div class="wf-traits-header">
          <span>Traits &amp; Features</span>
          <span>Click ATK / POW / MOR / COM to roll</span>
        </div>
        ${traitsHtml}
      </div>
    </form>
  `;
}

function attachWarfareSheetListeners(sheet, rootEl, { bindV2Extras = false } = {}) {
  const actor = sheet.actor ?? sheet.document;
  const root = rootEl instanceof HTMLElement ? rootEl : rootEl?.[0];
  if (!root) return;

  const on = (selector, eventName, handler) => {
    root.querySelectorAll(selector).forEach((el) => el.addEventListener(eventName, handler));
  };

  if (bindV2Extras) {
    on("input[name='name']", "change", async (ev) => {
      if (!canUserModifyWarfare(game.user, actor, "drop")) return;
      const nextName = String(ev.currentTarget.value ?? "").trim();
      if (nextName) await actor.update({ name: nextName });
    });

    on("img[data-edit='img']", "click", () => {
      if (!canUserModifyWarfare(game.user, actor, "drop")) return;
      const FP = globalThis.foundry?.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
      if (!FP) return;
      new FP({
        type: "image",
        current: actor.img,
        callback: (path) => actor.update({ img: path })
      }).render(true);
    });

    const card = root.querySelector(".wf-card");
    if (card) {
      card.addEventListener("dragover", (ev) => ev.preventDefault());
      card.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        const TE = globalThis.foundry?.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
        const data = TE?.getDragEventData?.(ev);
        if (data?.type === "Item") {
          await handleWarfareItemDrop(actor, data);
        }
      });
    }
  }

  on("[data-action='change-commander']", "change", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "drop")) return;
    await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.commander`, String(ev.currentTarget.value ?? "").trim());
  });

  on("[data-action='change-tier']", "change", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "drop")) return;
    await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.tier`, ev.currentTarget.value);
  });

  on("[data-action='toggle-edit-mode']", "click", () => {
    if (!canUserModifyWarfare(game.user, actor, "drop")) return;
    sheet._warfareEditMode = !sheet._warfareEditMode;
    sheet.render(false);
  });

  on("[data-action='roll-stat']", "click", async (ev) => {
    const stat = ev.currentTarget.dataset.stat;
    await rollWarfareStat(actor, stat);
  });

  on("[data-action='remove-item']", "click", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "removeItem")) {
      ui.notifications?.warn("This unit is locked by the GM.");
      return;
    }
    const itemId = ev.currentTarget.dataset.itemId;
    if (itemId) {
      await actor.deleteEmbeddedDocuments("Item", [itemId]);
    }
  });

  on("[data-action='change-size']", "change", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "size")) return;
    const newSize = ev.currentTarget.value;
    const sizeInfo = WARFARE_SIZES[newSize] ?? WARFARE_SIZES["1d6"];
    const currentHp = Number(actor.system?.attributes?.hp?.value ?? sizeInfo.max);
    await actor.update({
      [`flags.${MODULE_ID}.${FLAGS.WARFARE}.size`]: newSize,
      "system.attributes.hp.max": sizeInfo.max,
      "system.attributes.hp.value": Math.min(currentHp, sizeInfo.max)
    });
  });

  on("[data-action='step-casualty']", "click", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "casualty")) {
      ui.notifications?.warn("This unit is locked by the GM.");
      return;
    }
    const delta = Number(ev.currentTarget.dataset.delta || 0);
    const max = Number(actor.system?.attributes?.hp?.max ?? 6);
    const cur = Number(actor.system?.attributes?.hp?.value ?? max);
    const next = Math.max(0, Math.min(max, cur + delta));
    await actor.update({ "system.attributes.hp.value": next });
  });

  on("[data-action='toggle-lock']", "click", async () => {
    if (!canUserModifyWarfare(game.user, actor, "lock")) return;
    const current = Boolean(actor.getFlag(MODULE_ID, FLAGS.WARFARE)?.locked);
    await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.locked`, !current);
  });

  on("[data-action='override-stat']", "click", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "override")) return;
    const stat = ev.currentTarget.dataset.stat;
    const label = WARFARE_STAT_LABELS[stat] ?? stat.toUpperCase();
    const currentOverride = actor.getFlag(MODULE_ID, FLAGS.WARFARE)?.overrides?.[stat] ?? "";
    const content = `
      <form>
        <div class="form-group">
          <label>Manual ${label} Override (leave blank to use calculated value)</label>
          <input type="number" name="override" value="${escapeHtml(currentOverride)}" autofocus />
        </div>
      </form>
    `;
    const DialogCls = globalThis.foundry?.appv1?.api?.Dialog ?? globalThis.Dialog;
    new DialogCls({
      title: `Override ${label} — ${actor.name}`,
      content,
      buttons: {
        save: {
          label: "Save Override",
          callback: async (dlgHtml) => {
            const raw = dlgHtml.find("input[name='override']").val();
            const val = raw === "" || raw === null ? null : Number(raw);
            await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.overrides.${stat}`, Number.isFinite(val) ? val : null);
          }
        },
        clear: {
          label: "Clear",
          callback: async () => {
            await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.overrides.${stat}`, null);
          }
        }
      },
      default: "save"
    }).render(true);
  });

  on("[data-action='reset-stat']", "click", async (ev) => {
    if (!canUserModifyWarfare(game.user, actor, "override")) return;
    const stat = ev.currentTarget.dataset.stat;
    await actor.setFlag(MODULE_ID, `${FLAGS.WARFARE}.overrides.${stat}`, null);
  });
}

export function createWarfareUnitSheetClass() {
  const ActorSheetV2 = globalThis.foundry?.applications?.sheets?.ActorSheetV2;
  if (ActorSheetV2) {
    return class WarfareUnitSheet extends ActorSheetV2 {
      static DEFAULT_OPTIONS = {
        classes: ["warfare-unit-sheet"],
        position: { width: 560, height: 600 },
        window: { resizable: true }
      };

      constructor(...args) {
        super(...args);
        this._warfareEditMode = false;
      }

      get title() {
        return `${this.document.name} — Warfare Unit`;
      }

      async _renderHTML() {
        return renderWarfareSheetHtml(this);
      }

      _replaceHTML(result, content) {
        content.innerHTML = result;
        attachWarfareSheetListeners(this, content, { bindV2Extras: true });
      }
    };
  }

  const BaseSheet = globalThis.foundry?.appv1?.sheets?.ActorSheet ?? globalThis.ActorSheet;
  if (!BaseSheet) return null;

  return class WarfareUnitSheet extends BaseSheet {
    static get defaultOptions() {
      return foundry.utils.mergeObject(super.defaultOptions, {
        classes: ["dnd5e", "sheet", "actor", "warfare-unit-sheet"],
        width: 560,
        height: 600,
        resizable: true,
        dragDrop: [{ dropSelector: ".wf-card" }]
      });
    }

    constructor(...args) {
      super(...args);
      this._warfareEditMode = false;
    }

    get title() {
      return `${this.actor.name} — Warfare Unit`;
    }

    async _renderInner() {
      return $(renderWarfareSheetHtml(this));
    }

    activateListeners(html) {
      super.activateListeners(html);
      attachWarfareSheetListeners(this, html, { bindV2Extras: false });
    }

    async _onDropItem(_event, data) {
      return handleWarfareItemDrop(this.actor, data);
    }
  };
}

// -----------------------------------------------------------------------------
// Rolls & Actions
// -----------------------------------------------------------------------------

export async function rollWarfareStat(actor, stat) {
  if (!actor || !SIGNED_STATS.has(stat)) return null;
  const warfare = actor.getFlag(MODULE_ID, FLAGS.WARFARE) ?? {};
  const calc = calculateWarfareStats({
    items: Array.from(actor.items ?? []),
    size: warfare.size ?? "1d6",
    overrides: warfare.overrides ?? {},
    hp: actor.system?.attributes?.hp
  });
  const st = calc.stats[stat];
  if (!st) return null;

  const mod = st.value;
  const formula = mod >= 0 ? `1d20 + ${mod}` : `1d20 - ${Math.abs(mod)}`;
  const roll = await new Roll(formula).evaluate();
  const asterisk = st.isOverridden ? `<span title="${escapeHtml(st.tooltip)}">*</span>` : "";

  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: `<strong>${escapeHtml(actor.name)}</strong> — Warfare <strong>${st.label}</strong> (${escapeHtml(st.display)}${asterisk})`
  });
  return roll;
}

export async function createWarfareUnit({ name = "New Warfare Unit", size = "1d6" } = {}) {
  const sizeInfo = WARFARE_SIZES[size] ?? WARFARE_SIZES["1d6"];
  const actor = await Actor.create({
    name,
    type: "npc",
    img: "icons/environment/people/infantry.webp",
    system: {
      attributes: {
        hp: { value: sizeInfo.max, max: sizeInfo.max }
      }
    },
    flags: {
      core: {
        sheetClass: `${MODULE_ID}.WarfareUnitSheet`
      },
      [MODULE_ID]: {
        [FLAGS.WARFARE]: {
          isWarfareUnit: true,
          size: sizeInfo.label,
          locked: false,
          overrides: {}
        }
      }
    }
  });
  return actor;
}

export async function openComponentConfigDialog(item) {
  if (!item || !game.user?.isGM) return;
  const meta = item.getFlag(MODULE_ID, FLAGS.WARFARE_COMPONENT) ?? {};
  const currentCat = meta.category ?? "trait";
  const mods = meta.modifiers ?? {};

  const catOptions = Object.entries(WARFARE_CATEGORY_LABELS).map(([k, label]) =>
    `<option value="${k}" ${k === currentCat ? "selected" : ""}>${label}</option>`
  ).join("");

  const statInputs = [...WARFARE_STATS, "cost"].map((k) => {
    const label = k === "cost" ? "Cost (gp)" : WARFARE_STAT_LABELS[k];
    return `
      <div class="form-group">
        <label>${label}</label>
        <input type="number" name="mod_${k}" value="${Number(mods[k] ?? 0)}" />
      </div>
    `;
  }).join("");

  new Dialog({
    title: `Warfare Component — ${item.name}`,
    content: `
      <form>
        <div class="form-group">
          <label>Category</label>
          <select name="category">${catOptions}</select>
        </div>
        ${statInputs}
      </form>
    `,
    buttons: {
      save: {
        label: "Save Component",
        callback: async (html) => {
          const category = html.find("select[name='category']").val();
          const modifiers = {};
          for (const k of [...WARFARE_STATS, "cost"]) {
            modifiers[k] = Number(html.find(`input[name='mod_${k}']`).val() || 0);
          }
          await item.setFlag(MODULE_ID, FLAGS.WARFARE_COMPONENT, { category, modifiers });
          ui.notifications?.info(`Updated Warfare Component settings for ${item.name}.`);
        }
      }
    },
    default: "save"
  }).render(true);
}

export const WARFARE_COMPENDIUM_FOLDERS = Object.freeze({
  [WARFARE_CATEGORIES.ANCESTRY]: "Ancestry",
  [WARFARE_CATEGORIES.EXPERIENCE]: "Experience",
  [WARFARE_CATEGORIES.EQUIPMENT]: "Equipment",
  [WARFARE_CATEGORIES.UNIT_TYPE]: "Unit Type",
  [WARFARE_CATEGORIES.TRAIT]: "Traits"
});

export function getCompendiumFolderName(category) {
  return WARFARE_COMPENDIUM_FOLDERS[category] ?? null;
}

export function planCompendiumFolderSync({ existingFolders = [], existingItems = [], starterComponents = STARTER_WARFARE_COMPONENTS } = {}) {
  const folderByName = new Map();
  for (const folder of existingFolders) {
    if (folder?.name) folderByName.set(folder.name, folder.id ?? folder._id);
  }

  const foldersToCreate = [];
  for (const folderName of Object.values(WARFARE_COMPENDIUM_FOLDERS)) {
    if (!folderByName.has(folderName)) {
      foldersToCreate.push({ name: folderName, type: "Item" });
    }
  }

  const existingByName = new Map();
  for (const item of existingItems) {
    if (item?.name) existingByName.set(item.name, item);
  }

  const itemsToCreate = starterComponents.filter((entry) => !existingByName.has(entry.name));

  return {
    folderByName,
    foldersToCreate,
    itemsToCreate
  };
}

export async function seedStarterWarfareCompendiums() {
  if (!game.user?.isGM) {
    ui.notifications?.warn("Only the GM can create and seed Warfare Compendiums.");
    return null;
  }

  const packName = "warfare-components";
  const fullKey = `world.${packName}`;
  let pack = game.packs.get(fullKey);

  if (!pack) {
    pack = await CompendiumCollection.createCompendium({
      name: packName,
      label: "Warfare Components",
      type: "Item"
    });
  }

  const wasLocked = pack.locked;
  if (wasLocked) await pack.configure({ locked: false });

  const existingFolders = Array.from(pack.folders ?? []);
  const existingItems = await pack.getDocuments();
  const plan = planCompendiumFolderSync({ existingFolders, existingItems });

  if (plan.foldersToCreate.length > 0) {
    const createdFolders = await Folder.createDocuments(plan.foldersToCreate, { pack: pack.collection });
    for (const folder of createdFolders) {
      plan.folderByName.set(folder.name, folder.id);
    }
  }

  const getFolderId = (category) => {
    const folderName = getCompendiumFolderName(category);
    return folderName ? (plan.folderByName.get(folderName) ?? null) : null;
  };

  // Move any existing component items that aren't in their category folder yet
  const itemUpdates = [];
  for (const item of existingItems) {
    const category = getComponentCategory(item);
    const targetFolderId = getFolderId(category);
    const currentFolderId = item.folder?.id ?? item.folder ?? null;
    if (targetFolderId && currentFolderId !== targetFolderId) {
      itemUpdates.push({ _id: item.id, folder: targetFolderId });
    }
  }
  if (itemUpdates.length > 0) {
    await Item.updateDocuments(itemUpdates, { pack: pack.collection });
  }

  const toCreate = plan.itemsToCreate.map((entry) => ({
    name: entry.name,
    type: "feat",
    img: entry.img,
    folder: getFolderId(entry.category),
    system: {
      description: { value: entry.description }
    },
    flags: {
      [MODULE_ID]: {
        [FLAGS.WARFARE_COMPONENT]: {
          category: entry.category,
          modifiers: entry.modifiers
        }
      }
    }
  }));

  if (toCreate.length > 0) {
    await Item.createDocuments(toCreate, { pack: pack.collection });
  }

  // Also ensure a Warfare Units Actor compendium exists
  const unitsPackKey = "world.warfare-units";
  if (!game.packs.get(unitsPackKey)) {
    await CompendiumCollection.createCompendium({
      name: "warfare-units",
      label: "Warfare Units",
      type: "Actor"
    });
  }

  if (wasLocked) await pack.configure({ locked: true });
  ui.notifications?.info(`Warfare Compendiums ready (${toCreate.length} components added, ${itemUpdates.length} organized).`);
  return pack;
}

// -----------------------------------------------------------------------------
// Initialization & Hooks
// -----------------------------------------------------------------------------

export const warfareApi = {
  createUnit: createWarfareUnit,
  seedCompendiums: seedStarterWarfareCompendiums,
  rollStat: rollWarfareStat,
  calculateStats: calculateWarfareStats
};

export function isWarfareEnabled(gameObj = globalThis.game) {
  try {
    return Boolean(gameObj?.settings?.get?.(MODULE_ID, SETTINGS.FEATURES.WARFARE));
  } catch {
    return false;
  }
}

export function initWarfare() {
  const WarfareUnitSheet = createWarfareUnitSheetClass();
  const DocumentSheetConfig = globalThis.foundry?.applications?.apps?.DocumentSheetConfig ?? globalThis.DocumentSheetConfig;

  if (WarfareUnitSheet && DocumentSheetConfig) {
    DocumentSheetConfig.registerSheet(Actor, MODULE_ID, WarfareUnitSheet, {
      types: ["npc"],
      makeDefault: false,
      label: "Warfare Unit Card"
    });
  }

  // Re-render open Warfare Unit sheets when embedded items change
  const refreshIfWarfare = (item) => {
    if (!isWarfareEnabled()) return;
    const actor = item?.parent;
    if (!actor) return;
    if (actor.getFlag(MODULE_ID, FLAGS.WARFARE)?.isWarfareUnit) {
      actor.sheet?.render(false);
    }
  };
  Hooks.on("createItem", refreshIfWarfare);
  Hooks.on("updateItem", refreshIfWarfare);
  Hooks.on("deleteItem", refreshIfWarfare);

  // Add "Warfare Component" button to Item Sheet header (GM only)
  Hooks.on("getItemSheetHeaderButtons", (sheet, buttons) => {
    if (!isWarfareEnabled() || !game.user?.isGM) return;
    buttons.unshift({
      label: "Warfare",
      class: "warfare-component-config",
      icon: "fas fa-shield-alt",
      onclick: () => openComponentConfigDialog(sheet.item)
    });
  });

  // Add "New Warfare Unit" & "Seed Warfare" buttons in Actor Directory (GM only)
  Hooks.on("renderActorDirectory", (_app, html) => {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    const actions = root.querySelector(".header-actions");
    if (!actions) return;

    if (!isWarfareEnabled() || !game.user?.isGM) {
      actions.querySelector(".create-warfare-unit-btn")?.remove();
      actions.querySelector(".seed-warfare-packs-btn")?.remove();
      return;
    }

    if (actions.querySelector(".create-warfare-unit-btn")) return;

    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "create-warfare-unit-btn";
    createBtn.innerHTML = `<i class="fas fa-shield-alt"></i> Warfare Unit`;
    createBtn.addEventListener("click", async () => {
      const unit = await createWarfareUnit();
      unit?.sheet?.render(true);
    });

    const seedBtn = document.createElement("button");
    seedBtn.type = "button";
    seedBtn.className = "seed-warfare-packs-btn";
    seedBtn.innerHTML = `<i class="fas fa-atlas"></i> Seed Warfare`;
    seedBtn.addEventListener("click", () => seedStarterWarfareCompendiums());

    actions.appendChild(createBtn);
    actions.appendChild(seedBtn);
  });
}
