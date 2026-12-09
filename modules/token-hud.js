import { renderTokenAcBadge } from "./token-ac.js";
import { postStatCard } from "./stat-card.js";
import { promptSpellDamageTypeChoice } from "./custom-rolls.js";
import { MODULE_ID, SETTINGS, FLAGS } from "../src/constants.js";

function getSetting(key, fallback = true) {
  if (game.settings.settings.has(`${MODULE_ID}.${key}`)) {
    return game.settings.get(MODULE_ID, key);
  }
  if (game.settings.settings.has(`cheapdice.${key}`)) {
    return game.settings.get("cheapdice", key);
  }
  return fallback;
}

function getPlayerOwner(actor) {
  if (!actor || !game.users) return null;
  const ownerLevel = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
  return game.users.find(u => !u.isGM && (
    actor.testUserPermission?.(u, "OWNER") ||
    actor.ownership?.[u.id] === ownerLevel
  )) || null;
}

/**
 * Returns true when a HUD spell config originates from an item or non-slot source
 * rather than a standard spellbook/slot-casting source.
 * @param {object} rollConfig
 * @param {object|null} [actor]
 * @returns {boolean}
 */
export function isHudSpellFromItem(rollConfig, actor = null) {
  if (!rollConfig || typeof rollConfig !== "object") return false;
  if (rollConfig.hasSpellbookSource === false) return true;
  const tags = Array.isArray(rollConfig.sourceTags) ? rollConfig.sourceTags : [];
  if (tags.includes("Item") && rollConfig.hasSpellbookSource !== true) return true;
  const hasChargeId = Boolean(rollConfig.chargeSourceItemId)
    || (Array.isArray(rollConfig.chargeSourceItemIds) && rollConfig.chargeSourceItemIds.length > 0);
  if (hasChargeId && rollConfig.hasSpellbookSource !== true) return true;
  const item = rollConfig.itemId ? actor?.items?.get?.(rollConfig.itemId) : null;
  if (item && item.type !== "spell") return true;
  return false;
}

/**
 * Prepares spell slot deduction fields on a Token HUD spell rollConfig.
 * Leaves item-sourced spells untouched (neither charge nor slot deducted).
 * @param {object} rollConfig
 * @param {object} actor
 * @param {{ confirmNoSlots?: (actor: object, castLvl: number) => Promise<boolean> }} [options]
 * @returns {Promise<boolean>} true to proceed with cast, false if user cancelled
 */
export async function prepareHudSpellSlotConfig(rollConfig, actor, options = {}) {
  if (!rollConfig || !actor) return true;
  if (isHudSpellFromItem(rollConfig, actor)) return true;

  const castLvl = Number(rollConfig.castLevel ?? rollConfig.baseLevel) || 0;
  rollConfig.castLevel = castLvl;

  const isDdbSlotLinked = Boolean(actor?.getFlag?.(MODULE_ID, FLAGS.DDB_SPELL_SLOTS_ENABLED));
  if (isDdbSlotLinked || castLvl === 0) {
    rollConfig.skipSlotDeduction = true;
    return true;
  }

  const slotKey = `spell${castLvl}`;
  const currentSlotVal = Number(actor.system?.spells?.[slotKey]?.value) || 0;
  if (currentSlotVal <= 0) {
    const confirmFn = options.confirmNoSlots || (async (a, lvl) => {
      if (typeof Dialog?.confirm !== "function") return true;
      return await Dialog.confirm({
        title: "No Spell Slots Remaining",
        content: `<p><strong>${a.name}</strong> has <strong>0</strong> Level ${lvl} spell slots remaining. Cast anyway?</p>`
      });
    });
    const proceed = await confirmFn(actor, castLvl);
    if (!proceed) return false;
    rollConfig.skipSlotDeduction = true;
  }

  return true;
}

export function getButtonInfo(actor, btnNum, slotIdx, { previewAsPlayer = false } = {}) {
  // If DM is previewing Player View, check the token owner's hotbar slot
  if (previewAsPlayer) {
    const owner = getPlayerOwner(actor);
    const ownerMacroId = owner?.hotbar?.[slotIdx];
    if (ownerMacroId) {
      const ownerMacro = game.macros?.get(ownerMacroId);
      const macroSuffix = ownerMacro?.name ? ` (${ownerMacro.name})` : "";
      return {
        title: `Owner has this button assigned to a macro${macroSuffix}`,
        icon: `fas fa-square-${btnNum}`,
        name: ownerMacro?.name || `Hotbar ${slotIdx}`,
        type: "Macro"
      };
    }
  }

  // If not GM, prioritize player's hotbar slot macro
  if (!game.user?.isGM) {
    const macroId = game.user?.hotbar?.[slotIdx];
    const macro = game.macros?.get(macroId);
    if (macro) {
      return { title: `Hotbar ${slotIdx}: ${macro.name}`, icon: `fas fa-square-${btnNum}`, name: macro.name, type: "Macro" };
    }
  }

  // Assigned action on the actor (Priority for GM, Fallback for Non-GM)
  const assignedSlots = window.CustomRolls?.getProfileData?.(actor, "hudAssignedSlots")
    || (game.modules.get(MODULE_ID)?.active ? actor?.getFlag?.(MODULE_ID, "hudAssignedSlots") : null)
    || actor?.flags?.[MODULE_ID]?.hudAssignedSlots
    || actor?.flags?.cheapdice?.hudAssignedSlots
    || actor?.flags?.world?.hudAssignedSlots
    || actor?.getFlag?.("world", "hudAssignedSlots")
    || {};
  const assignment = assignedSlots[btnNum] || assignedSlots[String(btnNum)];
  if (assignment?.name) {
    const typeLabel = assignment.category === "spells" ? "Spell" : "Weapon";
    return { title: `HUD ${btnNum} (${typeLabel}): ${assignment.name}`, icon: `fas fa-square-${btnNum}`, name: assignment.name, type: typeLabel };
  }

  return { title: `Slot ${btnNum}: No action assigned`, icon: `fas fa-square-${btnNum}`, name: `Slot ${btnNum}`, type: "Empty" };
}

export async function runHudButtonSlot(actor, buttonNumber, slotIndex, token = null, { previewAsPlayer = false } = {}) {
  if (!actor && token) actor = token.actor;
  if (!actor) return;
  if (!token) {
    token = actor.token?.object || canvas.tokens?.placeables?.find(t => t.actor?.id === actor.id) || null;
  }

  // 0. DM previewing Player View: report if the player owner has a macro in this slot
  if (previewAsPlayer) {
    const owner = getPlayerOwner(actor);
    const ownerMacroId = owner?.hotbar?.[slotIndex];
    if (ownerMacroId) {
      ui.notifications.info("Owner has this button assigned to a macro.");
      return;
    }
  }

  // 1. Priority for Non-GM: User's hotbar slot macro
  if (!game.user?.isGM) {
    const macroId = game.user?.hotbar?.[slotIndex];
    const macro = game.macros?.get(macroId);
    if (macro) {
      return macro.execute({ actor: actor, token: token });
    }
  }

  // 2. Assigned action on the actor (Priority for GM, Fallback for Non-GM)
  const assignedSlots = window.CustomRolls?.getProfileData?.(actor, "hudAssignedSlots")
    || (game.modules.get(MODULE_ID)?.active ? actor?.getFlag?.(MODULE_ID, "hudAssignedSlots") : null)
    || actor?.flags?.[MODULE_ID]?.hudAssignedSlots
    || actor?.flags?.cheapdice?.hudAssignedSlots
    || actor?.flags?.world?.hudAssignedSlots
    || actor?.getFlag?.("world", "hudAssignedSlots")
    || {};
  const assignment = assignedSlots[buttonNumber] || assignedSlots[String(buttonNumber)];

  if (assignment?.name) {
    const flagKey = assignment.category === "spells" ? "spellConfigs" : "attackConfigs";
    const configs = window.CustomRolls?.getProfileData?.(actor, flagKey)
      || (game.modules.get(MODULE_ID)?.active ? actor?.getFlag?.(MODULE_ID, flagKey) : null)
      || actor?.flags?.[MODULE_ID]?.[flagKey]
      || actor?.flags?.cheapdice?.[flagKey]
      || actor?.flags?.world?.[flagKey]
      || actor?.getFlag?.("world", flagKey)
      || {};
    const config = configs[assignment.name];

    if (!config) {
      return ui.notifications.warn(`Assigned action "${assignment.name}" not found in actor configurations.`);
    }

    const socket = game.modules.get(MODULE_ID)?.api?.socket || game.modules.get("cheapdice")?.api?.socket || globalThis.attackSocket;
    if (!socket) {
      return ui.notifications.error("SocketLib handler is not initialized.");
    }

    const handler = assignment.handler || (assignment.category === "spells" ? "runSpellAttackRoll" : "runAttackRoll");
    const rollConfig = foundry.utils.deepClone(config);
    const extras = (rollConfig.additionalDamageComponents || []).filter(c => c && c.formula);
    const hasGWM = Boolean(rollConfig.hasGWM);
    const hasPiercer = Boolean(rollConfig.hasPiercer);
    const isVersatile = Boolean(rollConfig.isVersatile);
    const hasExtraAbility = Boolean(rollConfig.hasExtraAttackAbility && rollConfig.extraAttackAbility);
    const hasExtraDamageAbility = Boolean(rollConfig.hasExtraDamageAbility && rollConfig.extraDamageAbility);
    const hasSaveRider = Boolean(rollConfig.hasSaveRider);

    // If extra damage components, GWM, Versatile, or extra ability are present, prompt a quick toggle dialog
    if (extras.length > 0 || hasGWM || hasPiercer || isVersatile || hasExtraAbility || hasExtraDamageAbility || hasSaveRider) {
      let versatileHtml = "";
      if (isVersatile) {
        const vDie = rollConfig.versatileDie || "10";
        versatileHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #2b7489; padding: 4px 6px; background: rgba(43,116,137,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>Two-Handed / Versatile (d${vDie})</span>
            <input type="checkbox" id="hud-prompt-versatile" style="margin: 0;">
          </label>
        `;
      }

      let gwmHtml = "";
      if (hasGWM) {
        gwmHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #a34848; padding: 4px 6px; background: rgba(163,72,72,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>GWM / Sharpshooter (-5 / +10)</span>
            <input type="checkbox" id="hud-prompt-gwm" style="margin: 0;">
          </label>
        `;
      }

      let piercerHtml = "";
      if (hasPiercer) {
        const pLabel = rollConfig.piercerLabel || "Piercer";
        piercerHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #873e23; padding: 4px 6px; background: rgba(184,91,53,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>${pLabel} (Reroll Lowest Die)</span>
            <input type="checkbox" id="hud-prompt-piercer" style="margin: 0;">
          </label>
        `;
      }

      let extraAbilityHtml = "";
      if (hasExtraAbility) {
        const abil = rollConfig.extraAttackAbility;
        const abilMod = Number(actor.system?.abilities?.[abil]?.mod) || 0;
        const sign = abilMod >= 0 ? `+${abilMod}` : `${abilMod}`;
        const lbl = rollConfig.extraAttackAbilityLabel || "Secondary Atk Bonus";
        extraAbilityHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #4b5d88; padding: 4px 6px; background: rgba(75,93,136,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>${lbl} (${sign} ${abil.toUpperCase()})</span>
            <input type="checkbox" id="hud-prompt-extra-ability" style="margin: 0;">
          </label>
        `;
      }

      let extraDamageAbilityHtml = "";
      if (hasExtraDamageAbility) {
        const abil = rollConfig.extraDamageAbility;
        const abilMod = Number(actor.system?.abilities?.[abil]?.mod) || 0;
        const sign = abilMod >= 0 ? `+${abilMod}` : `${abilMod}`;
        const lbl = rollConfig.extraDamageAbilityLabel || "Secondary Dmg Bonus";
        extraDamageAbilityHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #82442d; padding: 4px 6px; background: rgba(130,68,45,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>${lbl} (${sign} ${abil.toUpperCase()})</span>
            <input type="checkbox" id="hud-prompt-extra-dmg-ability" style="margin: 0;">
          </label>
        `;
      }

      let saveRiderHtml = "";
      if (hasSaveRider) {
        let computedDC = 10;
        if (rollConfig.saveRiderDcType === "ability") {
          const dcAbil = rollConfig.saveRiderDcAbility || "str";
          const dcAbilMod = Number(actor.system?.abilities?.[dcAbil]?.mod) || 0;
          const pb = Number(actor.system?.attributes?.prof) || 2;
          computedDC = 8 + pb + dcAbilMod;
        } else {
          computedDC = Number(rollConfig.saveRiderDcFixed) || 13;
        }
        const saveAbil = (rollConfig.saveRiderAbility || "con").toUpperCase();
        const riderLabel = rollConfig.saveRiderLabel || "Save Rider";
        saveRiderHtml = `
          <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; font-weight: bold; color: #502772; padding: 4px 6px; background: rgba(107,63,148,0.08); border-radius: 4px; cursor: pointer; margin-bottom: 6px;">
            <span>${riderLabel} (DC ${computedDC} ${saveAbil})</span>
            <input type="checkbox" id="hud-prompt-save-rider" style="margin: 0;">
          </label>
        `;
      }

      let extrasHtml = "";
      if (extras.length > 0) {
        extrasHtml = `
          <div style="margin-bottom: 6px;">
            <span style="font-weight: 700; font-size: 0.78em; color: #4b5d88; display: block; margin-bottom: 4px;">EXTRA DAMAGE SOURCES:</span>
            <div style="display: flex; flex-direction: column; gap: 4px;">
              ${extras.map((ex, i) => `
                <label style="display: flex; justify-content: space-between; align-items: center; font-size: 0.82em; padding: 3px 6px; background: rgba(0,0,0,0.03); border: 1px solid #e0e0e0; border-radius: 4px; cursor: pointer;">
                  <span><strong>${ex.label || 'Extra ' + (i + 1)}</strong> <small style="color: #666;">(${ex.formula})</small></span>
                  <input type="checkbox" class="hud-prompt-extra" data-index="${i}" style="margin: 0;">
                </label>
              `).join("")}
            </div>
          </div>
        `;
      }

      const promptHtml = `
        <div style="font-family: inherit; padding: 4px 2px;">
          ${versatileHtml}
          ${gwmHtml}
          ${piercerHtml}
          ${extraAbilityHtml}
          ${extraDamageAbilityHtml}
          ${saveRiderHtml}
          ${extrasHtml}
        </div>
      `;

      return new Dialog({
        title: `${assignment.name}`,
        content: promptHtml,
        buttons: {
          roll: {
            icon: '<i class="fas fa-dice-d20"></i>',
            label: "Roll",
            callback: async (html) => {
              if (isVersatile && html.find("#hud-prompt-versatile").is(":checked")) {
                const vDie = rollConfig.versatileDie || "10";
                rollConfig.damageDieSize = `d${vDie}`;
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [2H]`;
              }

              if (hasGWM && html.find("#hud-prompt-gwm").is(":checked")) {
                rollConfig.attackCircumstanceModifier = (Number(rollConfig.attackCircumstanceModifier) || 0) - 5;
                rollConfig.damageModifier = (Number(rollConfig.damageModifier) || 0) + 10;
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [GWM/SS]`;
              }

              if (hasPiercer && html.find("#hud-prompt-piercer").is(":checked")) {
                rollConfig.isPiercerActive = true;
                const pLabel = (rollConfig.piercerLabel || "Piercer").trim();
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [${pLabel}]`;
              }

              if (hasExtraAbility && html.find("#hud-prompt-extra-ability").is(":checked")) {
                const abil = rollConfig.extraAttackAbility;
                const abilMod = Number(actor.system?.abilities?.[abil]?.mod) || 0;
                rollConfig.secondaryAbilityMod = abilMod;
                rollConfig.secondaryAbilityKey = abil;
                rollConfig.secondaryAbilityLabel = rollConfig.extraAttackAbilityLabel;
                const sign = abilMod >= 0 ? `+${abilMod}` : `${abilMod}`;
                const tag = rollConfig.extraAttackAbilityLabel || `${sign} ${abil.toUpperCase()}`;
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [${tag}]`;
              }

              if (hasExtraDamageAbility && html.find("#hud-prompt-extra-dmg-ability").is(":checked")) {
                const abil = rollConfig.extraDamageAbility;
                const abilMod = Number(actor.system?.abilities?.[abil]?.mod) || 0;
                rollConfig.secondaryDamageAbilityMod = abilMod;
                rollConfig.secondaryDamageAbilityKey = abil;
                rollConfig.secondaryDamageAbilityLabel = rollConfig.extraDamageAbilityLabel;
                const sign = abilMod >= 0 ? `+${abilMod}` : `${abilMod}`;
                const tag = rollConfig.extraDamageAbilityLabel || `${sign} ${abil.toUpperCase()} Dmg`;
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [${tag}]`;
              }

              if (hasSaveRider && html.find("#hud-prompt-save-rider").is(":checked")) {
                rollConfig.isSaveRiderActive = true;
                const tag = rollConfig.saveRiderLabel || "Save";
                rollConfig.chatCardTitle = `${rollConfig.chatCardTitle || assignment.name} [${tag}]`;
              }

              if (rollConfig.additionalDamageComponents) {
                html.find(".hud-prompt-extra").each(function () {
                  const idx = $(this).data("index");
                  if (extras[idx]) {
                    extras[idx].isActive = $(this).is(":checked");
                  }
                });
              }

              if (assignment.category === "spells") {
                if (!(await promptSpellDamageTypeChoice(rollConfig))) return;
                if (!(await prepareHudSpellSlotConfig(rollConfig, actor))) return;
              }

              rollConfig.targetIds = Array.from(game.user.targets).map(t => t.id);
              return await globalThis.attackSocket.executeAsGM(handler, rollConfig, actor.id, game.user.id);
            }
          },
          cancel: { label: "Cancel" }
        },
        default: "roll"
      }, { width: 310, height: "auto" }).render(true);
    }

    if (assignment.category === "spells") {
      if (!(await promptSpellDamageTypeChoice(rollConfig))) return;
      if (!(await prepareHudSpellSlotConfig(rollConfig, actor))) return;
    }

    // Capture caller's selected target IDs so GM receives them reliably
    rollConfig.targetIds = Array.from(game.user.targets).map(t => t.id);

    // Direct roll when no extras or GWM exist
    return await globalThis.attackSocket.executeAsGM(handler, rollConfig, actor.id, game.user.id);
  }

  // 3. Neither hotbar macro nor assigned action configured
  ui.notifications.info(`Button ${buttonNumber}: No action is assigned.`);
}

export const HUD_ACTION_SLOTS = [
  { num: 1, hotbar: 47 },
  { num: 2, hotbar: 48 },
  { num: 3, hotbar: 49 },
  { num: 4, hotbar: 50 }
];

function escapeHudHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Resolves the target actor for `/hud` summary whispers.
 * Prefers the currently controlled token's actor, falling back to the user's assigned character.
 * @param {{ controlledTokens?: Array<object>, userCharacter?: object|null }} [options]
 * @returns {object|null}
 */
export function resolveHudSummaryActor(options = {}) {
  const controlled = options.controlledTokens ?? globalThis.canvas?.tokens?.controlled ?? [];
  const tokenActor = controlled.find((t) => t?.actor)?.actor || null;
  if (tokenActor) return tokenActor;
  return options.userCharacter ?? globalThis.game?.user?.character ?? null;
}

/**
 * Builds an HTML summary card listing the actor's assigned HUD action slots (1-4).
 * @param {object} actor
 * @param {{ previewAsPlayer?: boolean }} [options]
 * @returns {string}
 */
export function buildHudSummaryHtml(actor, options = {}) {
  const actorName = escapeHudHtml(actor?.name || "Character");
  const rows = HUD_ACTION_SLOTS.map(({ num, hotbar }) => {
    const info = getButtonInfo(actor, num, hotbar, options);
    const isEmpty = info.type === "Empty";
    const label = isEmpty ? "Unassigned" : escapeHudHtml(info.name);
    const typeBadge = escapeHudHtml(info.type);
    const rowStyle = isEmpty
      ? "display:flex;align-items:center;justify-content:space-between;padding:4px 6px;border-radius:4px;background:rgba(0,0,0,0.04);opacity:0.65;"
      : "display:flex;align-items:center;justify-content:space-between;padding:4px 6px;border-radius:4px;background:rgba(37,99,235,0.08);";
    const badgeStyle = isEmpty
      ? "font-size:10px;padding:1px 6px;border-radius:999px;background:rgba(0,0,0,0.08);color:#555;"
      : "font-size:10px;padding:1px 6px;border-radius:999px;background:#2563eb;color:#fff;font-weight:600;";
    return `
      <div style="${rowStyle}">
        <span style="display:flex;align-items:center;gap:6px;min-width:0;">
          <strong style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:4px;background:#1e293b;color:#fff;font-size:11px;flex-shrink:0;">${num}</strong>
          <span style="font-weight:${isEmpty ? "400" : "600"};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${label}</span>
        </span>
        <span style="${badgeStyle}">${typeBadge}</span>
      </div>`;
  }).join("");

  return `
    <div class="gp-hud-summary-card" style="font-size:12px;line-height:1.35;">
      <div style="font-weight:700;margin-bottom:6px;padding-bottom:4px;border-bottom:1px solid rgba(0,0,0,0.12);">
        HUD Actions — ${actorName}
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;">
        ${rows}
      </div>
    </div>`;
}

/**
 * Whispers a private summary of HUD action slots (1-4) to the current user.
 * @param {object} [options]
 * @returns {Promise<object|null>}
 */
export async function sendHudSummaryWhisper(options = {}) {
  const user = options.user ?? globalThis.game?.user ?? null;
  const chatMessageApi = options.chatMessageApi ?? globalThis.ChatMessage;
  const uiApi = options.uiApi ?? globalThis.ui;
  const actor = options.actor ?? resolveHudSummaryActor(options);

  if (!actor) {
    uiApi?.notifications?.warn?.("Select a token or assign a character to view /hud actions.");
    return null;
  }

  if (!chatMessageApi?.create) return null;

  const speaker = chatMessageApi.getSpeaker?.({ actor }) ?? { alias: actor.name || "HUD" };
  return await chatMessageApi.create({
    user: user?.id,
    speaker,
    content: buildHudSummaryHtml(actor, options),
    whisper: user?.id ? [user.id] : []
  });
}

/**
 * Intercepts `/hud` chat messages and whispers the current HUD action assignments.
 * Returns false when handled so Foundry does not post `/hud` to public chat.
 * @param {object} chatLog
 * @param {string} message
 * @param {object} chatData
 * @param {object} [options]
 * @returns {boolean}
 */
export function handleHudChatCommand(chatLog, message, chatData, options = {}) {
  if (typeof message !== "string") return true;
  const stripped = message
    .trim()
    .replace(/^<p>\s*/i, "")
    .replace(/\s*<\/p>$/i, "")
    .trim();
  if (!/^\/hud(?:\s+.*)?$/i.test(stripped)) return true;

  void sendHudSummaryWhisper(options);
  return false;
}

export function initTokenHud() {
  if (!globalThis.__gpHudCommandRegistered && globalThis.Hooks?.on) {
    globalThis.__gpHudCommandRegistered = true;
    Hooks.on("chatMessage", handleHudChatCommand);
  }
  if (!getSetting("featureTokenHud")) return;
  if (globalThis.__gpTokenHudInitialized) return;
  globalThis.__gpTokenHudInitialized = true;

  // Allow GM to Shift+Right-Click a token to preview the Player Token HUD
  const TokenClass = foundry?.canvas?.placeables?.Token ?? globalThis.Token;
  if (TokenClass?.prototype?._onClickRight && !TokenClass.prototype._onClickRight.__gpWrapped) {
    const origOnClickRight = TokenClass.prototype._onClickRight;
    TokenClass.prototype._onClickRight = function(event) {
      const isShift = Boolean(
        event?.shiftKey ||
        event?.nativeEvent?.shiftKey ||
        event?.data?.originalEvent?.shiftKey
      );
      if (game.user?.isGM && isShift) {
        globalThis.__gpPlayerHudPreviewTokenId = this.id;
      } else {
        globalThis.__gpPlayerHudPreviewTokenId = null;
      }
      return origOnClickRight.call(this, event);
    };
    TokenClass.prototype._onClickRight.__gpWrapped = true;
  }

  Hooks.on("closeTokenHUD", () => {
    globalThis.__gpPlayerHudPreviewTokenId = null;
  });

  // 3. Token HUD adjustments
  Hooks.on("renderTokenHUD", (app, html, data) => {
    if (!getSetting("featureTokenHud")) return;
    const root = html instanceof HTMLElement ? html : (html[0] ?? html);
    if (!root) return;

    const token = canvas.tokens.get(data?._id ?? app.object?.id);
    if (!token?.actor) return;

    const isDmPlayerPreview = Boolean(
      game.user?.isGM &&
      globalThis.__gpPlayerHudPreviewTokenId &&
      globalThis.__gpPlayerHudPreviewTokenId === token.id
    );

    // Shared Button Factory helper
    const makeButton = (title, iconOrPath, onClick, imgSize = "28px") => {
      const btn = document.createElement("div");
      btn.className = "control-icon";
      btn.title = title;
      btn.style.display = "flex";
      btn.style.alignItems = "center";
      btn.style.justifyContent = "center";

      const isImage = /\.(png|svg|webp|jpg|jpeg)$/i.test(iconOrPath);
      if (isImage) {
        btn.innerHTML = `<img src="${iconOrPath}" style="width: ${imgSize} !important; height: ${imgSize} !important; min-width: ${imgSize} !important; min-height: ${imgSize} !important; max-width: none !important; max-height: none !important; object-fit: contain; pointer-events: none; margin: 0; padding: 0;" />`;
      } else {
        btn.innerHTML = `<i class="${iconOrPath}" style="line-height: 1; margin: 0; padding: 0;"></i>`;
      }

      btn.addEventListener("click", onClick);
      return btn;
    };

    // Helper: Hotbar Slot Runner
    const runHotbarSlot = (slotIndex) => {
      if (isDmPlayerPreview) {
        ui.notifications.info("This is assigned to Owner's hotbar slots 1-3.");
        return;
      }
      const macroId = game.user.hotbar[slotIndex];
      const macro = game.macros.get(macroId);
      if (macro) {
        macro.execute({ actor: token.actor, token: token });
      } else {
        ui.notifications.info(`Hotbar slot ${slotIndex} is empty.`);
      }
    };

    // Condition Submenu Styling (GM + Player)
    const statusPalette = root.querySelector(".status-effects");
    if (statusPalette) {
      statusPalette.style.background = "rgba(0, 0, 0, 0.85)";
      statusPalette.style.border = "1px solid #7a7971";
      statusPalette.style.borderRadius = "5px";
      statusPalette.style.height = "auto";
      statusPalette.style.maxHeight = "400px";
      statusPalette.style.overflowY = "auto";
      statusPalette.style.padding = "6px";

      if (!statusPalette.querySelector(".clear-all-effects-btn")) {
        const clearBtn = document.createElement("div");
        clearBtn.className = "control-icon effect-control clear-all-effects-btn";
        clearBtn.title = "Clear All Conditions";
        clearBtn.style.display = "flex";
        clearBtn.style.alignItems = "center";
        clearBtn.style.justifyContent = "center";
        clearBtn.style.cursor = "pointer";
        clearBtn.style.border = "1px solid #7a7971";
        clearBtn.style.borderRadius = "4px";
        clearBtn.style.margin = "2px";
        clearBtn.innerHTML = '<i class="fas fa-trash-can" style="color: #e74c3c;"></i>';

        clearBtn.addEventListener("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          const effectIds = token.actor.effects.map(e => e.id);
          if (effectIds.length > 0) {
            await token.actor.deleteEmbeddedDocuments("ActiveEffect", effectIds);
          }
        });

        statusPalette.prepend(clearBtn);
      }
    }

    // GM Specific Layout
    if (game.user.isGM && !isDmPlayerPreview) {
      const colLeft = root.querySelector(".col.left") || root.querySelector(".left");
      const colRight = root.querySelector(".col.right") || root.querySelector(".right");
      if (!colRight) return;

      // GM Cleanup: Left Column (lock button, settings cog)
      if (colLeft) {
        colLeft.querySelectorAll('.control-icon[data-action="locked"], [data-action="locked"]').forEach(el => el.remove());
        // Hide the config cog instead of removing it from the DOM, so modules (like Hide NPC Names) that anchor to it don't crash
        colLeft.querySelectorAll('.control-icon[data-action="config"], [data-action="config"]').forEach(el => {
          el.style.display = "none";
        });
      }

      // GM Cleanup: Right Column (movement palette, default target button)
      colRight.querySelectorAll('[data-palette="movementActions"], [data-action="togglePalette"][data-palette="movementActions"]').forEach(el => el.remove());
      colRight.querySelectorAll('.control-icon[data-action="target"], [data-action="target"]').forEach(el => el.remove());

      // Hide NPC Names: Let module manage its own button and logic if installed and active.
      // If the module is active and inserted its button into the HUD, make sure it is visible.
      const hnnModuleActive = Boolean(game.modules.get("hide-npc-names")?.active);
      if (hnnModuleActive) {
        const existingHnnBtn = root.querySelector('[data-action="toggleActorHidden"], .hide-npc-name-btn, [data-action="hide-npc-names"]');
        if (existingHnnBtn) {
          existingHnnBtn.style.display = "flex";
        }
      }

      // AC Toggle Button
      if (getSetting("featureTokenAc") && !colRight.querySelector(".ac-toggle-btn")) {
        const isAcVisible = Boolean(
          token.document.getFlag(MODULE_ID, FLAGS.SHOW_AC) ??
          token.document.getFlag("world", "showAC")
        );

        const acToggleBtn = document.createElement("div");
        acToggleBtn.className = `control-icon ac-toggle-btn ${isAcVisible ? "active" : ""}`;
        acToggleBtn.title = isAcVisible ? "AC Override: Visible (Click to Hide)" : "AC Override: Hidden (Click to Show)";
        acToggleBtn.style.display = "flex";
        acToggleBtn.style.alignItems = "center";
        acToggleBtn.style.justifyContent = "center";
        acToggleBtn.innerHTML = '<i class="fas fa-shield-halved" style="line-height: 1; margin: 0; padding: 0;"></i>';

        acToggleBtn.addEventListener("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();

          const currentState = Boolean(
            token.document.getFlag(MODULE_ID, FLAGS.SHOW_AC) ??
            token.document.getFlag("world", "showAC")
          );
          const newState = !currentState;
          await token.document.setFlag(MODULE_ID, FLAGS.SHOW_AC, newState);
          renderTokenAcBadge(token);
          app.render();
        });

        colRight.appendChild(acToggleBtn);
      }

      // GM Quick Actions Flyout Button (under AC, flies right)
      if (!colRight.querySelector(".gm-flyout-parent")) {
        const flyoutWrapper = document.createElement("div");
        flyoutWrapper.className = "control-icon gm-flyout-parent";
        flyoutWrapper.title = "GM Quick Actions";
        flyoutWrapper.style.display = "flex";
        flyoutWrapper.style.alignItems = "center";
        flyoutWrapper.style.justifyContent = "center";
        flyoutWrapper.style.position = "relative";
        flyoutWrapper.innerHTML = '<i class="fas fa-ellipsis" style="line-height: 1; margin: 0; padding: 0;"></i>';

        const flyoutMenu = document.createElement("div");
        flyoutMenu.style.cssText = `
        display: none;
        position: absolute;
        left: 50px;
        top: 0;
        flex-direction: row;
        gap: 5px;
        background: rgba(0, 0, 0, 0.85);
        border: 1px solid #7a7971;
        border-radius: 5px;
        padding: 4px;
        z-index: 100;
        white-space: nowrap;
      `;

        flyoutWrapper.addEventListener("click", (e) => {
          e.stopPropagation();
          const isOpen = flyoutMenu.style.display === "flex";
          flyoutMenu.style.display = isOpen ? "none" : "flex";
        });

        // Disposition Switcher
        const dispositionConfig = {
          [-1]: { label: "Hostile", icon: "fa-solid fa-face-angry", color: "#e74c3c" },
          [0]: { label: "Neutral", icon: "fa-solid fa-face-meh", color: "#f1c40f" },
          [1]: { label: "Friendly", icon: "fa-solid fa-face-smile", color: "#2ecc71" }
        };

        const currentDisp = token.document.disposition in dispositionConfig ? token.document.disposition : 0;
        const currentMeta = dispositionConfig[currentDisp];

        const dispositionBtn = makeButton(
          `Disposition: ${currentMeta.label} (Click to Cycle)`,
          currentMeta.icon,
          async (e) => {
            e.preventDefault();
            e.stopPropagation();

            const cycleMap = { [-1]: 0, [0]: 1, [1]: -1 };
            const nextDisp = cycleMap[token.document.disposition] ?? 0;

            await token.document.update({ disposition: nextDisp });
            app.render();
          }
        );

        const dispIcon = dispositionBtn.querySelector("i");
        if (dispIcon) dispIcon.style.color = currentMeta.color;
        flyoutMenu.appendChild(dispositionBtn);

        // Button 2: D20 Test (Dice Stuff)
        const d20Btn = makeButton(
          "Dice Stuff",
          "docs/assets/fvtt.png",
          (e) => {
            e.preventDefault();
            e.stopPropagation();
            window.CustomRolls?.openD20DialogV2();
          },
          "32px"
        );
        flyoutMenu.appendChild(d20Btn);

        // Button 3: Post Stat Card
        const statCardBtn = makeButton(
          "Post Stat Card",
          "fas fa-id-card",
          (e) => {
            e.preventDefault();
            e.stopPropagation();
            postStatCard(token);
          }
        );
        flyoutMenu.appendChild(statCardBtn);

        flyoutWrapper.appendChild(flyoutMenu);
        colRight.appendChild(flyoutWrapper);
      }

      return;
    }

    // Player Code (Non-GM)
    if (!token.actor.isOwner) return;

    const elevationTargets = root.querySelectorAll(
      '.control-icon[data-action="elevation"], input[name="elevation"], .attribute.elevation, [data-action="elevation"]'
    );
    elevationTargets.forEach(el => {
      const wrapper = el.closest('.control-icon') || el.closest('.attribute') || el;
      wrapper.remove();
    });

    const movementTargets = root.querySelectorAll(
      '[data-palette="movementActions"], [data-action="togglePalette"][data-palette="movementActions"]'
    );
    movementTargets.forEach(el => el.remove());

    const lockTargets = root.querySelectorAll(
      '.control-icon[data-action="locked"], [data-action="locked"]'
    );
    lockTargets.forEach(el => {
      const wrapper = el.closest('.control-icon') || el;
      wrapper.remove();
    });

    root.querySelector('.control-icon[data-action="sort"]')?.remove();
    root.querySelector('.control-icon[data-action="combat"]')?.remove();

    const colLeft = root.querySelector(".col.left");
    const colRight = root.querySelector(".col.right");
    const colMiddle = root.querySelector(".col.middle");
    if (!colLeft || !colRight || !colMiddle) return;

    root.querySelectorAll([
      ".gp-player-hud-item",
      ".quick-hp-row",
      '.control-icon[title="Dice Stuff"]',
      '.control-icon[title="Raise Hand"]',
      '.control-icon[title="Lower Hand"]',
      '.control-icon[title="Measure Distance"]',
      '.control-icon[title="Quick Hotbar"]',
      '.control-icon[title="Quick Menu"]',
      ".left-flyout-parent",
      '.control-icon[title^="Hotbar "]',
      '.control-icon[title^="HUD "]',
      '.control-icon[title^="Slot "]'
    ].join(", ")).forEach((el) => el.remove());
    const appendPlayerHudItem = (parent, el) => {
      el.classList.add("gp-player-hud-item");
      parent.appendChild(el);
      return el;
    };

    root.querySelector('.control-icon[data-action="target"]')?.remove();

    const d20Btn = makeButton(
      "Dice Stuff",
      "docs/assets/fvtt.png",
      () => {
        window.CustomRolls?.openD20DialogV2();
      },
      "32px"
    );
    appendPlayerHudItem(colLeft, d20Btn);

    const isRaised = Boolean(token.handRaised);
    const handBtn = makeButton(isRaised ? "Lower Hand" : "Raise Hand", "fas fa-hand-paper", async () => {
      token.handRaised = !token.handRaised;
      const actorName = token.actor?.name || token.name || "Someone";
      const actionText = token.handRaised ? "raised their hand" : "lowered their hand";

      if (token.handRaised) {
        game.macros.getName("Raise Hand")?.execute({ actor: token.actor, token: token });
      } else {
        game.macros.getName("Lower Hand")?.execute({ actor: token.actor, token: token });
      }

      const gmUsers = game.users?.filter(u => u.isGM) || [];
      const whisperRecipients = new Set([...gmUsers.map(u => u.id), game.user?.id].filter(Boolean));

      await ChatMessage.create({
        content: `<strong>${actorName}</strong> ${actionText}.`,
        whisper: Array.from(whisperRecipients),
        speaker: ChatMessage.getSpeaker ? ChatMessage.getSpeaker({ token: token.document || token, actor: token.actor }) : undefined
      });

      app.render();
    });
    if (isRaised) handBtn.classList.add("active");
    appendPlayerHudItem(colLeft, handBtn);

    const measureBtn = makeButton("Measure Distance", "fas fa-ruler", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const currentlyRuler = ui.controls.tool?.name === "ruler";

      if (currentlyRuler) {
        canvas.controls.ruler?.reset();
        const tokenSelectBtn = document.querySelector('#controls ol.sub-controls li[data-tool="select"]')
          || document.querySelector('#controls ol.main-controls li[data-control="token"]');
        if (tokenSelectBtn) {
          tokenSelectBtn.click();
        } else {
          ui.controls.render(true, { controls: "token", tool: "select" });
        }
        token.control({ releaseOthers: true });
        measureBtn.classList.remove("active");
      } else {
        const rulerBtn = document.querySelector('#controls ol.main-controls li[data-control="controls"]')
          || document.querySelector('#controls ol.sub-controls li[data-tool="ruler"]');
        if (rulerBtn) {
          rulerBtn.click();
          const subRuler = document.querySelector('#controls ol.sub-controls li[data-tool="ruler"]');
          if (subRuler) subRuler.click();
        } else {
          ui.controls.render(true, { controls: "controls", tool: "ruler" });
        }
        measureBtn.classList.add("active");
      }
    });

    if (ui.controls.tool?.name === "ruler") {
      measureBtn.classList.add("active");
    }
    appendPlayerHudItem(colLeft, measureBtn);

    // Spell Save DC for owned tokens
    const actorSystem = token.actor?.system;
    const hasSpellcasting = Boolean(actorSystem?.attributes?.spellcasting);
    const rawDC = actorSystem?.attributes?.spell?.dc ?? actorSystem?.attributes?.spelldc;

    if (hasSpellcasting && rawDC && rawDC > 0) {
      colMiddle.querySelector(".spell-dc")?.remove();

      const dcBadge = document.createElement("div");
      dcBadge.className = "attribute spell-dc";
      dcBadge.title = "Spell Save DC";
      dcBadge.style.cssText = `
        position: absolute;
        top: -38px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(0, 0, 0, 0.85);
        border: 1px solid #7a7971;
        border-radius: 4px;
        color: #fff;
        padding: 2px 7px;
        font-size: 18px;
        font-weight: bold;
        line-height: 1.2;
        pointer-events: none;
        white-space: nowrap;
        box-shadow: 0 2px 4px rgba(0,0,0,0.5);
        z-index: 100;
      `;
      dcBadge.innerHTML = `<i class="fas fa-wand-magic-sparkles" style="margin-right: 4px;"></i>${rawDC}`;
      colMiddle.appendChild(dcBadge);
    }

    const allInputs = Array.from(colMiddle.querySelectorAll('.attribute input'));
    const bottomInput = allInputs[allInputs.length - 1];
    const hpContainer = bottomInput?.closest('.attribute');

    if (hpContainer) {
      const isDdbHpLinked = Boolean(token.actor?.getFlag?.(MODULE_ID, FLAGS.DDB_HP_ENABLED));
      const ddbHpLockTooltip = "HP editing is disabled while D&D Beyond sync is on so sheets don't desync. Update HP on D&D Beyond.";

      if (bottomInput && isDdbHpLinked) {
        bottomInput.disabled = true;
        bottomInput.readOnly = true;
        bottomInput.style.opacity = "0.55";
        bottomInput.style.cursor = "not-allowed";
        bottomInput.setAttribute("data-tooltip", ddbHpLockTooltip);
        bottomInput.title = ddbHpLockTooltip;
      }

      const btnRow = document.createElement("div");
      btnRow.className = "quick-hp-row";
      btnRow.style.cssText = `
      position: absolute;
      bottom: -42px;
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      gap: 3px;
      z-index: 100;
      pointer-events: auto;
      ${isDdbHpLinked ? "opacity: 0.45; cursor: not-allowed;" : ""}
    `;
      if (isDdbHpLinked) {
        btnRow.setAttribute("data-tooltip", ddbHpLockTooltip);
        btnRow.title = ddbHpLockTooltip;
      }

      const createHpBtn = (delta, label) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = label;
        btn.disabled = isDdbHpLinked;
        btn.title = isDdbHpLinked ? ddbHpLockTooltip : `${delta > 0 ? "Heal" : "Damage"} ${Math.abs(delta)}`;
        if (isDdbHpLinked) btn.setAttribute("data-tooltip", ddbHpLockTooltip);
        btn.style.cssText = `
        width: 36px;
        height: 28px;
        line-height: 26px;
        font-size: 15px;
        font-weight: bold;
        padding: 0;
        margin: 0;
        cursor: ${isDdbHpLinked ? "not-allowed" : "pointer"};
        background: rgba(0, 0, 0, 0.85);
        color: #fff;
        border: 1px solid #7a7971;
        border-radius: 3px;
      `;

        const applyChange = async (event) => {
          event.preventDefault();
          event.stopPropagation();

          const actor = token.actor;
          if (!actor || actor.getFlag?.(MODULE_ID, FLAGS.DDB_HP_ENABLED)) return;

          let currentHp = Number(actor.system.attributes?.hp?.value ?? 0);
          const maxHp = Number(actor.system.attributes?.hp?.max ?? 0);
          let currentTemp = Number(actor.system.attributes?.hp?.temp ?? 0);

          const actorUpdates = {};

          if (delta < 0) {
            let dmg = Math.abs(delta);
            if (currentTemp > 0) {
              const absorbed = Math.min(currentTemp, dmg);
              currentTemp -= absorbed;
              dmg -= absorbed;
              actorUpdates["system.attributes.hp.temp"] = currentTemp;
            }
            if (dmg > 0) {
              currentHp = Math.max(0, currentHp - dmg);
              actorUpdates["system.attributes.hp.value"] = currentHp;
            }
          } else if (delta > 0) {
            currentHp = Math.clamp(currentHp + delta, 0, maxHp);
            actorUpdates["system.attributes.hp.value"] = currentHp;
          }

          if (Object.keys(actorUpdates).length > 0) {
            await actor.update(actorUpdates);
          }
          if (bottomInput) bottomInput.value = currentHp;
        };

        btn.addEventListener("mousedown", (e) => e.stopPropagation());
        btn.addEventListener("mouseup", applyChange);
        return btn;
      };

      btnRow.appendChild(createHpBtn(-10, "-10"));
      btnRow.appendChild(createHpBtn(-5, "-5"));
      btnRow.appendChild(createHpBtn(-1, "-1"));
      btnRow.appendChild(createHpBtn(1, "+1"));
      btnRow.appendChild(createHpBtn(5, "+5"));
      btnRow.appendChild(createHpBtn(10, "+10"));
      hpContainer.appendChild(btnRow);
    }

    const leftFlyoutWrapper = document.createElement("div");
    leftFlyoutWrapper.className = "control-icon left-flyout-parent";
    leftFlyoutWrapper.title = "Quick Menu";
    leftFlyoutWrapper.innerHTML = '<i class="fas fa-ellipsis"></i>';
    leftFlyoutWrapper.style.position = "relative";

    const leftFlyout = document.createElement("div");
    leftFlyout.style.cssText = `
    display: none;
    position: absolute;
    right: 50px;
    top: 0;
    flex-direction: row;
    gap: 5px;
    background: rgba(0, 0, 0, 0.85);
    border: 1px solid #7a7971;
    border-radius: 5px;
    padding: 4px;
    z-index: 100;
    white-space: nowrap;
  `;

    leftFlyoutWrapper.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = leftFlyout.style.display === "flex";
      leftFlyout.style.display = isOpen ? "none" : "flex";
    });

    leftFlyout.appendChild(makeButton("Hotbar Slot 1", "fas fa-dice-one", () => runHotbarSlot(1)));
    leftFlyout.appendChild(makeButton("Hotbar Slot 2", "fas fa-dice-two", () => runHotbarSlot(2)));
    leftFlyout.appendChild(makeButton("Hotbar Slot 3", "fas fa-dice-three", () => runHotbarSlot(3)));

    leftFlyoutWrapper.appendChild(leftFlyout);
    appendPlayerHudItem(colLeft, leftFlyoutWrapper);

    const previewOpts = { previewAsPlayer: isDmPlayerPreview };
    const b1 = getButtonInfo(token.actor, 1, 47, previewOpts);
    const b2 = getButtonInfo(token.actor, 2, 48, previewOpts);
    const b3 = getButtonInfo(token.actor, 3, 49, previewOpts);
    const b4 = getButtonInfo(token.actor, 4, 50, previewOpts);

    appendPlayerHudItem(colRight, makeButton(b1.title, b1.icon, () => runHudButtonSlot(token.actor, 1, 47, token, previewOpts)));
    appendPlayerHudItem(colRight, makeButton(b2.title, b2.icon, () => runHudButtonSlot(token.actor, 2, 48, token, previewOpts)));
    appendPlayerHudItem(colRight, makeButton(b3.title, b3.icon, () => runHudButtonSlot(token.actor, 3, 49, token, previewOpts)));
    appendPlayerHudItem(colRight, makeButton(b4.title, b4.icon, () => runHudButtonSlot(token.actor, 4, 50, token, previewOpts)));
  });
}
