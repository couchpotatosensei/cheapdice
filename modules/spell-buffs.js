// =============================================================================
// SPELL BUFFS REGISTRY & VALIDATION
// Reusable interactive buff spell definitions, eligibility checks, and card UI.
// =============================================================================

import { MODULE_ID } from "../src/constants.js";
import { unwrapCollection, unwrapFirst } from "./spell-adapter.js";

const ARMOR_TYPES = new Set(["light", "medium", "heavy"]);
const UNARMORED_AC_CALCS = new Set([
  "unarmoredBarb",
  "unarmoredMonk",
  "draconic",
  "natural",
  "mage"
]);
const UNARMORED_FEATURE_NAMES = [
  "unarmored defense",
  "draconic resilience"
];

/**
 * Registry of supported interactive buff spells, keyed by lowercase spell name.
 */
export const SPELL_BUFF_REGISTRY = {
  "mage armor": {
    key: "mage-armor",
    spellName: "Mage Armor",
    effectName: "Mage Armor",
    icon: "icons/magic/defensive/shield-barrier-blue.webp",
    faIcon: "fa-shield-alt",
    color: "#2b6cb0",
    bg: "rgba(43, 108, 176, 0.12)",
    buttonLabel: "Apply Mage Armor (AC 13 + DEX)",
    expiresOnLongRest: true,
    changes: [
      {
        key: "system.attributes.ac.calc",
        mode: 5, // CONST.ACTIVE_EFFECT_MODES.OVERRIDE
        value: "mage",
        priority: 20
      }
    ],
    rules: {
      requireUnarmored: true,
      disallowUnarmoredDefense: true
    }
  },
  "shield": {
    key: "shield",
    spellName: "Shield",
    effectName: "Shield",
    icon: "icons/magic/defensive/shield-barrier-glowing-triangle-blue.webp",
    faIcon: "fa-shield-alt",
    color: "#1d4ed8",
    bg: "rgba(29, 78, 216, 0.12)",
    buttonLabel: "Apply Shield (+5 AC)",
    autoApplyOnCast: true,
    selfOnly: true,
    expiresOnTurnStart: true,
    expiresOnLongRest: true,
    durationRounds: 1,
    changes: [
      {
        key: "system.attributes.ac.bonus",
        mode: 2, // CONST.ACTIVE_EFFECT_MODES.ADD
        value: "+5",
        priority: 20
      }
    ],
    rules: {}
  },
  "shield of faith": {
    key: "shield-of-faith",
    spellName: "Shield of Faith",
    effectName: "Shield of Faith",
    icon: "icons/magic/defensive/shield-barrier-blue.webp",
    faIcon: "fa-shield-alt",
    color: "#0f766e",
    bg: "rgba(15, 118, 110, 0.12)",
    buttonLabel: "Apply Shield of Faith (+2 AC)",
    expiresOnLongRest: true,
    durationSeconds: 600,
    changes: [
      {
        key: "system.attributes.ac.bonus",
        mode: 2, // CONST.ACTIVE_EFFECT_MODES.ADD
        value: "+2",
        priority: 20
      }
    ],
    rules: {}
  }
};

/**
 * Normalize a spell name for registry lookup (strips parenthetical edition/level tags).
 * @param {string} spellName
 * @returns {string}
 */
export function normalizeBuffSpellName(spellName) {
  return String(spellName || "")
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Look up a spell buff configuration by spell name or buff key.
 * @param {string} nameOrKey
 * @returns {object|null}
 */
export function getSpellBuffConfig(nameOrKey) {
  const norm = normalizeBuffSpellName(nameOrKey);
  if (!norm) return null;
  if (SPELL_BUFF_REGISTRY[norm]) return SPELL_BUFF_REGISTRY[norm];
  for (const cfg of Object.values(SPELL_BUFF_REGISTRY)) {
    if (cfg.key === norm) return cfg;
  }
  return null;
}

/**
 * Find an existing active effect for the given buff on an actor.
 * @param {object} actor
 * @param {object} buffConfig
 * @returns {object|null}
 */
export function findExistingSpellBuffEffect(actor, buffConfig) {
  if (!actor || !buffConfig) return null;
  const effects = unwrapCollection(actor.effects);
  const targetName = String(buffConfig.effectName || buffConfig.spellName || "").toLowerCase();
  for (const eff of effects) {
    if (!eff) continue;
    const flagKey = eff.getFlag?.(MODULE_ID, "spellBuffKey")
      || eff.flags?.[MODULE_ID]?.spellBuffKey
      || eff.flags?.cheapdice?.spellBuffKey;
    if (flagKey && flagKey === buffConfig.key) return eff;
    const effName = String(eff.name || eff.label || "").toLowerCase().trim();
    if (targetName && effName === targetName && !eff.disabled) return eff;
  }
  return null;
}

/**
 * Validate whether an actor can receive (or toggle off) a spell buff.
 * Enforces 5e rules such as no equipped armor and no Barbarian/Monk Unarmored Defense.
 * @param {object} actor
 * @param {object|string} buffOrName
 * @returns {{ valid: boolean, alreadyActive?: boolean, existingEffect?: object|null, reason?: string }}
 */
export function validateSpellBuffTarget(actor, buffOrName, options = {}) {
  const buffConfig = typeof buffOrName === "string" ? getSpellBuffConfig(buffOrName) : buffOrName;
  if (!actor || !buffConfig) {
    return { valid: false, reason: "Invalid actor or spell buff configuration." };
  }

  const existingEffect = findExistingSpellBuffEffect(actor, buffConfig);
  if (existingEffect) {
    const existingSourceId = String(
      existingEffect.getFlag?.(MODULE_ID, "sourceActorId")
      || existingEffect.flags?.[MODULE_ID]?.sourceActorId
      || existingEffect.flags?.cheapdice?.sourceActorId
      || ""
    );
    const requesterCasterId = String(options?.casterActorId || "");
    if (requesterCasterId && existingSourceId !== requesterCasterId) {
      return {
        valid: false,
        alreadyActive: true,
        existingEffect,
        reason: `${actor.name} already benefits from ${buffConfig.spellName} and cannot gain it from another source.`
      };
    }
    return { valid: true, alreadyActive: true, existingEffect };
  }

  const items = unwrapCollection(actor.items);
  const rules = buffConfig.rules || {};

  if (rules.requireUnarmored) {
    for (const item of items) {
      if (!item || item.type !== "equipment") continue;
      if (item.system?.equipped !== true) continue;
      const armorType = unwrapFirst(item.system?.type?.value, "").toLowerCase().trim();
      if (ARMOR_TYPES.has(armorType)) {
        return {
          valid: false,
          reason: `${actor.name} is wearing armor (${item.name}) and cannot benefit from ${buffConfig.spellName}.`
        };
      }
    }
  }

  if (rules.disallowUnarmoredDefense) {
    const acCalc = unwrapFirst(actor.system?.attributes?.ac?.calc, "").trim();
    if (acCalc && UNARMORED_AC_CALCS.has(acCalc)) {
      return {
        valid: false,
        reason: `${actor.name} already uses an unarmored or special AC calculation (${acCalc}) and cannot benefit from ${buffConfig.spellName}.`
      };
    }

    for (const item of items) {
      if (!item || item.type !== "feat") continue;
      const featName = String(item.name || "").toLowerCase().trim();
      if (UNARMORED_FEATURE_NAMES.some((n) => featName.includes(n))) {
        return {
          valid: false,
          reason: `${actor.name} has ${item.name} and cannot benefit from ${buffConfig.spellName}.`
        };
      }
    }
  }

  return { valid: true, alreadyActive: false, existingEffect: null };
}

/**
 * Create the Active Effect for a validated spell buff on an actor.
 * @param {object} actor
 * @param {object} buffConfig
 * @returns {Promise<void>}
 */
async function createSpellBuffEffect(actor, buffConfig, options = {}) {
  const expiresOnLongRest = buffConfig.expiresOnLongRest !== false;
  const expiresOnTurnStart = Boolean(buffConfig.expiresOnTurnStart);
  const sourceActorId = String(options?.casterActorId || actor.id || "");
  let duration = {};
  if (Number(buffConfig.durationRounds) > 0) {
    duration = { rounds: Number(buffConfig.durationRounds) };
  } else if (Number(buffConfig.durationSeconds) > 0) {
    duration = { seconds: Number(buffConfig.durationSeconds) };
  }

  const effectData = {
    name: buffConfig.effectName || buffConfig.spellName,
    img: buffConfig.icon || "icons/magic/defensive/shield-barrier-blue.webp",
    origin: actor.uuid || undefined,
    duration,
    changes: Array.isArray(buffConfig.changes) ? buffConfig.changes.map((c) => ({ ...c })) : [],
    flags: {
      [MODULE_ID]: {
        spellBuffKey: buffConfig.key,
        expiresOnLongRest,
        expiresOnTurnStart,
        sourceActorId
      }
    }
  };

  if (typeof actor.createEmbeddedDocuments === "function") {
    await actor.createEmbeddedDocuments("ActiveEffect", [effectData]);
  }
}

/**
 * Apply a spell buff Active Effect on an actor without toggling it off if already active.
 * @param {object} actor
 * @param {object|string} buffOrName
 * @param {object} [options={}]
 * @returns {Promise<{ action: "applied"|"already-active"|"blocked", summary: string }>}
 */
export async function applySpellBuffOnActor(actor, buffOrName, options = {}) {
  const buffConfig = typeof buffOrName === "string" ? getSpellBuffConfig(buffOrName) : buffOrName;
  const check = validateSpellBuffTarget(actor, buffConfig, options);
  if (!check.valid) {
    return { action: "blocked", summary: check.reason || "Target is not eligible." };
  }
  if (check.alreadyActive && check.existingEffect) {
    return { action: "already-active", summary: `${buffConfig.spellName} is already active` };
  }
  await createSpellBuffEffect(actor, buffConfig, options);
  return { action: "applied", summary: `gained ${buffConfig.spellName}` };
}

/**
 * Apply or remove a spell buff Active Effect on an actor.
 * @param {object} actor
 * @param {object|string} buffOrName
 * @param {object} [options={}]
 * @returns {Promise<{ action: "applied"|"removed"|"blocked", summary: string }>}
 */
export async function toggleSpellBuffOnActor(actor, buffOrName, options = {}) {
  const buffConfig = typeof buffOrName === "string" ? getSpellBuffConfig(buffOrName) : buffOrName;
  const check = validateSpellBuffTarget(actor, buffConfig, options);
  if (!check.valid) {
    return { action: "blocked", summary: check.reason || "Target is not eligible." };
  }

  if (check.alreadyActive && check.existingEffect) {
    if (typeof check.existingEffect.delete === "function") {
      await check.existingEffect.delete();
    } else if (typeof actor.deleteEmbeddedDocuments === "function" && check.existingEffect.id) {
      await actor.deleteEmbeddedDocuments("ActiveEffect", [check.existingEffect.id]);
    }
    return { action: "removed", summary: `removed ${buffConfig.spellName}` };
  }

  await createSpellBuffEffect(actor, buffConfig, options);
  return { action: "applied", summary: `gained ${buffConfig.spellName}` };
}

/**
 * Remove flagged spell buffs on an actor matching a flag predicate.
 * @param {object} actor
 * @param {(modFlags: object, eff: object) => boolean} shouldRemove
 * @returns {Promise<string[]>}
 */
async function clearFlaggedSpellBuffs(actor, shouldRemove) {
  if (!actor) return [];
  const effects = unwrapCollection(actor.effects);
  const toRemove = [];
  for (const eff of effects) {
    if (!eff) continue;
    const modFlags = eff.flags?.[MODULE_ID] || eff.flags?.cheapdice || {};
    const buffKey = eff.getFlag?.(MODULE_ID, "spellBuffKey") || modFlags?.spellBuffKey;
    if (!buffKey) continue;
    if (shouldRemove(modFlags, eff)) {
      toRemove.push(eff);
    }
  }
  if (toRemove.length === 0) return [];

  const removedNames = toRemove.map((e) => e.name || e.label || "Spell Buff");
  const ids = toRemove.map((e) => e.id).filter(Boolean);
  if (ids.length > 0 && typeof actor.deleteEmbeddedDocuments === "function") {
    await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
  } else {
    for (const eff of toRemove) {
      if (typeof eff.delete === "function") await eff.delete();
    }
  }
  return removedNames;
}

/**
 * Remove all active spell buffs on an actor that expire on a long rest.
 * @param {object} actor
 * @returns {Promise<string[]>} Names of removed effects
 */
export async function clearLongRestSpellBuffs(actor) {
  return clearFlaggedSpellBuffs(actor, (modFlags) => modFlags?.expiresOnLongRest !== false);
}

/**
 * Remove all active spell buffs on an actor that expire at the start of their turn.
 * @param {object} actor
 * @returns {Promise<string[]>} Names of removed effects
 */
export async function clearTurnStartSpellBuffs(actor) {
  return clearFlaggedSpellBuffs(actor, (modFlags, eff) => {
    const flagVal = eff.getFlag?.(MODULE_ID, "expiresOnTurnStart");
    return Boolean(flagVal ?? modFlags?.expiresOnTurnStart);
  });
}

/**
 * Build interactive toggle button HTML for a supported buff spell card.
 * @param {string} spellName
 * @param {object} [options={}]
 * @returns {string}
 */
export function buildSpellBuffButtonHtml(spellName, options = {}) {
  const cfg = getSpellBuffConfig(spellName);
  if (!cfg) return "";
  const safeSpell = String(cfg.spellName).replace(/"/g, "&quot;");
  const safeCasterId = String(options?.casterActorId || "").replace(/"/g, "&quot;");
  const safeItemId = String(options?.itemId || "").replace(/"/g, "&quot;");
  const label = cfg.buttonLabel || `Apply ${cfg.spellName}`;

  return `
    <div style="margin-top: 6px;">
      <button type="button" class="cheapdice-spell-buff-btn"
        data-buff-key="${cfg.key}"
        data-spell-name="${safeSpell}"
        data-caster-actor-id="${safeCasterId}"
        data-item-id="${safeItemId}"
        data-default-label="${label}"
        data-default-color="${cfg.color}"
        data-default-bg="${cfg.bg}"
        data-default-icon="${cfg.faIcon}"
        style="width: 100%; padding: 5px 8px; border-radius: 4px; border: 1px solid ${cfg.color}; background: ${cfg.bg}; color: ${cfg.color}; font-weight: 700; font-size: 0.84em; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px;">
        <i class="fas ${cfg.faIcon}"></i> ${label}
      </button>
    </div>
  `;
}
