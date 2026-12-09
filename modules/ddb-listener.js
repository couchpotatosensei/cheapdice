// =============================================================================
// CHEAP DICE: D&D BEYOND GAME LOG LISTENER
// Bridges D&D Beyond campaign rolls into Foundry using Cheap Dice custom cards.
// =============================================================================

import { MODULE_ID, SETTINGS, FLAGS } from "../src/constants.js";
import { buildSpellRidersHtml, getCardDispositionWrapper, injectD20IntoRoll, injectDiceIntoRoll } from "./socket-handlers.js";
import { buildSpellConfigFromItem } from "./custom-rolls.js";
import { getSpellQuirk } from "./spell-adapter.js";
import { applySpellBuffOnActor, buildSpellBuffButtonHtml, getSpellBuffConfig } from "./spell-buffs.js";

const DDB_WS_BASE_URL = "wss://game-log-api-live.dndbeyond.com/v1";
const recentCrossSourceRolls = new Map();

const MAX_RECENT_DIAG_ROLLS = 25;
function createEmptyDdbDiagnostics() {
  return {
    startedAt: Date.now(),
    lastPacketAt: null,
    reconnects: 0,
    sources: { ddb: 0, beyond20Ws: 0, beyond20Chat: 0 },
    outcomes: { hijacked: 0, fallback: 0, deduped: 0, dropped: 0 },
    recentRolls: []
  };
}
let ddbDiagnostics = createEmptyDdbDiagnostics();

function recordDdbDiagnosticRoll(roll, outcome, sourceOverride = null, reason = "") {
  const src = sourceOverride || (roll?.source === "beyond20" ? "beyond20Ws" : (roll?.source || "ddb"));
  if (outcome && Object.prototype.hasOwnProperty.call(ddbDiagnostics.outcomes, outcome)) {
    ddbDiagnostics.outcomes[outcome] += 1;
  }
  ddbDiagnostics.recentRolls.push({
    time: new Date().toLocaleTimeString(),
    source: src,
    characterName: roll?.characterName || "",
    actionName: roll?.actionName || "",
    rollType: roll?.rollType || "",
    damageType: roll?.pairedDamage?.damageType || roll?.damageType || "",
    total: roll?.total ?? null,
    outcome,
    ...(reason ? { reason } : {})
  });
  if (ddbDiagnostics.recentRolls.length > MAX_RECENT_DIAG_ROLLS) {
    ddbDiagnostics.recentRolls.splice(0, ddbDiagnostics.recentRolls.length - MAX_RECENT_DIAG_ROLLS);
  }
}

/**
 * Returns a snapshot of DDB/Beyond20 listener diagnostics for console troubleshooting.
 * @returns {object}
 */
export function getDdbDiagnosticsStats() {
  return {
    startedAt: new Date(ddbDiagnostics.startedAt).toISOString(),
    lastPacketAt: ddbDiagnostics.lastPacketAt ? new Date(ddbDiagnostics.lastPacketAt).toISOString() : null,
    connectedCampaigns: activeClient ? activeClient.getConnectedCampaignIds() : [],
    reconnects: ddbDiagnostics.reconnects,
    sources: { ...ddbDiagnostics.sources },
    outcomes: { ...ddbDiagnostics.outcomes },
    recentCount: ddbDiagnostics.recentRolls.length
  };
}

/**
 * Returns recent intercepted DDB/Beyond20 rolls (newest first) for `console.table()`.
 * @param {number} [limit=15]
 * @returns {Array<object>}
 */
export function getRecentDdbRolls(limit = 15) {
  const n = Math.max(1, Number(limit) || 15);
  return ddbDiagnostics.recentRolls.slice(-n).reverse();
}

/**
 * Resets DDB/Beyond20 session diagnostic counters and recent roll history.
 */
export function resetDdbDiagnostics() {
  ddbDiagnostics = createEmptyDdbDiagnostics();
}

/**
 * Escapes HTML special characters to prevent markup injection.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const DND5E_SKILLS = new Set([
  "acrobatics", "animal handling", "arcana", "athletics", "deception",
  "history", "insight", "intimidation", "investigation", "medicine",
  "nature", "perception", "performance", "persuasion", "religion",
  "sleight of hand", "stealth", "survival"
]);

/**
 * Normalizes DDB rollType / rollKind strings into Cheap Dice categories.
 * @param {string} rawType
 * @returns {"attack" | "damage" | "heal" | "save" | "check" | "skill" | "initiative" | "spell" | "other"}
 */
const DND5E_DAMAGE_TYPES = new Set([
  "acid", "bludgeoning", "cold", "fire", "force", "lightning",
  "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"
]);

export function normalizeDdbRollType(rawType) {
  const t = String(rawType || "").toLowerCase().trim();
  if (t === "to hit" || t === "attack") return "attack";
  if (t === "heal" || t === "healing") return "heal";
  if (t === "damage" || t.endsWith(" damage") || DND5E_DAMAGE_TYPES.has(t)) return "damage";
  if (t === "save" || t === "saving throw") return "save";
  if (t === "skill") return "skill";
  if (t === "check" || t === "ability") return "check";
  if (t === "initiative") return "initiative";
  if (t === "spell") return "spell";
  return "other";
}

/**
 * Normalizes DDB rollKind strings into Cheap Dice roll modes.
 * @param {string} rawKind
 * @returns {"normal" | "advantage" | "disadvantage"}
 */
export function normalizeDdbRollMode(rawKind) {
  const k = String(rawKind || "").toLowerCase().trim();
  if (k === "advantage") return "advantage";
  if (k === "disadvantage") return "disadvantage";
  return "normal";
}

/**
 * Pure parser: converts a raw D&D Beyond Game Log WebSocket message into
 * an array of normalized Cheap Dice roll objects.
 *
 * @param {object|string} rawEvent
 * @returns {Array<object>}
 */
export function parseDdbGameLogEvent(rawEvent) {
  let evt = rawEvent;
  if (typeof evt === "string") {
    try {
      evt = JSON.parse(evt);
    } catch {
      return [];
    }
  }
  if (!evt || typeof evt !== "object") return [];

  // DDB wraps live messages under eventType === "dice/roll/fulfilled" (or similar)
  // Beyond20 (with DDB Digital Dice off) posts "custom/beyond20/roll" onto the same Game Log WebSocket
  if (typeof evt.data === "string") {
    try {
      evt = { ...evt, data: JSON.parse(evt.data) };
    } catch {
      // keep original evt if data is not JSON
    }
  }
  const eventType = String(evt.eventType || evt.type || "").toLowerCase();
  if (eventType === "custom/beyond20/roll" || (String(evt.source || "").toLowerCase() === "beyond20" && (evt.data?.render || evt.data?.request))) {
    return parseBeyond20WebSocketEvent(evt);
  }
  if (
    eventType
    && (
      eventType.includes("deferred")
      || eventType.includes("pending")
      || (!eventType.includes("dice/roll") && !eventType.includes("roll/fulfilled"))
    )
  ) {
    return [];
  }

  const data = evt.data || evt;
  let rolls = Array.isArray(data.rolls) ? data.rolls : [];
  if (rolls.length === 0) return [];

  // Beyond20 digital-dice overrides (`__b20Override__: true`) split "Roll Twice" / Adv / Disadv
  // d20s into two separate 1d20 entries inside `data.rolls`; merge them into one dual-d20 roll.
  if (data.__b20Override__ && rolls.length >= 2) {
    const isSingleD20Roll = (entry) => {
      const sets = Array.isArray(entry?.diceNotation?.set) ? entry.diceNotation.set : [];
      if (sets.length !== 1) return false;
      const s = sets[0];
      const dieStr = String(s?.dieType || "").toLowerCase();
      return dieStr === "d20" && Array.isArray(s?.dice) && s.dice.length === 1;
    };
    if (
      isSingleD20Roll(rolls[0])
      && isSingleD20Roll(rolls[1])
      && normalizeDdbRollType(rolls[0].rollType) === normalizeDdbRollType(rolls[1].rollType)
    ) {
      const r0 = rolls[0];
      const r1 = rolls[1];
      const d0 = r0.diceNotation.set[0].dice[0];
      const d1 = r1.diceNotation.set[0].dice[0];
      const val0 = Number(d0?.dieValue ?? d0?.value ?? 0);
      const mergedRoll = {
        ...r0,
        diceNotation: {
          ...(r0.diceNotation || {}),
          set: [{
            count: 2,
            dieType: "d20",
            operation: 0,
            dice: [d0, d1]
          }]
        },
        result: {
          ...(r0.result || {}),
          values: [val0]
        }
      };
      rolls = [mergedRoll, ...rolls.slice(2)];
    }
  }

  const characterName = evt.context?.name || data.context?.name || data.characterName || "D&D Beyond Character";
  const ddbCharacterId = String(evt.entityId || data.entityId || "");
  const actionName = data.action || evt.context?.action || "Roll";
  const rawId = data.id || data.rollId || evt.id || evt.messageId || `${ddbCharacterId}_${actionName}_${rolls[0]?.result?.total ?? ""}`;

  return rolls.map((r, index) => {
    let rollType = normalizeDdbRollType(r.rollType);
    const cleanAction = String(actionName || "")
      .replace(/\s*\([+-]?\d+\)\s*$/g, "")
      .toLowerCase()
      .trim();
    if (rollType === "check" && DND5E_SKILLS.has(cleanAction)) {
      rollType = "skill";
    } else if (cleanAction.includes("saving throw") || cleanAction.endsWith(" save")) {
      rollType = "save";
    } else if (cleanAction.includes("initiative")) {
      rollType = "initiative";
    } else if (cleanAction === "roll" || cleanAction === "manual roll" || cleanAction === "dice roll") {
      rollType = "other";
    }

    const rollMode = normalizeDdbRollMode(r.rollKind);
    const sets = Array.isArray(r.diceNotation?.set) ? r.diceNotation.set : [];
    const constant = Number(r.result?.constant ?? r.diceNotation?.constant ?? 0) || 0;

    const allDice = [];
    const d20Values = [];
    const formulaParts = [];

    for (const s of sets) {
      const dieStr = String(s.dieType || "d20").trim().toLowerCase();
      const numMatch = dieStr.match(/\d+/);
      const dieType = numMatch ? `d${numMatch[0]}` : "d20";
      const count = Number(s.count || (Array.isArray(s.dice) ? s.dice.length : 1)) || 1;
      formulaParts.push(`${count}${dieType}`);

      const diceList = Array.isArray(s.dice) ? s.dice : [];
      for (const d of diceList) {
        const dStr = String(d.dieType || dieType).trim().toLowerCase();
        const dMatch = dStr.match(/\d+/);
        const dDieType = dMatch ? `d${dMatch[0]}` : dieType;
        const val = Number(d.dieValue ?? d.value ?? 0);
        allDice.push({
          dieType: dDieType,
          dieValue: val
        });
        if (dDieType === "d20") {
          d20Values.push(val);
        }
      }
    }

    const keptValues = Array.isArray(r.result?.values) ? r.result.values.map(Number) : [];
    if (allDice.length === 0 && keptValues.length > 0) {
      const defaultDieType = formulaParts[0]?.replace(/^\d+/, "") || "d20";
      for (const val of keptValues) {
        allDice.push({ dieType: defaultDieType, dieValue: val });
        if (defaultDieType === "d20") d20Values.push(val);
      }
    }
    const keptD20 = d20Values.length > 0
      ? (keptValues.length > 0 ? keptValues[0] : (rollMode === "disadvantage" ? Math.min(...d20Values) : Math.max(...d20Values)))
      : null;

    // Mark dropped dice for advantage/disadvantage display
    let keptUsed = false;
    const annotatedDice = allDice.map((d) => {
      if (d.dieType === "d20" && d20Values.length > 1 && keptD20 !== null) {
        if (!keptUsed && d.dieValue === keptD20) {
          keptUsed = true;
          return { ...d, dropped: false };
        }
        return { ...d, dropped: true };
      }
      return { ...d, dropped: false };
    });

    const isCrit = rollType === "attack" && keptD20 === 20;
    const isFumble = rollType === "attack" && keptD20 === 1;

    let total = Number(r.result?.total);
    if (!Number.isFinite(total)) {
      const diceSum = annotatedDice
        .filter((d) => !d.dropped)
        .reduce((sum, d) => sum + d.dieValue, 0);
      total = diceSum + constant;
    }

    const modStr = constant > 0 ? ` + ${constant}` : constant < 0 ? ` - ${Math.abs(constant)}` : "";
    const formula = `${formulaParts.join(" + ") || "1d20"}${modStr}`;

    const rawCastLevel = Number(
      r.castLevel ?? r.spellLevel ?? r.castAtLevel ?? r.slotLevel ?? r.level
      ?? data.castLevel ?? data.spellLevel ?? data.castAtLevel ?? data.slotLevel ?? data.level
      ?? evt.context?.castLevel ?? evt.context?.spellLevel ?? 0
    ) || null;

    return {
      id: `${rawId}-${index}`,
      messageId: rawId,
      source: "ddb",
      characterName,
      ddbCharacterId,
      actionName,
      rollType,
      rollMode,
      dice: annotatedDice,
      d20Values,
      keptD20,
      isCrit,
      isFumble,
      modifier: constant,
      total,
      formula,
      resultText: r.result?.text || `${total}`,
      damageType: r.damageType || "",
      ...(rawCastLevel ? { castLevel: rawCastLevel } : {})
    };
  });
}

function extractBeyond20WebSocketCells(renderHtml) {
  const cells = [];
  const html = String(renderHtml || "");
  if (!html) return cells;

  // Match each .beyond20-roll-cell or .beyond20-roll-damage (or fall back to the whole renderHtml if no cells)
  const cellMatches = [];
  const cellStartRegex = /<div\b[^>]*class=(["'])[^"']*\b(?:beyond20-roll-cell|beyond20-roll-damage)\b[^"']*\1[^>]*>/gi;
  let m;
  let prevEnd = 0;
  while ((m = cellStartRegex.exec(html)) !== null) {
    const startIdx = m.index;
    let depth = 0;
    let endIdx = html.length;
    const tagRegex = /<\/?div\b[^>]*>/gi;
    tagRegex.lastIndex = startIdx;
    let tm;
    while ((tm = tagRegex.exec(html)) !== null) {
      if (tm[0].startsWith("</")) {
        depth -= 1;
        if (depth <= 0) {
          endIdx = tm.index + tm[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }
    cellMatches.push({
      seg: html.slice(startIdx, endIdx),
      prefix: html.slice(prevEnd, startIdx)
    });
    prevEnd = endIdx;
    cellStartRegex.lastIndex = endIdx;
  }

  const segments = cellMatches.length > 0 ? cellMatches : [{ seg: html, prefix: "" }];
  for (const { seg, prefix } of segments) {
    const totalMatch = seg.match(/class=(["'])[^"']*\bbeyond20-roll-value\b[^"']*\1[^>]*>([\s\S]*?)<\/(?:span|div)>/i);
    const formulaMatch = seg.match(/class=(["'])[^"']*\bbeyond20-roll-formula\b[^"']*\1[^>]*>([\s\S]*?)<\/(?:div|span)>/i);
    const labelMatch = seg.match(/class=(["'])[^"']*\bbeyond20-roll-(?:label|title|name|type|damage-type)\b[^"']*\1[^>]*>([\s\S]*?)<\/[^>]+>/i)
      || seg.match(/<b\b[^>]*>([\s\S]*?)<\/b>/i)
      || prefix.match(/class=(["'])[^"']*\bbeyond20-(?:roll-name|roll-title|sub-header|roll-label)\b[^"']*\1[^>]*>([\s\S]*?)<\/[^>]+>/i);

    const dice = [];
    const diceGroupRegex = /class=(["'])(?:[^"']*\s)?beyond20-roll-dice(?:\s[^"']*)?\1[^>]*>([\s\S]*?)(?=<div\b[^>]*class=(["'])(?:[^"']*\s)?beyond20-roll-dice(?:\s[^"']*)?\3|$)/gi;
    let gm;
    while ((gm = diceGroupRegex.exec(seg)) !== null) {
      const groupHtml = gm[2];
      const dfMatch = groupHtml.match(/class=(["'])[^"']*\bbeyond20-roll-dice-formula\b[^"']*\1[^>]*>([\s\S]*?)<\/(?:div|span)>/i);
      const dfText = dfMatch ? stripHtmlTags(dfMatch[2]) : "";
      const dieMatch = dfText.match(/d(\d+)/i);
      const dieType = dieMatch ? `d${dieMatch[1]}` : "d20";

      const resRegex = /<span\b([^>]*)class=(["'])([^"']*\bbeyond20-roll-die-result\b[^"']*)\2([^>]*)>([\s\S]*?)<\/span>/gi;
      let rm;
      while ((rm = resRegex.exec(groupHtml)) !== null) {
        const cls = rm[3] || "";
        const val = Number(stripHtmlTags(rm[5]));
        if (!Number.isFinite(val)) continue;
        const dropped = /\b(?:discarded|dropped)\b/i.test(cls);
        dice.push({ dieType, dieValue: val, dropped });
      }
    }

    const attrTexts = [];
    const attrRegex = /\b(?:data-original-title|title|aria-label)=(["'])([^"']+)\1/gi;
    let am;
    while ((am = attrRegex.exec(seg)) !== null) {
      attrTexts.push(am[2]);
    }

    const total = totalMatch ? Number(stripHtmlTags(totalMatch[2])) : NaN;
    const formula = formulaMatch ? stripHtmlTags(formulaMatch[2]) : "";
    const label = labelMatch ? stripHtmlTags(labelMatch[2] ?? labelMatch[1]) : "";
    const damageType = extractBeyond20DamageType(`${label} ${formula}`)
      || extractBeyond20DamageType(stripHtmlTags(seg))
      || extractBeyond20DamageType(attrTexts.join(" "));
    if (dice.length > 0 || Number.isFinite(total)) {
      cells.push({ total, formula, dice, label, damageType });
    }
  }

  return cells;
}

const BEYOND20_ABILITY_MAP = {
  str: "str", strength: "str",
  dex: "dex", dexterity: "dex",
  con: "con", constitution: "con",
  int: "int", intelligence: "int",
  wis: "wis", wisdom: "wis",
  cha: "cha", charisma: "cha"
};

function extractBeyond20DamageType(text, req = {}) {
  const findInText = (raw) => {
    const str = String(raw || "").toLowerCase();
    if (!str) return "";
    for (const dmgType of DND5E_DAMAGE_TYPES) {
      const regex = new RegExp(`\\b${dmgType}\\b`, "i");
      if (regex.test(str)) return dmgType;
    }
    return "";
  };

  const explicit = String(
    req?.["damage-type"]
    ?? req?.damageType
    ?? ""
  ).toLowerCase().trim();
  if (explicit && DND5E_DAMAGE_TYPES.has(explicit)) return explicit;

  const listCandidates = [
    req?.["damage-types"],
    req?.damageTypes,
    req?.damages
  ];
  for (const cand of listCandidates) {
    if (Array.isArray(cand)) {
      for (const entry of cand) {
        const val = Array.isArray(entry) ? entry.join(" ") : (typeof entry === "object" && entry ? `${entry.type || ""} ${entry.damageType || ""}` : String(entry || ""));
        const found = findInText(val);
        if (found) return found;
      }
    } else if (typeof cand === "string") {
      const found = findInText(cand);
      if (found) return found;
    }
  }

  const subtitleFound = findInText(`${req?.subtitle || ""} ${req?.name || ""} ${req?.title || ""}`);
  if (subtitleFound) return subtitleFound;

  return findInText(text);
}

function extractBeyond20SaveInfo(req = {}, htmlContent = "") {
  let saveDC = Number(req?.["save-dc"] ?? req?.saveDC ?? req?.dc ?? req?.spell?.dc ?? 0) || null;
  const rawAbil = String(req?.["save-ability"] ?? req?.saveAbility ?? req?.ability ?? req?.save ?? "").toLowerCase().trim();
  let saveAbility = BEYOND20_ABILITY_MAP[rawAbil] || "";

  const plain = stripHtmlTags(htmlContent);
  if (plain) {
    if (!saveDC || !saveAbility) {
      const dcFirst = plain.match(/\bDC\s*(\d+)\s+(str(?:ength)?|dex(?:terity)?|con(?:stitution)?|int(?:elligence)?|wis(?:dom)?|cha(?:risma)?)\b/i);
      if (dcFirst) {
        if (!saveDC) saveDC = Number(dcFirst[1]) || null;
        if (!saveAbility) saveAbility = BEYOND20_ABILITY_MAP[dcFirst[2].toLowerCase()] || "";
      }
    }
    if (!saveDC || !saveAbility) {
      const abilFirst = plain.match(/\b(str(?:ength)?|dex(?:terity)?|con(?:stitution)?|int(?:elligence)?|wis(?:dom)?|cha(?:risma)?)\s+(?:saving\s+throw|save)\s*(?:\(\s*)?DC\s*(\d+)/i);
      if (abilFirst) {
        if (!saveAbility) saveAbility = BEYOND20_ABILITY_MAP[abilFirst[1].toLowerCase()] || "";
        if (!saveDC) saveDC = Number(abilFirst[2]) || null;
      }
    }
    if (!saveDC) {
      const dcOnly = plain.match(/\bDC\s*(\d+)\b/i);
      if (dcOnly) saveDC = Number(dcOnly[1]) || null;
    }
  }

  return {
    ...(saveDC ? { saveDC } : {}),
    ...(saveAbility ? { saveAbility } : {})
  };
}

function mergeBeyond20AttackAndDamage(results) {
  if (!Array.isArray(results) || results.length < 2) return results;
  if (results[0]?.rollType !== "attack") return results;
  const trailing = results.slice(1);
  if (!trailing.every((r) => r?.rollType === "damage")) return results;

  const normalTrailing = trailing.filter((r) => !r?.isCritDamage);
  const dmgPool = normalTrailing.length > 0 ? normalTrailing : trailing;

  const roundClean = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);
  const combinedDice = dmgPool.flatMap((d) => Array.isArray(d.dice) ? d.dice : []);
  const totalSum = roundClean(dmgPool.reduce((sum, d) => sum + (Number(d.total) || 0), 0));
  const modSum = roundClean(dmgPool.reduce((sum, d) => sum + (Number(d.modifier) || 0), 0));
  const formula = dmgPool.map((d) => d.formula).filter(Boolean).join(" + ");
  const primaryDamageType = dmgPool.find((d) => d.damageType)?.damageType || "";

  const mergedAttack = {
    ...results[0],
    pairedDamage: {
      dice: combinedDice,
      total: totalSum,
      formula,
      modifier: modSum,
      ...(primaryDamageType ? { damageType: primaryDamageType } : {}),
      components: dmgPool.map((d) => ({
        dice: d.dice || [],
        total: d.total,
        formula: d.formula,
        modifier: d.modifier,
        damageType: d.damageType || ""
      }))
    }
  };
  return [mergedAttack];
}

/**
 * Parses a Beyond20 `custom/beyond20/roll` event received over the D&D Beyond Game Log WebSocket.
 * @param {object} evt
 * @returns {Array<object>}
 */
export function parseBeyond20WebSocketEvent(evt) {
  if (!evt || typeof evt !== "object") return [];
  const data = evt.data || {};
  const req = data.request || {};
  const renderHtml = String(data.render || "");
  const rawId = String(evt.id || `b20-ws-${Date.now()}`);

  const characterName = String(
    req.character?.name
    || evt.context?.name
    || "D&D Beyond Character"
  ).trim();
  const ddbCharacterId = String(evt.entityId || req.character?.id || "");
  const rawTitle = String(
    req.name
    || req.spell?.name
    || req.weapon?.name
    || req.title
    || ""
  ).trim();
  const actionName = cleanBeyond20ActionName(rawTitle || "Roll");
  const rawMod = Number(req.modifier);
  const castLevel = Number(req.castLevel ?? req.spellLevel ?? req["spell-level"] ?? req.level ?? 0) || null;
  const saveMeta = extractBeyond20SaveInfo(req, renderHtml);

  // Map Beyond20 advantage enum: 3 = Advantage, 4 = Disadvantage, 6 = Super Advantage, 7 = Super Disadvantage, 0/1 = Normal/Double
  const advCode = Number(req.advantage);
  let rollMode = "normal";
  if (advCode === 3 || advCode === 6 || req.advantage === true) rollMode = "advantage";
  else if (advCode === 4 || advCode === 7) rollMode = "disadvantage";

  let cells = extractBeyond20WebSocketCells(renderHtml);
  if (cells.length === 0 && renderHtml) {
    cells = extractBeyond20HtmlBlocks(renderHtml).map((b) => ({
      total: b.total,
      formula: b.formula,
      dice: b.dice,
      label: b.label || "",
      damageType: b.damageType || ""
    }));
  }
  if (cells.length === 0) return [];

  // Check if leading cells are d20 rolls for the primary test (Beyond20 "Roll Twice" / Advantage / Disadvantage)
  const isPureD20Cell = (c) => c.dice.length >= 1 && c.dice.every((d) => d.dieType === "d20");
  let leadingD20Count = 0;
  if (cells.length >= 2 && isPureD20Cell(cells[0]) && isPureD20Cell(cells[1])) {
    leadingD20Count = 2;
    while (leadingD20Count < cells.length && isPureD20Cell(cells[leadingD20Count])) {
      leadingD20Count += 1;
    }
  }

  const results = [];
  if (leadingD20Count >= 2) {
    const d20Cells = cells.slice(0, leadingD20Count);
    const d20List = d20Cells.flatMap((c) => c.dice.map((d) => d.dieValue));
    const keptVal = rollMode === "disadvantage"
      ? Math.min(...d20List)
      : (rollMode === "advantage" ? Math.max(...d20List) : d20List[0]);
    let keptIdx = d20Cells.findIndex((c) => c.dice.some((d) => d.dieValue === keptVal));
    if (keptIdx < 0) keptIdx = 0;

    const keptCell = d20Cells[keptIdx];
    const mod = Number.isFinite(rawMod)
      ? rawMod
      : (Number.isFinite(keptCell.total) ? keptCell.total - keptVal : 0);
    const combinedDice = d20List.map((val, idx) => ({
      dieType: "d20",
      dieValue: val,
      dropped: rollMode === "normal" ? idx !== 0 : idx !== d20List.indexOf(keptVal)
    }));

    const rollType = inferBeyond20RollType(req.type || "", actionName, true, req);
    results.push(finalizeBeyond20Roll({
      id: `${rawId}-0`,
      messageId: rawId,
      characterName,
      ddbCharacterId,
      actionName,
      rollType,
      rollMode,
      dice: combinedDice,
      total: Number.isFinite(keptCell.total) ? keptCell.total : keptVal + mod,
      formula: keptCell.formula || req.roll || "1d20",
      modifier: mod,
      damageType: extractBeyond20DamageType("", req),
      castLevel
    }));
  }

  const remainingStart = leadingD20Count >= 2 ? leadingD20Count : 0;
  for (let i = remainingStart; i < cells.length; i += 1) {
    const cell = cells[i];
    const hasD20 = cell.dice.length > 0
      ? cell.dice.some((d) => d.dieType === "d20")
      : /\bd20\b/i.test(cell.formula || req.roll || "");
    const cellTypeHint = (i > 0 && !hasD20) ? "damage" : (req.type || "");
    const rollType = inferBeyond20RollType(cell.label || cellTypeHint, actionName, hasD20, req);
    const mod = (i === 0 && Number.isFinite(rawMod)) ? rawMod : undefined;
    const damageType = cell.damageType || extractBeyond20DamageType(`${cell.label || ""} ${cell.formula || ""}`, req);
    results.push(finalizeBeyond20Roll({
      id: `${rawId}-${i}`,
      messageId: rawId,
      characterName,
      ddbCharacterId,
      actionName,
      rollType,
      rollMode,
      dice: cell.dice,
      total: cell.total,
      formula: cell.formula || req.roll || "1d20",
      modifier: mod,
      damageType,
      castLevel,
      isCritDamage: /\bcrit(?:ical)?\b/i.test(cell.label || ""),
      ...(rollType === "damage" ? saveMeta : {})
    }));
  }

  return mergeBeyond20AttackAndDamage(results);
}

function stripHtmlTags(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function inferBeyond20RollType(rawLabel, actionName, hasD20, flags = {}) {
  const label = String(rawLabel || "").toLowerCase().trim();
  const action = String(actionName || "").toLowerCase().trim();
  const flagType = String(flags.type || flags.rollType || flags.request?.type || "").toLowerCase().trim();
  const combined = `${flagType} ${label} ${action}`.trim();

  if (/\bheal(?:ing)?\b/.test(label) || /\bheal(?:ing)?\b/.test(flagType)) return "heal";
  if (/\b(?:damage|dmg|crit(?:ical)?\s*damage)\b/.test(label) || /\bdamage\b/.test(flagType)) return "damage";
  if (/\b(?:to\s*hit|attack)\b/.test(label) || /\battack\b/.test(flagType)) {
    return hasD20 ? "attack" : "damage";
  }
  if (/\binitiative\b/.test(combined)) return "initiative";
  if (/\b(?:saving\s*throw|death-save|save)\b/.test(combined)) return "save";
  if (DND5E_SKILLS.has(action) || DND5E_SKILLS.has(label) || /\bskill\b/.test(combined)) return "skill";
  if (flagType === "ability" || /\b(?:ability\s*check|check)\b/.test(combined)) return "check";
  if (flagType === "custom") return hasD20 ? "other" : "damage";
  if (/\bspell\b/.test(flagType) && hasD20) return "attack";
  if (hasD20 && action && !["roll", "manual roll", "dice roll", "custom roll"].includes(action)) {
    return "attack";
  }
  return hasD20 ? "other" : "damage";
}

function cleanBeyond20ActionName(rawTitle) {
  let cleaned = String(rawTitle || "").trim();
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned
      .replace(/\s*\((?:attack|to\s*hit|damage|healing|heal|save|saving\s*throw|check|skill|initiative|advantage|disadvantage|normal|crit|critical)\)\s*$/i, "")
      .replace(/\s*\((?:2-handed|two-handed|one-handed|versatile|ranged|melee)\)\s*$/i, "")
      .replace(/\s*\([+-]\d+\)\s*$/i, "")
      .replace(/\s*-\s*(?:to\s*hit|attack|damage|healing|2-handed|two-handed|one-handed|versatile)\s*$/i, "")
      .trim();
  } while (cleaned !== prev);
  return cleaned || "Roll";
}

function normalizeCrossSourceActionKey(actionName) {
  return cleanBeyond20ActionName(actionName)
    .replace(/\s*\([^)]*\)\s*$/g, "")
    .replace(/\s*:\s*(?:attack|to\s*hit|damage|healing|heal|save|saving\s*throw|check)\s*$/i, "")
    .replace(/\s+(?:saving\s*throw|save|check|attack|damage)\s*$/i, "")
    .toLowerCase()
    .replace(/[\s\-_']/g, "") || "roll";
}

function buildCrossSourceKeys(roll, actor = null) {
  const charKeys = new Set();
  if (actor?.id) charKeys.add(`actor:${String(actor.id).trim().toLowerCase()}`);
  if (roll?.ddbCharacterId) charKeys.add(`ddb:${String(roll.ddbCharacterId).trim().toLowerCase()}`);
  if (roll?.characterName) {
    const normName = String(roll.characterName).replace(/[\u2018\u2019]/g, "'").trim().toLowerCase();
    if (normName) charKeys.add(`name:${normName}`);
  }
  if (charKeys.size === 0) charKeys.add("unknown");

  const actionKey = normalizeCrossSourceActionKey(roll?.actionName);
  const rawType = String(roll?.rollType || "roll").toLowerCase();
  const typeGroup = (rawType === "attack" || rawType === "spell")
    ? "attack"
    : (rawType === "damage" || rawType === "heal")
      ? rawType
      : "d20";
  const suffixes = new Set([typeGroup]);
  if (Number.isFinite(Number(roll?.total))) suffixes.add(String(Number(roll.total)));
  if (roll?.pairedDamage && Number.isFinite(Number(roll.pairedDamage.total))) {
    suffixes.add(String(Number(roll.pairedDamage.total)));
  }

  const keys = [];
  for (const ck of charKeys) {
    for (const suf of suffixes) {
      keys.push(`${ck}_${actionKey}_${suf}`);
    }
    if (Number.isFinite(Number(roll?.total))) {
      const numTotal = Number(roll.total);
      keys.push(`${ck}_any_${numTotal}`);
      const truncTotal = Math.trunc(numTotal);
      if (truncTotal !== numTotal) {
        keys.push(`${ck}_any_${truncTotal}`);
      }
    }
  }
  return keys;
}

function hasRecentMatchingChatMessage(roll, actor = null, dedupeKeys = null, windowMs = 10000) {
  const msgs = (typeof game !== "undefined" && game.messages)
    ? (Array.isArray(game.messages.contents) ? game.messages.contents : Array.from(game.messages.values?.() || []))
    : [];
  if (msgs.length === 0) return false;

  const keys = dedupeKeys || buildCrossSourceKeys(roll, actor);
  const keySet = new Set(keys);
  const now = Date.now();
  const actionKey = normalizeCrossSourceActionKey(roll?.actionName);
  const rollTotal = Number(roll?.total);
  const recentSlice = msgs.slice(-15);

  const curSource = roll?.source || "ddb";
  const curMessageId = String(roll?.id || roll?.messageId || "");

  for (let i = recentSlice.length - 1; i >= 0; i -= 1) {
    const msg = recentSlice[i];
    if (!msg) continue;
    const ts = Number(msg.timestamp || 0);
    if (ts > 0 && (now - ts) > windowMs) continue;

    const modFlags = msg.flags?.[MODULE_ID];
    const msgKeys = modFlags?.ddbDedupeKeys;
    const msgSource = modFlags?.ddbSource || "";
    const msgMessageId = String(modFlags?.ddbMessageId || "");

    if (Array.isArray(msgKeys) && msgKeys.some((k) => keySet.has(k))) {
      // Cross-source echoes are suppressed within 10s; same-source rolls are only suppressed on identical roll/message ID
      if (!msgSource || msgSource !== curSource || (curMessageId && msgMessageId && curMessageId === msgMessageId)) {
        return true;
      }
      continue;
    }

    // Also match hijacked Cheap Dice cards (which don't carry ddbDedupeKeys)
    if (!modFlags?.ddbRoll && actor?.id && msg.speaker?.actor === actor.id && Number.isFinite(rollTotal)) {
      const msgContentNorm = String(msg.content || "").replace(/<[^>]*>/g, " ").toLowerCase().replace(/[\s\-_']/g, "");
      const hasAction = actionKey && msgContentNorm.includes(actionKey);
      const hasTotal = Array.isArray(msg.rolls) && msg.rolls.some((r) => Number(r?.total) === rollTotal);
      if (hasAction && hasTotal) return true;
    }
  }
  return false;
}

function detectBeyond20RollMode(textHint, formula, d20Values, flags = {}) {
  const hint = `${String(textHint || "")} ${String(flags.rollMode || flags.rollKind || "")}`.toLowerCase();
  const f = String(formula || "").toLowerCase();
  const advFlag = flags.advantage ?? flags.request?.advantage;
  const advNum = Number(advFlag);
  if (
    advNum === 3
    || advNum === 6
    || advFlag === true
    || (hint.includes("advantage") && !hint.includes("disadvantage"))
    || /\b\d*d20k?h\d*\b/.test(f)
  ) {
    return "advantage";
  }
  if (advNum === 4 || advNum === 7 || hint.includes("disadvantage") || /\b\d*d20k?l\d*\b/.test(f)) {
    return "disadvantage";
  }
  return "normal";
}

function finalizeBeyond20Roll({
  id,
  messageId,
  characterName,
  ddbCharacterId,
  actionName,
  rollType,
  rollMode,
  dice,
  total,
  formula,
  modifier,
  damageType = "",
  castLevel,
  saveDC,
  saveAbility,
  isCritDamage = false
}) {
  const d20Values = dice.filter((d) => d.dieType === "d20").map((d) => d.dieValue);
  const keptD20Dice = dice.filter((d) => d.dieType === "d20" && !d.dropped);
  const keptD20 = keptD20Dice.length > 0
    ? keptD20Dice[0].dieValue
    : (d20Values.length > 0
      ? (rollMode === "disadvantage" ? Math.min(...d20Values) : Math.max(...d20Values))
      : null);

  let keptUsed = false;
  const annotatedDice = dice.map((d) => {
    if (d.dieType === "d20" && d20Values.length > 1 && keptD20 !== null) {
      if (d.dropped) return d;
      if (!keptUsed && d.dieValue === keptD20) {
        keptUsed = true;
        return { ...d, dropped: false };
      }
      return { ...d, dropped: true };
    }
    return { ...d, dropped: Boolean(d.dropped) };
  });

  const keptDiceSum = annotatedDice
    .filter((d) => !d.dropped)
    .reduce((sum, d) => sum + d.dieValue, 0);
  const roundClean = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);
  const rawResolvedTotal = Number.isFinite(Number(total)) ? Number(total) : keptDiceSum + (Number(modifier) || 0);
  const resolvedTotal = roundClean(rawResolvedTotal);
  const rawResolvedMod = Number.isFinite(Number(modifier))
    ? Number(modifier)
    : (annotatedDice.length > 0 ? resolvedTotal - keptDiceSum : 0);
  const resolvedMod = roundClean(rawResolvedMod);

  const isCrit = rollType === "attack" && keptD20 === 20;
  const isFumble = rollType === "attack" && keptD20 === 1;

  return {
    id,
    messageId,
    source: "beyond20",
    characterName,
    ddbCharacterId,
    actionName,
    rollType,
    rollMode,
    dice: annotatedDice,
    d20Values,
    keptD20,
    isCrit,
    isFumble,
    modifier: resolvedMod,
    total: resolvedTotal,
    formula: formula || "1d20",
    resultText: `${resolvedTotal}`,
    damageType: damageType || "",
    ...(castLevel ? { castLevel } : {}),
    ...(saveDC ? { saveDC } : {}),
    ...(saveAbility ? { saveAbility } : {}),
    ...(isCritDamage ? { isCritDamage: true } : {})
  };
}

function extractBeyond20HtmlBlocks(content) {
  const blocks = [];
  const diceRollRegex = /<div\b[^>]*class="[^"]*\bdice-roll\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/gi;
  // Simpler balanced scan for .dice-roll blocks
  const startRegex = /<div\b[^>]*class="[^"]*\bdice-roll\b[^"]*"[^>]*>/gi;
  let match;
  while ((match = startRegex.exec(content)) !== null) {
    const startIdx = match.index;
    let depth = 0;
    let endIdx = content.length;
    const tagRegex = /<\/?div\b[^>]*>/gi;
    tagRegex.lastIndex = startIdx;
    let tagMatch;
    while ((tagMatch = tagRegex.exec(content)) !== null) {
      if (tagMatch[0].startsWith("</")) {
        depth -= 1;
        if (depth <= 0) {
          endIdx = tagMatch.index + tagMatch[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }
    const blockHtml = content.slice(startIdx, endIdx);
    const prefixHtml = content.slice(Math.max(0, startIdx - 280), startIdx);
    const formulaMatch = blockHtml.match(/class="[^"]*\bdice-formula\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const totalMatch = blockHtml.match(/class="[^"]*\bdice-total\b[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i)
      || blockHtml.match(/class="[^"]*\bdice-total\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const labelMatch = prefixHtml.match(/class="[^"]*\bbeyond20-(?:roll-title|sub-header|roll-name|label)\b[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i)
      || prefixHtml.match(/<(?:strong|b|h4|h5)\b[^>]*>([\s\S]*?)<\/(?:strong|b|h4|h5)>/i);

    const dice = [];
    const dieLiRegex = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
    let liMatch;
    while ((liMatch = dieLiRegex.exec(blockHtml)) !== null) {
      const attrs = liMatch[1] || "";
      const val = Number(stripHtmlTags(liMatch[2]));
      if (!Number.isFinite(val)) continue;
      const dieClassMatch = attrs.match(/\bd(\d+)\b/i);
      const dieType = dieClassMatch ? `d${dieClassMatch[1]}` : "d20";
      const dropped = /\b(?:discarded|dropped)\b/i.test(attrs);
      dice.push({ dieType, dieValue: val, dropped });
    }

    const formula = formulaMatch ? stripHtmlTags(formulaMatch[1]) : "";
    const total = totalMatch ? Number(stripHtmlTags(totalMatch[1])) : NaN;
    const label = labelMatch ? stripHtmlTags(labelMatch[1]) : "";
    const damageType = extractBeyond20DamageType(`${label} ${formula}`);
    if (dice.length > 0 || Number.isFinite(total)) {
      blocks.push({ formula, total, dice, label, damageType });
    }
    startRegex.lastIndex = endIdx;
  }
  void diceRollRegex;
  return blocks;
}

/**
 * Returns true if a Foundry ChatMessage (or preCreateChatMessage data) originated from Beyond20.
 * @param {object} message
 * @param {object} [data]
 * @returns {boolean}
 */
export function isBeyond20ChatMessage(message, data = {}) {
  const flags = message?.flags || data?.flags || {};
  if (flags?.[MODULE_ID]?.fromBeyond20 || flags?.[MODULE_ID]?.ddbRoll) return false;
  const content = String(message?.content ?? data?.content ?? "");
  if (content.includes("cd-chat-card")) return false;
  return Boolean(flags?.beyond20) || content.includes("beyond20-message") || content.includes("beyond20-");
}

/**
 * Pure parser: converts an intercepted Beyond20 Foundry ChatMessage into an array
 * of normalized Cheap Dice roll objects compatible with `postDdbRollToFoundry`.
 *
 * @param {object} message
 * @param {object} [data]
 * @returns {Array<object>}
 */
export function parseBeyond20ChatMessage(message, data = {}) {
  if (!isBeyond20ChatMessage(message, data)) return [];

  const flags = message?.flags?.beyond20 || data?.flags?.beyond20 || {};
  const content = String(message?.content ?? data?.content ?? "");
  const speaker = message?.speaker || data?.speaker || {};

  const characterName = String(
    speaker.alias
    || flags.character
    || flags.name
    || "D&D Beyond Character"
  ).trim();
  const ddbCharacterId = String(flags.characterId || flags.entityId || "");

  const headerMatch = content.match(/class="[^"]*\bbeyond20-(?:header|roll-title|title)\b[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i)
    || content.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)
    || content.match(/<(?:h3|h4|strong)\b[^>]*>([\s\S]*?)<\/(?:h3|h4|strong)>/i);
  const rawTitle = String(
    flags.title
    || flags.action
    || flags.request?.name
    || (headerMatch ? stripHtmlTags(headerMatch[1]) : "")
    || "Roll"
  ).trim();
  const actionName = cleanBeyond20ActionName(rawTitle);
  const rawCastLevel = Number(flags.castLevel ?? flags.spellLevel ?? flags.level ?? 0) || null;
  const saveMeta = extractBeyond20SaveInfo(flags.request || flags, content);
  const messageId = String(message?.id || data?._id || `b20-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

  // 1. Prefer Foundry Roll objects when Beyond20 rolls using Foundry's dice engine
  const rawRolls = Array.isArray(message?.rolls) && message.rolls.length > 0
    ? message.rolls
    : (Array.isArray(data?.rolls) ? data.rolls : []);

  if (rawRolls.length > 0) {
    const parsed = [];
    for (let i = 0; i < rawRolls.length; i += 1) {
      let r = rawRolls[i];
      if (typeof r === "string") {
        try {
          r = JSON.parse(r);
        } catch {
          r = null;
        }
      }
      if (!r || typeof r !== "object") continue;
      const dice = [];
      const terms = Array.isArray(r.terms) ? r.terms : (Array.isArray(r.dice) ? r.dice : []);
      for (const term of terms) {
        if (!term || !Array.isArray(term.results)) continue;
        const faces = Number(term.faces || 20) || 20;
        const dieType = `d${faces}`;
        for (const res of term.results) {
          const val = Number(res?.result);
          if (!Number.isFinite(val)) continue;
          const dropped = Boolean(res?.discarded || res?.dropped || res?.active === false);
          dice.push({ dieType, dieValue: val, dropped });
        }
      }
      const formula = String(r.formula || "");
      const total = Number(r.total);
      const d20Values = dice.filter((d) => d.dieType === "d20").map((d) => d.dieValue);
      const hasD20 = d20Values.length > 0 || /\bd20\b/i.test(formula);
      const rollMode = detectBeyond20RollMode(rawTitle, formula, d20Values, flags);
      let rollType = inferBeyond20RollType(rawRolls.length > 1 && i > 0 && !hasD20 ? "damage" : rawTitle, actionName, hasD20, flags);
      if (rawRolls.length > 1 && i === 0 && hasD20 && rollType === "other") {
        rollType = "attack";
      }
      parsed.push(finalizeBeyond20Roll({
        id: `${messageId}-${i}`,
        messageId,
        characterName,
        ddbCharacterId,
        actionName,
        rollType,
        rollMode,
        dice,
        total,
        formula,
        damageType: extractBeyond20DamageType(`${rawTitle} ${formula}`, flags.request || flags),
        castLevel: rawCastLevel,
        ...(rollType === "damage" ? saveMeta : {})
      }));
    }
    if (parsed.length > 0) {
      const isPureD20Roll = (entry) => entry
        && Array.isArray(entry.dice)
        && entry.dice.length >= 1
        && entry.dice.every((d) => d.dieType === "d20");
      let leadingD20Count = 0;
      if (
        parsed.length >= 2
        && isPureD20Roll(parsed[0])
        && isPureD20Roll(parsed[1])
        && parsed[0].rollType === parsed[1].rollType
      ) {
        leadingD20Count = 2;
        while (
          leadingD20Count < parsed.length
          && isPureD20Roll(parsed[leadingD20Count])
          && parsed[leadingD20Count].rollType === parsed[0].rollType
        ) {
          leadingD20Count += 1;
        }
      }
      if (leadingD20Count >= 2) {
        const d20Entries = parsed.slice(0, leadingD20Count);
        const d20List = d20Entries.flatMap((entry) => entry.dice.map((d) => d.dieValue));
        const resolvedMode = d20Entries.find((entry) => entry.rollMode && entry.rollMode !== "normal")?.rollMode
          || detectBeyond20RollMode(rawTitle, "", d20List, flags);
        const keptVal = resolvedMode === "disadvantage"
          ? Math.min(...d20List)
          : (resolvedMode === "advantage" ? Math.max(...d20List) : d20List[0]);
        let keptEntryIdx = d20Entries.findIndex((entry) => entry.dice.some((d) => d.dieValue === keptVal));
        if (keptEntryIdx < 0) keptEntryIdx = 0;
        const keptEntry = d20Entries[keptEntryIdx];
        let keptMarked = false;
        const combinedDice = d20List.map((val, idx) => {
          const isKept = resolvedMode === "normal"
            ? idx === 0
            : (!keptMarked && val === keptVal);
          if (isKept) keptMarked = true;
          return { dieType: "d20", dieValue: val, dropped: !isKept };
        });
        const mergedLeading = finalizeBeyond20Roll({
          id: `${messageId}-0`,
          messageId,
          characterName,
          ddbCharacterId,
          actionName,
          rollType: keptEntry.rollType,
          rollMode: resolvedMode,
          dice: combinedDice,
          total: keptEntry.total,
          formula: keptEntry.formula || "2d20",
          modifier: keptEntry.modifier,
          damageType: keptEntry.damageType || "",
          castLevel: rawCastLevel
        });
        return [mergedLeading, ...parsed.slice(leadingD20Count)];
      }
      return parsed;
    }
  }

  // 2. Fallback: parse Beyond20 HTML (.beyond20-roll-cell or .dice-roll blocks) when Beyond20 posts HTML-only cards
  let blocks = extractBeyond20HtmlBlocks(content);
  if (blocks.length === 0) {
    const wsCells = extractBeyond20WebSocketCells(content);
    if (wsCells.length > 0) {
      blocks = wsCells.map((c) => ({
        formula: c.formula,
        total: c.total,
        dice: c.dice,
        label: c.label || "",
        damageType: c.damageType || ""
      }));
    }
  }
  if (blocks.length === 0) return [];

  // Combine paired d20 cells when Beyond20 renders Advantage/Disadvantage as two side-by-side 1d20 blocks
  const advHint = `${rawTitle} ${stripHtmlTags(content)}`.toLowerCase();
  const isPairedAdvDis = blocks.length === 2
    && blocks[0].dice.length === 1 && blocks[0].dice[0].dieType === "d20"
    && blocks[1].dice.length === 1 && blocks[1].dice[0].dieType === "d20"
    && (advHint.includes("advantage") || advHint.includes("disadvantage"));

  if (isPairedAdvDis) {
    const mode = advHint.includes("disadvantage") ? "disadvantage" : "advantage";
    const d1 = blocks[0].dice[0].dieValue;
    const d2 = blocks[1].dice[0].dieValue;
    const kept = mode === "disadvantage" ? Math.min(d1, d2) : Math.max(d1, d2);
    const keptIdx = kept === d1 ? 0 : 1;
    const keptBlock = blocks[keptIdx];
    const mod = Number.isFinite(keptBlock.total) ? keptBlock.total - kept : 0;
    const combinedDice = [
      { dieType: "d20", dieValue: d1, dropped: keptIdx !== 0 },
      { dieType: "d20", dieValue: d2, dropped: keptIdx !== 1 }
    ];
    const rollType = inferBeyond20RollType(rawTitle, actionName, true, flags);
    return [finalizeBeyond20Roll({
      id: `${messageId}-0`,
      messageId,
      characterName,
      ddbCharacterId,
      actionName,
      rollType,
      rollMode: mode,
      dice: combinedDice,
      total: Number.isFinite(keptBlock.total) ? keptBlock.total : kept + mod,
      formula: keptBlock.formula || "2d20",
      modifier: mod,
      castLevel: rawCastLevel
    })];
  }

  return blocks.map((b, i) => {
    const d20Values = b.dice.filter((d) => d.dieType === "d20").map((d) => d.dieValue);
    const hasD20 = d20Values.length > 0 || /\bd20\b/i.test(b.formula);
    const rollMode = detectBeyond20RollMode(`${rawTitle} ${b.label}`, b.formula, d20Values, flags);
    const rollType = inferBeyond20RollType(b.label || rawTitle, actionName, hasD20, flags);
    return finalizeBeyond20Roll({
      id: `${messageId}-${i}`,
      messageId,
      characterName,
      ddbCharacterId,
      actionName,
      rollType,
      rollMode,
      dice: b.dice,
      total: b.total,
      formula: b.formula,
      damageType: b.damageType || extractBeyond20DamageType(`${b.label || ""} ${b.formula || ""}`, flags.request || flags),
      castLevel: rawCastLevel,
      ...(rollType === "damage" ? saveMeta : {})
    });
  });
}

/**
 * Matches a D&D Beyond character name / ID to a Foundry Actor.
 * @param {string} characterName
 * @param {string} ddbCharacterId
 * @param {Iterable<object>} [actorsCollection]
 * @returns {object|null}
 */
export function matchDdbActor(characterName, ddbCharacterId, actorsCollection = null) {
  const actors = actorsCollection ?? (typeof game !== "undefined" ? game.actors : null);
  if (!actors) return null;

  const list = Array.isArray(actors)
    ? actors
    : Array.from(typeof actors?.values === "function" ? actors.values() : (actors || []));
  if (list.length === 0) return null;

  const cleanId = String(ddbCharacterId || "").trim();
  if (cleanId) {
    const byFlag = list.find((a) => {
      const flagId = a?.flags?.ddbimporter?.dndbeyond?.characterId
        ?? a?.flags?.[MODULE_ID]?.ddbCharacterId;
      return flagId && String(flagId) === cleanId;
    });
    if (byFlag) return byFlag;
  }

  const cleanName = String(characterName || "").trim().toLowerCase();
  if (!cleanName) return null;

  return list.find((a) => String(a?.name || "").trim().toLowerCase() === cleanName) || null;
}

/**
 * Builds the Cheap Dice custom chat card HTML + Audit breakdown for a parsed DDB roll.
 *
 * @param {object} parsedRoll
 * @param {object|null} actor
 * @param {object} [options]
 * @returns {string}
 */
/**
 * Resolves the relevant ability score key (str, dex, int, etc.) for an item.
 * @param {object|null} item
 * @param {object|null} [actor]
 * @returns {string}
 */
export function resolveItemAbility(item, actor = null) {
  if (!item) return "str";
  const itemSys = item.system || {};
  let explicitAbility = item.abilityMod || itemSys.ability;

  // Check modern dnd5e activities
  if (itemSys.activities && typeof itemSys.activities.values === "function") {
    const activities = Array.from(itemSys.activities.values());
    const act = activities.find((a) => a.attack || a.damage);
    if (act?.ability && act.ability !== "default") {
      explicitAbility = act.ability;
    }
  }

  if (explicitAbility && explicitAbility !== "default" && explicitAbility !== "none") {
    return explicitAbility;
  }

  // Fallback heuristics: finesse, ranged, spell
  const actionType = itemSys.actionType || "";
  const isRanged = actionType === "rwak" || actionType === "rsak" || String(itemSys.type?.value || "").includes("R");
  const isSpell = ["msak", "rsak", "save"].includes(actionType) || item.type === "spell";

  const hasProperty = (prop) => {
    if (!itemSys.properties) return false;
    if (itemSys.properties instanceof Set) return itemSys.properties.has(prop);
    if (Array.isArray(itemSys.properties)) return itemSys.properties.includes(prop);
    if (typeof itemSys.properties === "object") return Boolean(itemSys.properties[prop]);
    return false;
  };

  if (isSpell) {
    return actor?.system?.attributes?.spellcasting || "int";
  }
  if (isRanged && !hasProperty("thr")) {
    return "dex";
  }
  if (hasProperty("fin") && actor?.system?.abilities) {
    const strMod = actor.system.abilities?.str?.mod ?? 0;
    const dexMod = actor.system.abilities?.dex?.mod ?? 0;
    return dexMod >= strMod ? "dex" : "str";
  }
  return "str";
}

/**
 * Parses maximum possible dice damage from a formula string (e.g. 1d8 -> 8, 2d6 -> 12).
 * Used for Cheap Dice maximized critical hits.
 * @param {string} formula
 * @returns {number}
 */
export function parseMaxDamageFromFormula(formula) {
  if (!formula || typeof formula !== "string") return 0;
  const diceMatches = formula.matchAll(/(\d*)d(\d+)/gi);
  let totalMaxDamage = 0;
  for (const match of diceMatches) {
    const count = parseInt(match[1], 10) || 1;
    const max = parseInt(match[2], 10);
    if (max > 0) totalMaxDamage += count * max;
  }
  return totalMaxDamage;
}

/**
 * Replaces @mod and @abilities references with their resolved numeric value in a damage formula.
 * @param {string} formula
 * @param {number} mod
 * @returns {string}
 */
export function formatNumericFormula(formula, mod = 0) {
  if (!formula || typeof formula !== "string") return "";
  const numMod = Number(mod) || 0;
  return formula
    .replace(/@mod\b/gi, String(numMod))
    .replace(/@abilities\.\w+\.mod\b/gi, String(numMod));
}

/**
 * Safely extracts a damage formula from an actor item (modern dnd5e or legacy),
 * including ability modifier (@mod) and magical bonuses if not already embedded.
 * @param {object|null} item
 * @param {object|null} [actor]
 * @returns {string}
 */
export function getItemDamageFormula(item, actor = null) {
  if (!item?.system) return "";
  let baseFormula = "";
  let includeBaseAbility = true;

  // Check modern dnd5e activities
  const activities = item.system.activities;
  if (activities && typeof activities.values === "function") {
    for (const act of activities.values()) {
      if (Array.isArray(act.damage?.parts) && act.damage.parts.length > 0) {
        const parts = act.damage.parts.map((p) => p.formula || p[0] || "").filter(Boolean);
        if (parts.length > 0) {
          baseFormula = parts.join(" + ");
          if (act.damage?.includeBaseAbility !== undefined) {
            includeBaseAbility = Boolean(act.damage.includeBaseAbility);
          }
          break;
        }
      }
    }
  }

  // Check classic dnd5e damage.parts
  if (!baseFormula) {
    const parts = item.system.damage?.parts;
    if (Array.isArray(parts) && parts.length > 0) {
      const fList = parts.map((p) => (Array.isArray(p) ? p[0] : (p.formula || String(p)))).filter(Boolean);
      if (fList.length > 0) baseFormula = fList.join(" + ");
    }
  }

  if (!baseFormula && item.system.damage?.base?.formula) {
    baseFormula = item.system.damage.base.formula;
  }

  if (!baseFormula) return "";

  // Cantrip scaling for 0-level spells based on actor level
  if (item.type === "spell" && Number(item.system.level ?? 0) === 0 && actor) {
    const charLevel = Number(actor.system.details?.level ?? 1);
    const multiplier = charLevel >= 17 ? 4 : charLevel >= 11 ? 3 : charLevel >= 5 ? 2 : 1;
    if (multiplier > 1) {
      baseFormula = baseFormula.replace(/^(\d*)d(\d+)/i, (match, countStr, die) => {
        const count = parseInt(countStr, 10) || 1;
        return `${count * multiplier}d${die}`;
      });
    }
  }

  // Append ability modifier (@mod) if not already present in the formula
  const isWeapon = item.type === "weapon" || ["mwak", "rwak"].includes(item.system.actionType);
  const isSpell = item.type === "spell" || ["msak", "rsak"].includes(item.system.actionType);
  const spellConfigAddMod = Boolean(item.flags?.[MODULE_ID]?.spellConfigs?.addAbilityModToValue);

  if (isWeapon && includeBaseAbility && !baseFormula.includes("@mod") && !baseFormula.includes("@abilities")) {
    baseFormula += " + @mod";
  } else if (isSpell && (spellConfigAddMod || (includeBaseAbility && baseFormula.includes("@mod")))) {
    if (!baseFormula.includes("@mod") && !baseFormula.includes("@abilities")) {
      baseFormula += " + @mod";
    }
  }

  // Append magical bonus if present on weapon
  const magicBonus = Number(item.system.magicalBonus ?? item.system.bonus?.damage ?? 0);
  if (magicBonus > 0) {
    baseFormula += ` + ${magicBonus}`;
  }

  return baseFormula;
}

/**
 * Safely unwraps dnd5e 3.x/4.x/5.x+ fields that may be a Set, Array, or primitive string.
 * @param {*} val
 * @param {string} [fallback=""]
 * @returns {string}
 */
export function unwrapDnd5eString(val, fallback = "") {
  if (val instanceof Set) {
    const first = Array.from(val)[0];
    return first != null ? String(first) : fallback;
  }
  if (Array.isArray(val)) {
    return val[0] != null ? String(val[0]) : fallback;
  }
  return val != null && val !== "" ? String(val) : fallback;
}

const SRD_SAVE_SPELLS = {
  "acid splash": { ability: "dex", success: "none" },
  "aganazzar's scorcher": { ability: "dex", success: "half" },
  "blade barrier": { ability: "dex", success: "half" },
  "blight": { ability: "con", success: "half" },
  "burning hands": { ability: "dex", success: "half" },
  "call lightning": { ability: "dex", success: "half" },
  "chain lightning": { ability: "dex", success: "half" },
  "circle of death": { ability: "con", success: "half" },
  "cloudkill": { ability: "con", success: "half" },
  "cone of cold": { ability: "con", success: "half" },
  "destructive wave": { ability: "con", success: "half" },
  "disintegrate": { ability: "dex", success: "none" },
  "dissonant whispers": { ability: "wis", success: "half" },
  "dragon's breath": { ability: "dex", success: "half" },
  "erupting earth": { ability: "dex", success: "half" },
  "finger of death": { ability: "con", success: "half" },
  "fire storm": { ability: "dex", success: "half" },
  "fireball": { ability: "dex", success: "half" },
  "flame strike": { ability: "dex", success: "half" },
  "frostbite": { ability: "con", success: "none" },
  "hellish rebuke": { ability: "dex", success: "half" },
  "ice knife": { ability: "dex", success: "none" },
  "ice storm": { ability: "dex", success: "half" },
  "insect plague": { ability: "con", success: "half" },
  "lightning bolt": { ability: "dex", success: "half" },
  "meteor swarm": { ability: "dex", success: "half" },
  "mind sliver": { ability: "int", success: "none" },
  "moonbeam": { ability: "con", success: "half" },
  "phantasmal killer": { ability: "wis", success: "half" },
  "poison spray": { ability: "con", success: "none" },
  "prismatic spray": { ability: "dex", success: "half" },
  "psychic scream": { ability: "int", success: "half" },
  "sacred flame": { ability: "dex", success: "none" },
  "shatter": { ability: "con", success: "half" },
  "spirit guardians": { ability: "wis", success: "half" },
  "storm sphere": { ability: "str", success: "half" },
  "sunburst": { ability: "con", success: "half" },
  "synaptic static": { ability: "int", success: "half" },
  "thunderwave": { ability: "con", success: "half" },
  "tidal wave": { ability: "dex", success: "half" },
  "toll the dead": { ability: "wis", success: "none" },
  "vicious mockery": { ability: "wis", success: "none" },
  "vitriolic sphere": { ability: "dex", success: "half" },
  "wall of fire": { ability: "dex", success: "half" },
  "word of radiance": { ability: "con", success: "none" }
};

/**
 * Inspects a Foundry spell item and actor to determine if it is a saving throw spell.
 * Supports both modern dnd5e activities (v3/v4/v5+) and legacy actionType,
 * with a fallback to standard 5e SRD save spells if not on the Foundry sheet.
 *
 * @param {object|null} matchingItem
 * @param {object|null} actor
 * @param {string} [actionName=""]
 * @returns {{ isSaveSpell: boolean, saveAbility: string, saveSuccess: string, spellAbility: string, spellDC: number }}
 */
export function resolveSpellSaveInfo(matchingItem, actor = null, actionName = "") {
  const sys = matchingItem?.system || {};
  const isSpell = matchingItem?.type === "spell";
  const spellAbility = unwrapDnd5eString(sys.ability, "") || actor?.system?.attributes?.spellcasting || "int";
  const abilityMod = actor?.system?.abilities?.[spellAbility]?.mod ?? 0;
  const prof = actor?.system?.attributes?.prof ?? 0;
  const baseDC = actor?.system?.attributes?.spell?.dc ?? actor?.system?.attributes?.spelldc ?? (8 + prof + abilityMod);
  const defaultResult = { isSaveSpell: false, saveAbility: "dex", saveSuccess: "half", spellAbility, spellDC: baseDC };

  if (matchingItem) {
    // Modern dnd5e activities
    const activities = sys.activities
      ? (typeof sys.activities.values === "function" ? Array.from(sys.activities.values()) : Object.values(sys.activities))
      : [];
    const saveAct = activities.find((a) => a && (a.type === "save" || a.save));
    if (saveAct) {
      const saveAbil = unwrapDnd5eString(saveAct.save?.ability, "dex").toLowerCase();
      const onSaveRaw = unwrapDnd5eString(saveAct.damage?.onSave || saveAct.damage?.parts?.[0]?.onSave || saveAct.save?.scaling).toLowerCase();
      const hasHalfDesc = !onSaveRaw && /half\s+as\s+much\s+damage|half\s+damage\s+on\s+a\s+successful\s+save/i.test(String(sys.description?.value || ""));
      const saveSuccess = (onSaveRaw === "half" || hasHalfDesc) ? "half" : "none";
      const dcFormulaVal = Number(saveAct.save?.dc?.formula);
      const spellDC = Number.isFinite(dcFormulaVal) && dcFormulaVal > 0 ? dcFormulaVal : baseDC;
      return { isSaveSpell: true, saveAbility: saveAbil, saveSuccess, spellAbility, spellDC };
    }

    // Legacy dnd5e actionType === "save"
    if (sys.actionType === "save" || (isSpell && sys.save?.ability)) {
      const saveAbil = unwrapDnd5eString(sys.save?.ability, "dex").toLowerCase();
      const scaling = unwrapDnd5eString(sys.damage?.onSave || sys.save?.scaling).toLowerCase();
      const hasHalfDesc = !scaling && /half\s+as\s+much\s+damage|half\s+damage\s+on\s+a\s+successful\s+save/i.test(String(sys.description?.value || ""));
      const saveSuccess = (scaling === "half" || hasHalfDesc) ? "half" : "none";
      return { isSaveSpell: true, saveAbility: saveAbil, saveSuccess, spellAbility, spellDC: baseDC };
    }
  }

  // Fallback to known SRD save spells if not on sheet or missing save metadata
  const lookupName = String(matchingItem?.name || actionName || "")
    .toLowerCase()
    .replace(/\s*\([^)]*\)/g, "")
    .trim();
  const srdMatch = SRD_SAVE_SPELLS[lookupName];
  if (srdMatch) {
    return {
      isSaveSpell: true,
      saveAbility: srdMatch.ability,
      saveSuccess: srdMatch.success,
      spellAbility,
      spellDC: baseDC
    };
  }

  return defaultResult;
}

/**
 * Deduces the effective spell cast level from a DDB roll payload and base spell config.
 * Supports cantrips (0), base-level casts, and upcasting inferred from rolled dice counts.
 *
 * @param {object} parsedRoll
 * @param {object} config
 * @param {object|null} [matchingItem=null]
 * @returns {number}
 */
export function resolveDdbCastLevel(parsedRoll, config = {}, matchingItem = null) {
  const baseLevel = Number(config?.baseLevel ?? matchingItem?.system?.level ?? 0) || 0;
  if (baseLevel <= 0) return 0;

  // Check if DDB payload explicitly carried a cast level
  let explicitLevel = Number(parsedRoll?.castLevel ?? parsedRoll?.spellLevel ?? 0);
  if (!explicitLevel && parsedRoll?.actionName) {
    // Parse upcast level from action strings like "Scorching Ray (3rd Level)", "Scorching Ray (Level 3)", etc.
    const lvlMatch = String(parsedRoll.actionName).match(/(?:\(|\[|\b)(\d+)(?:st|nd|rd|th)?\s+level(?:\)|\]|\b)|\blevel\s+(\d+)\b/i);
    if (lvlMatch) {
      explicitLevel = Number(lvlMatch[1] || lvlMatch[2]) || 0;
    }
  }
  if (explicitLevel >= baseLevel && explicitLevel <= 9) {
    return explicitLevel;
  }

  // Deduce upcast level from rolled damage/heal dice count vs base dice count
  if (parsedRoll?.rollType === "damage" || parsedRoll?.rollType === "heal") {
    const baseDiceCount = Number(config?.damageDiceCount) || 0;
    const ddbDiceCount = Array.isArray(parsedRoll.dice)
      ? parsedRoll.dice.filter((d) => !d.dropped).length
      : 0;
    if (baseDiceCount > 0 && ddbDiceCount > baseDiceCount) {
      let stepDice = 1;
      if (config?.upcastDiceFormula) {
        const stepMatch = String(config.upcastDiceFormula).match(/(\d*)d\d+/i);
        if (stepMatch) stepDice = Math.max(1, parseInt(stepMatch[1]) || 1);
      }
      const extraLevels = Math.floor((ddbDiceCount - baseDiceCount) / stepDice);
      if (extraLevels > 0) {
        return Math.min(9, baseLevel + extraLevels);
      }
    }
  }

  return baseLevel;
}

/**
 * Prompts for cast level when DDB triggers a leveled spell attack roll without explicit level metadata
 * and the actor has higher-level spell slots available.
 *
 * @param {object} actor
 * @param {object} config
 * @param {number} baseLevel
 * @returns {Promise<number>}
 */
export async function promptDdbAttackCastLevel(actor, config, baseLevel) {
  if (typeof Dialog === "undefined" || !actor || baseLevel <= 0) return baseLevel;

  const spells = actor.system?.spells || {};
  const higherLevels = [];
  for (let lvl = baseLevel + 1; lvl <= 9; lvl++) {
    const slot = spells[`spell${lvl}`];
    if (Number(slot?.value) > 0) {
      higherLevels.push(lvl);
    }
  }
  if (higherLevels.length === 0) return baseLevel;

  const normSpell = String(config?.spellName || "").toLowerCase().replace(/\s*\([^)]*\)/g, "").trim();
  const isRaySpell = Boolean(config?.isMultiAttack) || normSpell === "scorching ray" || normSpell === "jim's magic missile";
  const baseRays = (normSpell === "scorching ray" || normSpell === "jim's magic missile")
    ? (Number(config?.attackCount) || 3)
    : (Number(config?.attackCount) || 1);
  const upcastRays = (normSpell === "scorching ray" || normSpell === "jim's magic missile")
    ? (Number(config?.upcastAttacks) || 1)
    : (Number(config?.upcastAttacks) || 0);

  const levels = [baseLevel, ...higherLevels];
  return new Promise((resolve) => {
    let resolved = false;
    const buttons = {};
    for (const lvl of levels) {
      const slot = spells[`spell${lvl}`] || {};
      const cur = Number(slot.value) || 0;
      const max = Number(slot.max) || 0;
      const extra = lvl - baseLevel;
      const rayInfo = isRaySpell && upcastRays > 0 ? ` (${baseRays + extra * upcastRays} rays)` : "";
      buttons[`lvl_${lvl}`] = {
        label: `Lvl ${lvl}${rayInfo} <span style="opacity:0.75;font-size:0.85em;">[${cur}/${max}]</span>`,
        callback: () => {
          resolved = true;
          resolve(lvl);
        }
      };
    }

    new Dialog({
      title: `${actor.name}: ${config.spellName || "Spell"} Cast Level`,
      content: `<p style="margin: 0 0 8px;">D&amp;D Beyond did not include the cast level for <strong>${escapeHtml(config.spellName || "this spell")}</strong>. Select the slot level to cast:</p>`,
      buttons,
      default: `lvl_${baseLevel}`,
      close: () => {
        if (!resolved) resolve(baseLevel);
      }
    }, { width: 420 }).render(true);
  });
}

/**
 * Builds a Dice Stuff native 1:1 spell attack card.
 * Matches runSpellAttackRoll layout from socket-handlers.js.
 *
 * @param {object} parsedRoll
 * @param {object|null} actor
 * @param {object} matchingItem
 * @param {object} [options]
 * @returns {string}
 */
export function buildDdbSpellAttackCardHtml(parsedRoll, actor, matchingItem, options = {}) {
  const actorName = escapeHtml(actor?.name || parsedRoll.characterName);
  const spellName = escapeHtml(matchingItem?.name || parsedRoll.actionName);

  const sys = matchingItem?.system || {};
  const isCantrip = Number(sys.level ?? 0) === 0;
  const levelTag = isCantrip ? "Cantrip" : `Level ${sys.level}`;

  const tags = [];
  tags.push(levelTag);

  let targetLabel = "Creature(s)";
  const tType = sys.target?.type || sys.target?.template?.type;
  if (tType === "self") targetLabel = "Self";
  else if (tType === "point") targetLabel = "Point in Space";
  else if (tType === "object") targetLabel = "Object(s)";
  else if (tType === "area" || ["cone", "cube", "line", "sphere", "cylinder", "radius"].includes(tType)) {
    const size = sys.target?.value || sys.target?.template?.size;
    const units = sys.target?.units || sys.target?.template?.units || "ft";
    const shape = tType === "area" ? "Area" : (tType === "cylinder" || tType === "radius" ? "Sphere" : (tType.charAt(0).toUpperCase() + tType.slice(1)));
    targetLabel = size ? `${shape} (${size} ${units})` : shape;
  }
  tags.push(`Target: ${targetLabel}`);

  const dur = sys.duration;
  const durStr = dur?.value ? `${dur.value} ${dur.units || ""}`.trim() : (dur?.units || "Instantaneous");
  tags.push(`Dur: ${durStr}`);

  const isConc = Boolean(sys.properties?.has?.("concentration") || sys.components?.concentration);
  if (isConc) tags.push("Concentration");

  const comps = sys.properties || sys.components || {};
  const compList = [];
  if (comps.has ? comps.has("vocal") : comps.vocal) compList.push("V");
  if (comps.has ? comps.has("somatic") : comps.somatic) compList.push("S");
  if (comps.has ? comps.has("material") : comps.material) compList.push(sys.materials?.cost ? "M*" : "M");
  if (compList.length > 0) tags.push(`Comp: ${compList.join(",")}`);

  tags.push("DDB");

  const tagsHtml = tags.map((t) => {
    const isDdb = t === "DDB";
    const isConcentration = t === "Concentration";
    const bg = isDdb ? "rgba(108, 117, 125, 0.15)" : (isConcentration ? "rgba(163, 72, 72, 0.15)" : "rgba(114, 137, 218, 0.18)");
    const border = isDdb ? "rgba(108, 117, 125, 0.4)" : (isConcentration ? "rgba(163, 72, 72, 0.4)" : "rgba(114, 137, 218, 0.4)");
    const color = isDdb ? "#495057" : (isConcentration ? "#a34848" : "#4b5d88");
    return `<span style="display: inline-block; background: ${bg}; border: 1px solid ${border}; border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: ${color};">${escapeHtml(t)}</span>`;
  }).join(" ");

  const fullSpellDesc = (sys.description?.value || "").trim();
  const descBlock = fullSpellDesc ? `
    <details style="margin-bottom: 6px; border: 1px solid rgba(75, 93, 136, 0.55); border-radius: 4px; padding: 5px 8px; background: rgba(75, 93, 136, 0.05);">
      <summary style="font-weight: 700; font-size: 0.9em; color: #4b5d88; cursor: pointer; user-select: none; text-transform: uppercase; letter-spacing: 0.5px;">
        <i class="fas fa-sparkles" style="margin-right: 4px;"></i> Spell Description
      </summary>
      <div class="spell-description-content" style="margin-top: 6px; font-size: 0.9em; line-height: 1.45; color: #2b3a4a; border-top: 1px solid rgba(75, 93, 136, 0.35); padding-top: 4px;">
        ${fullSpellDesc}
      </div>
    </details>
  ` : "";

  const d20_1 = Number(parsedRoll.keptD20 ?? parsedRoll.d20Values?.[0] ?? (parsedRoll.total - parsedRoll.modifier));
  const d20_2 = Number(options.d20_2 ?? parsedRoll.d20Values?.[1] ?? 12);
  const total1 = Number(options.total1 ?? parsedRoll.total);
  const total2 = Number(options.total2 ?? (d20_2 + parsedRoll.modifier));

  const isCrit = Boolean(options.isCrit ?? (d20_1 === 20 || d20_2 === 20));
  const isFumble1 = d20_1 === 1;
  const isFumble2 = d20_2 === 1;

  let atk1Style = "color: #2b3a4a;";
  if (d20_1 === 20) atk1Style = "color: #28a745; font-weight: bold;";
  else if (isFumble1) atk1Style = "color: #a33; font-weight: bold;";

  let atk2Style = "color: #2b3a4a;";
  if (d20_2 === 20) atk2Style = "color: #28a745; font-weight: bold;";
  else if (isFumble2) atk2Style = "color: #a33; font-weight: bold;";

  const dmg = options.damage || {};
  const baseDmg = dmg.normalTotal ?? dmg.total ?? 0;
  const maxCritBonus = dmg.critBonus ?? 0;
  const criticalTotal = dmg.criticalTotal ?? (baseDmg + maxCritBonus);

  const activities = sys.activities
    ? (typeof sys.activities.values === "function" ? Array.from(sys.activities.values()) : Object.values(sys.activities))
    : [];
  const actWithDmg = activities.find((a) => a?.damage?.parts?.length > 0);
  const rawDmgType = unwrapDnd5eString(dmg.damageType, "")
    || unwrapDnd5eString(actWithDmg?.damage?.parts?.[0]?.types, "")
    || unwrapDnd5eString(sys.damage?.parts?.[0]?.[1], "")
    || "fire";
  const damageType = rawDmgType.toLowerCase();
  const typeDisplay = escapeHtml(damageType.toUpperCase());

  const dmgDisplayHtml = isCrit
    ? `<strong style="font-size: 1.05em; color: #2b3a4a;">${baseDmg}</strong> <span style="font-size: 0.85em; color: #28a745; font-weight: bold;">(+${maxCritBonus} crit)</span>`
    : `<strong style="font-size: 1.05em; color: #2b3a4a;">${baseDmg}</strong>`;

  const summaryRow = `
    <div style="display: grid; grid-template-columns: 1fr 1.2fr 1.2fr; align-items: center; padding: 5px 2px; border-bottom: 1px dotted #9aa3b2; font-size: 0.85em;">
      <div><strong style="color: #4b5d88;">Roll 1</strong></div>
      <div style="text-align: center; font-size: 1.15em;">
        <span style="${atk1Style}"><strong>${total1}</strong></span>
        <span style="${atk2Style}"><strong> (${total2})</strong></span>
      </div>
      <div style="text-align: right;">
        ${dmgDisplayHtml}
      </div>
    </div>
  `;

  const modDisplay = parsedRoll.modifier >= 0 ? `+${parsedRoll.modifier}` : `${parsedRoll.modifier}`;
  const displayFormula = dmg.numericFormula || dmg.formula || "";

  const isCostly = Boolean(sys.materials?.cost || sys.materials?.consumed);
  const matDesc = (sys.materials?.value || "").trim();
  const costlyBlock = isCostly && matDesc ? `
    <div style="font-size: 0.78em; color: #b35900; background: rgba(179, 89, 0, 0.08); padding: 3px 6px; border-radius: 3px; margin-bottom: 6px;">
      <i class="fas fa-coins"></i> <strong>Requires:</strong> ${escapeHtml(matDesc)}
    </div>
  ` : "";

  return `
    <div style="font-family: inherit; color: #333;">
      <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
        <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${spellName}</span>
        <span style="font-size: 0.8em; color: #777;">${actorName}</span>
      </div>

      <div style="display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 6px;">
        ${tagsHtml}
      </div>

      ${descBlock}

      ${costlyBlock}

      <div style="background: rgba(0,0,0,0.03); border: 1px solid #8c96a6; border-radius: 4px; padding: 6px 8px; margin-bottom: 6px;">
        <div style="display: grid; grid-template-columns: 1fr 1.2fr 1.2fr; border-bottom: 1px solid #b5bcc7; padding-bottom: 3px; margin-bottom: 3px; font-size: 0.75em; font-weight: bold; color: #777;">
          <div>Attack</div>
          <div style="text-align: center;">To Hit (Adv/Dis)</div>
          <div style="text-align: right;">Dmg</div>
        </div>
        ${summaryRow}
      </div>

      <div style="display: flex; justify-content: space-around; background: rgba(0,0,0,0.04); border: 1px solid #8c96a6; border-radius: 4px; padding: 6px 4px; text-align: center;">
        <div style="flex: 1; ${isCrit ? "border-right: 1px solid rgba(0,0,0,0.22);" : ""} padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">DAMAGE TOTAL</div>
          <div style="font-size: 1.25em; font-weight: bold; color: #2b3a4a;">${baseDmg}</div>
        </div>
        ${isCrit ? `
        <div style="flex: 1; border-right: 1px solid rgba(0,0,0,0.22); padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #28a745;">CRITICAL TOTAL</div>
          <div style="font-size: 1.25em; font-weight: bold; color: #28a745;">${criticalTotal}</div>
        </div>` : ""}
        <div style="flex: 1; padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">DAMAGE TYPE</div>
          <div style="font-size: 1.1em; font-weight: bold; color: #2b3a4a;">${typeDisplay}</div>
        </div>
      </div>

      <details style="margin-top: 6px; padding: 2px 4px;">
        <summary style="font-weight: 600; font-size: 0.82em; color: #666; cursor: pointer;">Dice Roll Audits &amp; Formula</summary>
        <div style="padding-top: 4px; border-top: 1px solid #e0e0e0; font-size: 0.8em; color: #555; margin-top: 3px;">
          <div><strong>Attack Mod:</strong> ${modDisplay}</div>
          <div><strong>Damage Formula:</strong> ${escapeHtml(displayFormula)} (${typeDisplay})</div>
          ${isCrit ? `<div><strong>Crunchy Crit Extra:</strong> +${maxCritBonus} (Max Dice)</div>` : ""}
          <div style="margin-top: 6px; padding: 4px; background: rgba(0,0,0,0.02); border-radius: 4px; border: 1px solid #b5bcc7;">
            <div style="font-weight: bold; font-size: 0.82em; color: #4b5d88; margin-bottom: 3px;">Roll 1 Audit</div>
            <div style="display: flex; gap: 6px;">
              <div style="flex: 1; text-align: center;">
                <div style="font-size: 0.75em; color: #777;">Roll</div>
                <div style="transform: scale(0.9); margin: -4px 0;">${options.rollHtml1 || total1}</div>
              </div>
              <div style="flex: 1; text-align: center;">
                <div style="font-size: 0.75em; color: #777;">Adv/Dis</div>
                <div style="transform: scale(0.9); margin: -4px 0;">${options.rollHtml2 || total2}</div>
              </div>
            </div>
            ${dmg.renderHtml ? `
            <div style="margin-top: 4px;">
              <div style="font-size: 0.75em; color: #777; text-align: center;">Base Damage</div>
              <div style="transform: scale(0.9); margin: -4px 0;">${dmg.renderHtml}</div>
              ${isCrit ? `<div style="text-align: center; font-size: 0.78em; color: #28a745; font-weight: bold; margin-top: 2px;">+${maxCritBonus} Max Crit Added =${criticalTotal}</div>` : ""}
            </div>` : ""}
          </div>
        </div>
      </details>
    </div>
  `;
}

/**
 * Builds a Dice Stuff native 1:1 spell save card for fallback DDB damage rolls.
 * Matches the Save Branch layout from socket-handlers.js.
 *
 * @param {object} parsedRoll
 * @param {object|null} actor
 * @param {object} matchingItem
 * @param {object} saveInfo
 * @param {object} [options]
 * @returns {string}
 */
export function buildDdbSpellSaveCardHtml(parsedRoll, actor, matchingItem, saveInfo, options = {}) {
  const actorName = escapeHtml(actor?.name || parsedRoll.characterName);
  const spellName = escapeHtml(matchingItem?.name || parsedRoll.actionName);
  const sys = matchingItem?.system || {};

  const spellLvl = sys.level ?? parsedRoll.castLevel ?? parsedRoll.spellLevel;
  const tags = [];
  if (matchingItem?.type === "spell" || Number.isFinite(Number(spellLvl))) {
    const lvlNum = Number(spellLvl ?? 0);
    tags.push(lvlNum === 0 ? "Cantrip" : `Level ${lvlNum}`);
  }

  if (matchingItem?.system) {
    const rng = sys.range;
    const rangeStr = rng?.value ? `${rng.value} ${rng.units || "ft"}` : (rng?.units || "Touch");
    const targetType = sys.target?.type || sys.target?.template?.type;
    let targetLabel = "Creature(s)";
    if (targetType === "self" || String(rangeStr).toLowerCase() === "self") targetLabel = "Self";
    else if (["cone", "cube", "line", "sphere", "cylinder", "radius"].includes(targetType)) {
      const size = sys.target?.value || sys.target?.template?.size;
      const shape = targetType === "cylinder" || targetType === "radius" ? "Sphere" : (targetType.charAt(0).toUpperCase() + targetType.slice(1));
      targetLabel = size ? `${shape} (${size} ft)` : shape;
    }
    tags.push(`Target: ${targetLabel}`);

    const dur = sys.duration;
    const durStr = dur?.value ? `${dur.value} ${dur.units || ""}`.trim() : (dur?.units || "Instantaneous");
    tags.push(`Dur: ${durStr}`);

    const isConc = Boolean(sys.properties?.has?.("concentration") || sys.components?.concentration);
    if (isConc) tags.push("Concentration");

    const comps = sys.properties || sys.components || {};
    const compList = [];
    if (comps.has ? comps.has("vocal") : comps.vocal) compList.push("V");
    if (comps.has ? comps.has("somatic") : comps.somatic) compList.push("S");
    if (comps.has ? comps.has("material") : comps.material) compList.push((sys.materials?.cost || sys.materials?.consumed) ? "M*" : "M");
    if (compList.length > 0) tags.push(`Comp: ${compList.join(",")}`);
  }
  tags.push("DDB");

  const tagsHtml = tags.map((t) => {
    const isDdb = t === "DDB";
    const isC = t === "Concentration";
    const bg = isDdb ? "rgba(108, 117, 125, 0.15)" : (isC ? "rgba(163, 72, 72, 0.15)" : "rgba(114, 137, 218, 0.18)");
    const border = isDdb ? "rgba(108, 117, 125, 0.4)" : (isC ? "rgba(163, 72, 72, 0.4)" : "rgba(114, 137, 218, 0.4)");
    const color = isDdb ? "#495057" : (isC ? "#a34848" : "#4b5d88");
    return `<span style="display: inline-block; background: ${bg}; border: 1px solid ${border}; border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: ${color};">${escapeHtml(t)}</span>`;
  }).join(" ");

  const saveLabel = escapeHtml((saveInfo?.saveAbility || "dex").toUpperCase());
  const spellDC = Number(saveInfo?.spellDC) || 10;
  const saveSuccess = saveInfo?.saveSuccess || "half";
  const dmgSource = options.damage || parsedRoll.pairedDamage || null;
  const normalDamageTotal = Number(dmgSource?.normalTotal ?? dmgSource?.total ?? parsedRoll.total) || 0;
  const halfDamage = Math.floor(normalDamageTotal / 2);

  const activities = sys.activities
    ? (typeof sys.activities.values === "function" ? Array.from(sys.activities.values()) : Object.values(sys.activities))
    : [];
  const actWithDmg = activities.find((a) => a?.damage?.parts?.length > 0);
  const rawDmgType = dmgSource?.damageType
    || parsedRoll.damageType
    || unwrapDnd5eString(actWithDmg?.damage?.parts?.[0]?.types, "")
    || unwrapDnd5eString(sys.damage?.parts?.[0]?.[1], "")
    || "fire";
  const typeDisplay = escapeHtml(rawDmgType.toUpperCase());

  const damageFormulaStr = String(dmgSource?.formula || parsedRoll.formula || "").trim();
  const damageHeaderHtml = damageFormulaStr
    ? `<div style="text-align: center; font-weight: 600; font-size: 0.85em; color: #4b5d88; margin: 4px 0 2px;">${typeDisplay} DAMAGE (${escapeHtml(damageFormulaStr)})</div>`
    : "";

  const rollHtml = dmgSource?.renderHtml || options.rollHtml1 || "";
  const diceRollBlock = rollHtml
    ? `<div style="transform: scale(0.96); margin: -2px 0;">${rollHtml}</div>`
    : "";

  const damageTotalDisplay = saveSuccess === "half"
    ? `
      <div style="display: flex; justify-content: space-around; background: rgba(0,0,0,0.04); border: 1px solid #8c96a6; border-radius: 4px; padding: 6px 4px; margin-top: 6px; text-align: center;">
        <div style="flex: 1; border-right: 1px solid rgba(0,0,0,0.22); padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #a34848;">FAILED SAVE</div>
          <div style="font-size: 1.25em; font-weight: bold; color: #2b3a4a;">${normalDamageTotal}</div>
        </div>
        <div style="flex: 1; border-right: 1px solid rgba(0,0,0,0.22); padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #4b5d88;">SUCCESSFUL SAVE</div>
          <div style="font-size: 1.25em; font-weight: bold; color: #555;">${halfDamage}</div>
        </div>
        <div style="flex: 1; padding: 0 4px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">DAMAGE TYPE</div>
          <div style="font-size: 1.1em; font-weight: bold; color: #2b3a4a;">${typeDisplay}</div>
        </div>
      </div>
    `
    : `
      <div style="display: flex; justify-content: space-around; background: rgba(0,0,0,0.04); border: 1px solid #8c96a6; border-radius: 4px; padding: 6px 4px; margin-top: 6px; text-align: center;">
        <div>
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">DAMAGE TOTAL</div>
          <div style="font-size: 1.25em; font-weight: bold; color: #2b3a4a;">${normalDamageTotal}</div>
        </div>
        <div style="border-left: 1px solid rgba(0,0,0,0.22); padding-left: 14px;">
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">DAMAGE TYPE</div>
          <div style="font-size: 1.1em; font-weight: bold; color: #2b3a4a;">${typeDisplay}</div>
        </div>
      </div>
    `;

  const spellAbil = (saveInfo?.spellAbility || "int").toUpperCase();
  const prof = actor?.system?.attributes?.prof ?? 0;
  const abilMod = actor?.system?.abilities?.[(saveInfo?.spellAbility || "int").toLowerCase()]?.mod ?? 0;

  const fullSpellDesc = (sys.description?.value || "").trim();
  const descriptionHtmlBlock = fullSpellDesc ? `
    <details style="margin-bottom: 6px; border: 1px solid rgba(75, 93, 136, 0.55); border-radius: 4px; padding: 5px 8px; background: rgba(75, 93, 136, 0.05);">
      <summary style="font-weight: 700; font-size: 0.9em; color: #4b5d88; cursor: pointer; user-select: none; text-transform: uppercase; letter-spacing: 0.5px;">
        <i class="fas fa-sparkles" style="margin-right: 4px;"></i> Spell Description
      </summary>
      <div class="spell-description-content" style="margin-top: 6px; font-size: 0.9em; line-height: 1.45; color: #2b3a4a; border-top: 1px solid rgba(75, 93, 136, 0.35); padding-top: 4px;">
        ${fullSpellDesc}
      </div>
    </details>
  ` : "";

  const isCostly = Boolean(sys.materials?.cost || sys.materials?.consumed);
  const matDesc = (sys.materials?.value || "").trim();
  const costlyBlock = isCostly && matDesc ? `
    <div style="font-size: 0.78em; color: #b35900; background: rgba(179, 89, 0, 0.08); padding: 3px 6px; border-radius: 3px; margin-bottom: 6px;">
      <i class="fas fa-coins"></i> <strong>Requires:</strong> ${escapeHtml(matDesc)}
    </div>
  ` : "";

  let riderConfig = options.spellConfig || null;
  if (!riderConfig && matchingItem?.type === "spell") {
    try {
      riderConfig = buildSpellConfigFromItem(matchingItem, actor);
    } catch (_err) {
      riderConfig = null;
    }
  }
  const ridersHtml = riderConfig
    ? buildSpellRidersHtml(riderConfig, spellDC, normalDamageTotal, actor?.id || "")
    : "";

  return `
    <div style="font-family: inherit; color: #333;">
      <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
        <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${spellName}</span>
        <span style="font-size: 0.8em; color: #777;">${actorName}</span>
      </div>

      <div style="display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 6px;">
        ${tagsHtml}
      </div>

      ${descriptionHtmlBlock}

      ${costlyBlock}

      <button type="button" class="cheapdice-dc-save-btn" data-ability="${escapeHtml(String(saveInfo?.saveAbility instanceof Set ? Array.from(saveInfo.saveAbility)[0] : (Array.isArray(saveInfo?.saveAbility) ? saveInfo.saveAbility[0] : (saveInfo?.saveAbility || "dex"))).trim().toLowerCase() || "dex")}" data-dc="${spellDC}" title="Click to roll ${saveLabel} Saving Throw (DC ${spellDC}) for selected token(s)" style="width: 100%; background: rgba(43, 116, 137, 0.1); border: 1px solid rgba(43, 116, 137, 0.35); border-radius: 4px; padding: 6px; text-align: center; margin-bottom: 6px; cursor: pointer; display: block;">
        <div style="font-size: 1.05em; font-weight: bold; color: #235d6e;">DC ${spellDC} ${saveLabel} Saving Throw</div>
      </button>

      ${damageHeaderHtml}
      ${diceRollBlock}

      ${damageTotalDisplay}

      <details style="margin-top: 6px; padding: 2px 4px;">
        <summary style="font-weight: 600; font-size: 0.82em; color: #666; cursor: pointer;">Formula Breakdown</summary>
        <div style="padding-top: 4px; border-top: 1px solid #e0e0e0; font-size: 0.8em; color: #555; margin-top: 3px;">
          <div><strong>Spell Save DC:</strong> 8 + PB (${prof}) + ${escapeHtml(spellAbil)} (${abilMod}) = DC ${spellDC}</div>
          <div><strong>Damage:</strong> ${escapeHtml(damageFormulaStr)} (${typeDisplay})</div>
        </div>
      </details>
      ${ridersHtml}
    </div>
  `;
}

/**
 * Builds a Dice Stuff native 1:1 spell healing card for fallback DDB heal rolls.
 * Matches the Healing Branch layout from socket-handlers.js.
 *
 * @param {object} parsedRoll
 * @param {object|null} actor
 * @param {object|null} matchingItem
 * @param {object} [options]
 * @returns {string}
 */
export function buildDdbSpellHealCardHtml(parsedRoll, actor = null, matchingItem = null, options = {}) {
  const actorName = escapeHtml(actor?.name || parsedRoll.characterName);
  const spellName = escapeHtml(matchingItem?.name || parsedRoll.actionName);
  const sys = matchingItem?.system || {};

  const tags = [];
  if (matchingItem?.type === "spell") {
    const spellLvl = Number(sys.level ?? 0);
    tags.push(spellLvl === 0 ? "Cantrip" : `Level ${spellLvl}`);

    const rng = sys.range;
    const rangeStr = rng?.value ? `${rng.value} ${rng.units || "ft"}` : (rng?.units || "Touch");
    const targetType = sys.target?.type || sys.target?.template?.type;
    const targetLabel = (targetType === "self" || String(rangeStr).toLowerCase() === "self") ? "Self" : "Creature(s)";
    tags.push(`Target: ${targetLabel}`);

    const dur = sys.duration;
    const durStr = dur?.value ? `${dur.value} ${dur.units || ""}`.trim() : (dur?.units || "Instantaneous");
    tags.push(`Dur: ${durStr}`);

    const isConc = Boolean(sys.properties?.has?.("concentration") || sys.components?.concentration);
    if (isConc) tags.push("Concentration");

    const comps = sys.properties || sys.components || {};
    const compList = [];
    if (comps.has ? comps.has("vocal") : comps.vocal) compList.push("V");
    if (comps.has ? comps.has("somatic") : comps.somatic) compList.push("S");
    if (comps.has ? comps.has("material") : comps.material) compList.push((sys.materials?.cost || sys.materials?.consumed) ? "M*" : "M");
    if (compList.length > 0) tags.push(`Comp: ${compList.join(",")}`);
  } else {
    tags.push("Healing");
  }
  tags.push("DDB");

  const tagsHtml = tags.map((t) => {
    const isDdb = t === "DDB";
    const isC = t === "Concentration";
    const bg = isDdb ? "rgba(108, 117, 125, 0.15)" : (isC ? "rgba(163, 72, 72, 0.15)" : "rgba(114, 137, 218, 0.18)");
    const border = isDdb ? "rgba(108, 117, 125, 0.4)" : (isC ? "rgba(163, 72, 72, 0.4)" : "rgba(114, 137, 218, 0.4)");
    const color = isDdb ? "#495057" : (isC ? "#a34848" : "#4b5d88");
    return `<span style="display: inline-block; background: ${bg}; border: 1px solid ${border}; border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: ${color};">${escapeHtml(t)}</span>`;
  }).join("");

  const fullSpellDesc = (sys.description?.value || "").trim();
  const descriptionHtmlBlock = fullSpellDesc ? `
    <details style="margin-bottom: 6px; border: 1px solid rgba(75, 93, 136, 0.55); border-radius: 4px; padding: 5px 8px; background: rgba(75, 93, 136, 0.05);">
      <summary style="font-weight: 700; font-size: 0.9em; color: #4b5d88; cursor: pointer; user-select: none; text-transform: uppercase; letter-spacing: 0.5px;">
        <i class="fas fa-sparkles" style="margin-right: 4px;"></i> Spell Description
      </summary>
      <div class="spell-description-content" style="margin-top: 6px; font-size: 0.9em; line-height: 1.45; color: #2b3a4a; border-top: 1px solid rgba(75, 93, 136, 0.35); padding-top: 4px;">
        ${fullSpellDesc}
      </div>
    </details>
  ` : "";

  const totalValue = Number(parsedRoll.total) || 0;
  const rollRender = options.rollHtml1
    ? `<div style="transform: scale(0.96); margin: -2px 0;">${options.rollHtml1}</div>`
    : "";

  const spellAbil = unwrapDnd5eString(sys.ability, "") || actor?.system?.attributes?.spellcasting || "";
  const abilMod = spellAbil ? (actor?.system?.abilities?.[spellAbil.toLowerCase()]?.mod ?? 0) : 0;

  return `
    <div style="font-family: inherit; color: #333;">
      <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
        <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${spellName}</span>
        <span style="font-size: 0.8em; color: #777;">${actorName}</span>
      </div>

      <div style="display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 6px;">
        ${tagsHtml}
      </div>

      ${descriptionHtmlBlock}

      <div style="background: rgba(40, 167, 69, 0.1); border: 1px solid rgba(40, 167, 69, 0.35); border-radius: 4px; padding: 5px; text-align: center; margin-bottom: 6px;">
        <span style="font-weight: bold; font-size: 0.9em; color: #28a745;"><i class="fas fa-heart"></i> HIT POINTS RESTORED</span>
      </div>

      ${rollRender}

      <div style="display: flex; justify-content: space-around; background: rgba(0,0,0,0.04); border-radius: 4px; padding: 6px 4px; text-align: center; margin-top: 6px;">
        <div>
          <div style="font-size: 0.75em; font-weight: 600; color: #777;">HEALING TOTAL</div>
          <div style="font-size: 1.3em; font-weight: bold; color: #28a745;">+${totalValue}</div>
        </div>
      </div>

      <details style="margin-top: 6px; padding: 2px 4px;">
        <summary style="font-weight: 600; font-size: 0.82em; color: #666; cursor: pointer;">Formula Breakdown</summary>
        <div style="padding-top: 4px; border-top: 1px solid #e0e0e0; font-size: 0.8em; color: #555; margin-top: 3px;">
          <div><strong>Formula:</strong> ${escapeHtml(parsedRoll.formula || "")}</div>
          ${spellAbil ? `<div><strong>Spellcasting Mod:</strong> ${abilMod >= 0 ? "+" : ""}${abilMod} (${escapeHtml(spellAbil.toUpperCase())})</div>` : ""}
        </div>
      </details>
    </div>
  `;
}

/**
 * Builds the Cheap Dice custom chat card HTML + Audit breakdown for a parsed DDB roll.
 *
 * @param {object} parsedRoll
 * @param {object|null} actor
 * @param {object} [options]
 * @returns {string}
 */
export function buildDdbCustomChatCardHtml(parsedRoll, actor = null, options = {}) {
  const quirk = getSpellQuirk(options.matchingItem?.name || parsedRoll.actionName);
  const isUtilityQuirk = quirk?.resolutionMethod === "other";

  // If this roll is damage from a save spell (or a save+damage spell roll), render Dice Stuff's exact spell save layout
  const hasSaveDamage = parsedRoll.rollType === "damage"
    || (parsedRoll.rollType === "spell" && Boolean(options.damage || parsedRoll.pairedDamage));
  if (hasSaveDamage && options.saveInfo?.isSaveSpell && !(isUtilityQuirk && parsedRoll.rollType === "spell")) {
    const saveHtml = buildDdbSpellSaveCardHtml(parsedRoll, actor, options.matchingItem, options.saveInfo, options);
    if (typeof getCardDispositionWrapper === "function") {
      return getCardDispositionWrapper(actor, options.token, options.userId, saveHtml);
    }
    return saveHtml;
  }

  // If this roll is an attack from a spell, render Dice Stuff's exact spell attack layout
  if ((parsedRoll.rollType === "attack" || parsedRoll.rollType === "spell") && options.matchingItem?.type === "spell" && !options.saveInfo?.isSaveSpell && !(isUtilityQuirk && parsedRoll.rollType === "spell")) {
    const spellHtml = buildDdbSpellAttackCardHtml(parsedRoll, actor, options.matchingItem, options);
    if (typeof getCardDispositionWrapper === "function") {
      return getCardDispositionWrapper(actor, options.token, options.userId, spellHtml);
    }
    return spellHtml;
  }

  // If this roll is healing, render Dice Stuff's exact green healing card layout
  if (parsedRoll.rollType === "heal") {
    const healHtml = buildDdbSpellHealCardHtml(parsedRoll, actor, options.matchingItem, options);
    if (typeof getCardDispositionWrapper === "function") {
      return getCardDispositionWrapper(actor, options.token, options.userId, healHtml);
    }
    return healHtml;
  }

  // If this roll is a supported buff/utility spell (e.g. Mage Armor) without attack/save/heal, render a Utility Buff card
  const buffCfg = getSpellBuffConfig(options.matchingItem?.name || parsedRoll.actionName);
  if (parsedRoll.rollType === "spell" && buffCfg && !hasSaveDamage && !options.damage) {
    const spellTitle = escapeHtml(options.matchingItem?.name || parsedRoll.actionName || buffCfg.spellName);
    const casterLabel = escapeHtml(actor?.name || parsedRoll.characterName || "");
    const rawDesc = options.matchingItem?.system?.description?.value || quirk?.summary || "";
    const buffCardHtml = `
      <div style="font-family: inherit; color: #333;">
        <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
          <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${spellTitle}</span>
          <span style="font-size: 0.8em; color: #777;">${casterLabel}</span>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 6px;">
          <span style="background: rgba(108, 117, 125, 0.15); border: 1px solid rgba(108, 117, 125, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #495057;">Spell</span>
          <span style="background: rgba(108, 117, 125, 0.15); border: 1px solid rgba(108, 117, 125, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #495057;">DDB</span>
        </div>
        ${rawDesc ? `<div style="background: rgba(75, 93, 136, 0.08); border: 1px solid rgba(75, 93, 136, 0.3); border-radius: 4px; padding: 8px 10px; margin-top: 4px; font-size: 0.9em; line-height: 1.4; color: #2b3a4a;">${rawDesc}</div>` : ""}
        ${buildSpellBuffButtonHtml(buffCfg.spellName, { casterActorId: actor?.id || "", itemId: options.matchingItem?.id || "" })}
      </div>
    `;
    if (typeof getCardDispositionWrapper === "function") {
      return getCardDispositionWrapper(actor, options.token, options.userId, buffCardHtml);
    }
    return buffCardHtml;
  }

  const actorName = escapeHtml(actor?.name || parsedRoll.characterName);
  const actionName = escapeHtml(parsedRoll.actionName);

  // Tags
  const tags = [];
  const isSpellItem = options.matchingItem?.type === "spell";
  if (parsedRoll.rollType === "attack") {
    if (isSpellItem) {
      tags.push('<span style="background: rgba(147, 51, 234, 0.15); border: 1px solid rgba(147, 51, 234, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #7c3aed;">Spell Attack</span>');
      const spellLvl = Number(options.matchingItem.system?.level ?? 0);
      const lvlStr = spellLvl === 0 ? "Cantrip" : `${spellLvl}${spellLvl === 1 ? "st" : spellLvl === 2 ? "nd" : spellLvl === 3 ? "rd" : "th"}-Level`;
      const school = options.matchingItem.system?.school;
      const schoolStr = typeof CONFIG !== "undefined" && CONFIG?.DND5E?.spellSchools?.[school]?.label
        ? CONFIG.DND5E.spellSchools[school].label
        : (school ? school.charAt(0).toUpperCase() + school.slice(1) : "");
      tags.push(`<span style="background: rgba(108, 117, 125, 0.15); border: 1px solid rgba(108, 117, 125, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #495057;">${escapeHtml(lvlStr + (schoolStr ? ` ${schoolStr}` : ""))}</span>`);
    } else {
      tags.push('<span style="background: rgba(114, 137, 218, 0.15); border: 1px solid rgba(114, 137, 218, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #4b5d88;">Attack Roll</span>');
    }
  } else if (parsedRoll.rollType === "skill") {
    tags.push('<span style="background: rgba(114, 137, 218, 0.15); border: 1px solid rgba(114, 137, 218, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #4b5d88;">Skill Check</span>');
  } else if (parsedRoll.rollType === "check") {
    tags.push('<span style="background: rgba(40, 167, 69, 0.15); border: 1px solid rgba(40, 167, 69, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #28a745;">Ability Check</span>');
  } else if (parsedRoll.rollType === "save") {
    tags.push('<span style="background: rgba(220, 53, 69, 0.15); border: 1px solid rgba(220, 53, 69, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #dc3545;">Saving Throw</span>');
  } else if (parsedRoll.rollType === "damage") {
    tags.push('<span style="background: rgba(220, 53, 69, 0.15); border: 1px solid rgba(220, 53, 69, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #dc3545;">Damage</span>');
  } else if (parsedRoll.rollType === "initiative") {
    tags.push('<span style="background: rgba(43, 116, 137, 0.15); border: 1px solid rgba(43, 116, 137, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #235d6e;">Initiative</span>');
  } else if (parsedRoll.rollType === "other") {
    tags.push('<span style="background: rgba(108, 117, 125, 0.15); border: 1px solid rgba(108, 117, 125, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #495057;">Dice Roll</span>');
  }

  if (parsedRoll.rollMode === "advantage") {
    tags.push('<span style="background: rgba(40, 167, 69, 0.15); border: 1px solid rgba(40, 167, 69, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #28a745;">Advantage</span>');
  } else if (parsedRoll.rollMode === "disadvantage") {
    tags.push('<span style="background: rgba(220, 53, 69, 0.15); border: 1px solid rgba(220, 53, 69, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #dc3545;">Disadvantage</span>');
  }

  // Dual D20 rolls (Roll 1 from DDB, Roll 2 companion roll or second DDB die)
  const d20_1 = Number(parsedRoll.keptD20 ?? parsedRoll.d20Values?.[0] ?? parsedRoll.total);
  const d20_2 = Number(options.d20_2 ?? parsedRoll.d20Values?.[1] ?? (parsedRoll.rollMode === "advantage" ? 18 : 12));
  const total1 = Number(options.total1 ?? parsedRoll.total);
  const total2 = Number(options.total2 ?? (d20_2 + parsedRoll.modifier));

  const isAttack = parsedRoll.rollType === "attack";
  const isCrit = Boolean(options.isCrit ?? parsedRoll.isCrit ?? (isAttack && (d20_1 === 20 || d20_2 === 20)));
  const isFumble = Boolean(parsedRoll.isFumble ?? (isAttack && d20_1 === 1 && d20_2 === 1));

  if (isCrit) {
    tags.push('<span style="background: rgba(40, 167, 69, 0.2); border: 1px solid rgba(40, 167, 69, 0.5); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 700; color: #1e7e34;">Critical Hit!</span>');
  } else if (isFumble) {
    tags.push('<span style="background: rgba(220, 53, 69, 0.2); border: 1px solid rgba(220, 53, 69, 0.5); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 700; color: #dc3545;">Critical Miss</span>');
  }

  tags.push('<span style="background: rgba(108, 117, 125, 0.15); border: 1px solid rgba(108, 117, 125, 0.4); border-radius: 3px; padding: 1px 5px; font-size: 0.75em; font-weight: 600; color: #495057;">DDB</span>');

  const tagsBlock = tags.length > 0
    ? `<div style="display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px;">${tags.join("")}</div>`
    : "";

  const critClass1 = d20_1 === 20 ? " critical" : d20_1 === 1 ? " fumble" : "";
  const critClass2 = d20_2 === 20 ? " critical" : d20_2 === 1 ? " fumble" : "";

  const buildFallbackRollBox = (d20Val, totalVal, critClass) => `
    <div class="dice-roll" data-action="expandRoll">
      <div class="dice-result">
        <div class="dice-formula">${escapeHtml(parsedRoll.formula)}</div>
        <div class="dice-tooltip-collapser">
          <div class="dice-tooltip">
            <section class="tooltip-part">
              <div class="dice">
                <header class="part-header flexrow">
                  <span class="part-formula">${escapeHtml(parsedRoll.formula.replace(/\s*[+-].*$/, "").trim())}</span>
                  <span class="part-total">${d20Val}</span>
                </header>
                <ol class="dice-rolls">
                  <li class="roll die d20${critClass}">${d20Val}</li>
                </ol>
              </div>
            </section>
          </div>
        </div>
        <h4 class="dice-total${critClass}">${totalVal}</h4>
      </div>
    </div>
  `;

  const rollBox1 = options.rollHtml1 || buildFallbackRollBox(d20_1, total1, critClass1);
  const rollBox2 = options.rollHtml2 || buildFallbackRollBox(d20_2, total2, critClass2);

  const modDisplay = parsedRoll.modifier > 0
    ? `+ ${parsedRoll.modifier}`
    : parsedRoll.modifier < 0
      ? `- ${Math.abs(parsedRoll.modifier)}`
      : "0";

  // Damage block (auto-rolled or interactive button)
  let damageSectionHtml = "";
  if (options.damage) {
    const dmg = options.damage;
    const dmgCritClass = dmg.isCrit ? " critical" : "";
    const diceList = Array.isArray(dmg.diceResults) && dmg.diceResults.length > 0 ? dmg.diceResults : [];
    const baseDieTotal = dmg.baseDiceTotal ?? dmg.total;
    const mod = dmg.damageMod ?? 0;
    const modSign = mod >= 0 ? "+" : "";
    const dicePart = (dmg.evalFormula || dmg.formula).replace(/\s*[+-].*$/, "").trim();
    const displayDmgHeader = dmg.numericFormula || formatNumericFormula(dmg.formula, mod);

    damageSectionHtml = `
      <p style="text-align: center; font-weight: bold; margin: 5px 0;">Normal Damage (${escapeHtml(displayDmgHeader)})</p>
      <div style="display: flex; justify-content: center; text-align: center; font-size: 0.9em; margin-top: 5px;">
        <div style="padding: 5px; border: 1px solid #ccc; border-radius: 4px; background-color: #f8f9fa; min-width: 140px;">
          <p style="margin: 0; font-weight: 600; font-size: 0.9em;">Results (${escapeHtml(dicePart)})</p>
          <span style="font-weight: bold; font-size: 1.5em;">${baseDieTotal}</span>
          ${diceList.length > 0 ? `<p style="margin: 2px 0 0; font-size: 0.8em; color: #555;">Dice: [${diceList.join(", ")}]</p>` : ""}
        </div>
      </div>
      <p style="text-align: center; font-weight: 500; font-size: 0.9em; margin: 5px 0 0;">Damage Mods = ${modSign}${mod}</p>
      <hr style="margin: 5px 0 5px; border-top: 1px solid #ddd;">
      <div style="display: flex; justify-content: space-around; text-align: center; font-weight: bold; font-size: 1em;">
        <p style="margin: 0; flex: 1; ${isCrit ? "border-right: 1px solid #ddd;" : ""} padding: 0 5px;">Damage Total: <span style="font-size: 1.2em; font-weight: bold;">${dmg.normalTotal ?? dmg.total}</span></p>
        ${isCrit ? `<p style="margin: 0; flex: 1; padding: 0 5px;">Critical Total: <span style="font-size: 1.2em; font-weight: bold; color: #18520b;">${dmg.criticalTotal ?? dmg.total}</span></p>` : ""}
      </div>
      <hr style="margin: 5px 0 0; border-top: 2px solid #343a40;">
    `;
  } else if (parsedRoll.rollType === "attack" && actor && options.matchingItem) {
    const itemId = escapeHtml(options.matchingItem.id);
    const actorId = escapeHtml(actor.id);
    const critAttr = isCrit ? "true" : "false";
    damageSectionHtml = `
      <div style="display: flex; gap: 6px; margin: 6px 0;">
        <button type="button" class="cheapdice-ddb-roll-damage" data-actor-id="${actorId}" data-item-id="${itemId}" data-is-crit="${critAttr}"
          style="flex: 1; height: 28px; line-height: 26px; font-size: 0.82em; font-weight: 700; border-radius: 4px; border: 1px solid #7289da; background: #fff; color: #4b5d88; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;">
          <i class="fas fa-burst" style="color: #7289da;"></i> ${isCrit ? "Roll Crit Damage" : "Roll Damage"}
        </button>
      </div>`;
  }

  // Collapsible Modifier Breakdown
  let breakdownHtml = "";
  if (parsedRoll.rollType === "attack") {
    breakdownHtml = `
      <details style="padding: 0 5px; margin-top: 6px;">
        <summary style="font-weight: 600; font-size: 1em; text-decoration: underline; margin: 5px 0; cursor: pointer;">
          <strong>Attack/Damage Breakdown</strong>
        </summary>
        <div style="padding-top: 5px; border-top: 1px solid #ccc; font-size: 0.95em; line-height: 1.4;">
          <p style="font-weight: 500; font-size: 0.95em; margin: 5px 0;"><strong>Attack: ${modDisplay}</strong></p>
          <ul style="margin: 0 0 5px; padding-left: 15px; font-size: 0.95em; line-height: 1.4;">
            <li style="list-style-type: disc;">Source: <strong>D&amp;D Beyond Game Log</strong></li>
            <li style="list-style-type: disc;">DDB Formula: <strong><code>${escapeHtml(parsedRoll.formula)}</code></strong></li>
            <li style="list-style-type: disc;">Modifier: <strong>${modDisplay}</strong></li>
            <li style="list-style-type: disc;">DDB Result: <strong>${escapeHtml(parsedRoll.resultText)}</strong> = <strong>${parsedRoll.total}</strong></li>
          </ul>
          ${options.damage ? `
          <p style="font-weight: 500; font-size: 0.95em; margin: 5px 0;"><strong>${isSpellItem ? "Spell" : "Damage"} Formula: ${escapeHtml(options.damage.formula)}</strong></p>
          <ul style="margin: 0 0 5px; padding-left: 15px; font-size: 0.95em; line-height: 1.4;">
            <li style="list-style-type: disc;">Base ${isSpellItem ? "Spell" : "Damage"} Dice: <strong>${escapeHtml(options.damage.numericFormula || formatNumericFormula(options.damage.formula, options.damage.damageMod))}</strong></li>
            <li style="list-style-type: disc;">Damage Mods: <strong>${options.damage.damageMod >= 0 ? "+" : ""}${options.damage.damageMod ?? 0}</strong></li>
            <li style="list-style-type: disc;">Damage Total: <strong>${options.damage.normalTotal ?? options.damage.total}</strong></li>
          </ul>
          ${(options.damage.isCrit || isCrit) ? `
          <p style="font-weight: 500; font-size: 0.95em; margin: 5px 0;"><strong>Critical Bonus: +${options.damage.critBonus ?? 0}</strong></p>
          <ul style="margin: 0 0 5px; padding-left: 15px; list-style-type: disc; font-size: 0.9em; line-height: 1.4;">
            <li style="list-style-type: disc;">${isSpellItem ? "Spell" : "Weapon"} Dice (${escapeHtml(options.damage.formula.replace(/\s*[+-].*$/, "").trim())} Max): <strong>+${options.damage.critBonus ?? 0}</strong></li>
            <li style="list-style-type: disc;">Critical Total: <strong style="color: #18520b;">${options.damage.criticalTotal ?? options.damage.total}</strong></li>
          </ul>` : ""}` : ""}
        </div>
      </details>
    `;
  } else if (parsedRoll.rollType === "damage") {
    // Damage-only breakdown
    breakdownHtml = `
      <details style="margin-top: 6px; padding: 2px 4px;">
        <summary style="font-weight: 600; font-size: 0.82em; color: #666; cursor: pointer;">Damage Breakdown</summary>
        <div style="padding-top: 4px; border-top: 1px solid #e0e0e0; font-size: 0.8em; color: #555; margin-top: 3px; line-height: 1.45;">
          <div><strong>Base Formula:</strong> <code>${escapeHtml(parsedRoll.formula)}</code></div>
          <div><strong>Modifier:</strong> ${modDisplay}</div>
          <div><strong>Raw Result:</strong> ${escapeHtml(parsedRoll.resultText)} = <strong>${parsedRoll.total}</strong></div>
        </div>
      </details>
    `;
  } else {
    // Matches Dice Stuff runD20TestRoll modifier breakdown
    breakdownHtml = `
      <details style="margin-top: 6px; padding: 2px 4px;">
        <summary style="font-weight: 600; font-size: 0.82em; color: #666; cursor: pointer;">Modifier Breakdown</summary>
        <div style="padding-top: 4px; border-top: 1px solid #e0e0e0; font-size: 0.8em; color: #555; margin-top: 3px; line-height: 1.45;">
          <div><strong>Base Modifier:</strong> ${modDisplay}</div>
          <div><strong>Base Formula:</strong> <code>${escapeHtml(parsedRoll.formula)}</code></div>
          <div><strong>DDB Result:</strong> ${escapeHtml(parsedRoll.resultText)} = <strong>${parsedRoll.total}</strong></div>
        </div>
      </details>
    `;
  }

  let innerCardHtml = "";

  if (parsedRoll.rollType === "attack") {
    // Attack Card Layout (Matches Cheap Dice runAttackRoll)
    innerCardHtml = `
      <p style="margin: 0 0 4px 0;"><strong>${actorName}: ${actionName}</strong></p>
      ${tagsBlock}
      <hr style="margin: 4px 0;">
      <div style="display: flex; justify-content: space-around; align-items: flex-start; gap: 10px;">
        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column;">
          <p style="margin: 0; text-align: center; font-size: 0.85em; color: #555;">Attack Roll</p>
          ${rollBox1}
        </div>
        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column;">
          <p style="margin: 0; text-align: center; font-size: 0.85em; color: #555;">+/- Adv.</p>
          ${rollBox2}
        </div>
      </div>
      <hr style="margin: 5px 0 5px; border-top: 2px solid #343a40;">
      ${damageSectionHtml}
      ${breakdownHtml}
    `;
  } else if (parsedRoll.rollType === "damage") {
    // Dedicated Damage-Only Card Layout (Single damage roll box, no D20s)
    innerCardHtml = `
      <div style="font-family: inherit; color: #333;">
        <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
          <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${actionName}</span>
          <span style="font-size: 0.8em; color: #777;">${actorName}</span>
        </div>
        ${tagsBlock}
        <div style="margin: 6px 0; text-align: center;">
          <div style="transform: scale(0.96); margin: -2px 0;">${rollBox1}</div>
        </div>
        <div style="display: flex; justify-content: space-around; text-align: center; font-weight: bold; font-size: 1em; margin: 4px 0 6px;">
          <p style="margin: 0; flex: 1; padding: 0 5px;">Damage Total: <span style="font-size: 1.25em; font-weight: bold;">${total1}</span></p>
        </div>
        ${breakdownHtml}
      </div>
    `;
  } else if (parsedRoll.rollType === "other") {
    // Dedicated Single-Roll Card Layout for manual dice tray rolls (No companion d20)
    innerCardHtml = `
      <div style="font-family: inherit; color: #333;">
        <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
          <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${actionName}</span>
          <span style="font-size: 0.8em; color: #777;">${actorName}</span>
        </div>
        ${tagsBlock}
        <div style="margin: 6px 0; text-align: center;">
          <div style="transform: scale(0.96); margin: -2px 0;">${rollBox1}</div>
        </div>
        <div style="display: flex; justify-content: space-around; text-align: center; font-weight: bold; font-size: 1em; margin: 4px 0 6px;">
          <p style="margin: 0; flex: 1; padding: 0 5px;">Total: <span style="font-size: 1.25em; font-weight: bold;">${total1}</span></p>
        </div>
        ${breakdownHtml}
      </div>
    `;
  } else {
    // D20 Test Card Layout (Matches Cheap Dice runD20TestRoll)
    innerCardHtml = `
      <div style="font-family: inherit; color: #333;">
        <div style="display: flex; align-items: baseline; justify-content: space-between; border-bottom: 2px solid #343a40; padding-bottom: 3px; margin-bottom: 6px;">
          <span style="font-size: 1.05em; font-weight: bold; color: #2b3a4a;">${actionName}</span>
          <span style="font-size: 0.8em; color: #777;">${actorName}</span>
        </div>
        ${tagsBlock}
        <div style="display: flex; justify-content: space-around; gap: 8px; margin-bottom: 6px;">
          <div style="flex: 1; text-align: center;">
            <div style="font-size: 0.75em; font-weight: 600; color: #777; margin-bottom: 2px;">NORMAL ROLL</div>
            <div style="transform: scale(0.96); margin: -2px 0;">${rollBox1}</div>
          </div>
          <div style="flex: 1; text-align: center;">
            <div style="font-size: 0.75em; font-weight: 600; color: #777; margin-bottom: 2px;">+/- ADV.</div>
            <div style="transform: scale(0.96); margin: -2px 0;">${rollBox2}</div>
          </div>
        </div>
        ${breakdownHtml}
      </div>
    `;
  }

  if (typeof getCardDispositionWrapper === "function") {
    return getCardDispositionWrapper(actor, options.token, options.userId, innerCardHtml);
  }
  return innerCardHtml;
}

/**
 * Manages the live WebSocket connection to D&D Beyond's Game Log.
 */
export class DdbGameLogClient {
  constructor(options = {}) {
    this.ws = null;
    this.seenMessageIds = new Map();
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectAttempts = 0;
    this.maxReconnectDelayMs = 30000;
    this.onRollCallback = options.onRoll || null;
  }

  /**
   * Builds the WebSocket URL from campaign configuration.
   * @param {object} config
   * @returns {string|null}
   */
  buildSocketUrl(config) {
    const campaignId = String(config?.campaignId || "").trim();
    const token = String(config?.token || "").trim();
    const userId = String(config?.userId || "").trim();
    if (!campaignId || !token) return null;

    const params = new URLSearchParams({
      gameId: campaignId,
      stt: token
    });
    if (userId) params.set("userId", userId);
    return `${DDB_WS_BASE_URL}?${params.toString()}`;
  }

  /**
   * Resolves a short-term token via optional proxy URL if configured,
   * otherwise returns the raw token directly.
   */
  async resolveToken(rawToken, proxyUrl) {
    const cleanToken = String(rawToken || "").trim();
    const cleanProxy = String(proxyUrl || "").trim();
    if (!cleanToken) return "";
    if (cleanProxy) {
      try {
        const response = await fetch(cleanProxy, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cobaltSession: cleanToken })
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        return json.token || json.stt || cleanToken;
      } catch (err) {
        console.warn(`[${MODULE_ID}] DDB Auth Proxy failed, using raw token:`, err);
        return cleanToken;
      }
    }

    // If running in browser and token is not already a JWT (CobaltSession is not a JWT),
    // request an STT from the local Tampermonkey userscript bridge if installed.
    const isJwt = cleanToken.split(".").length === 3;
    if (!isJwt && typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      try {
        const bridgedToken = await new Promise((resolve) => {
          let timer = null;
          const handler = (e) => {
            if (timer) clearTimeout(timer);
            window.removeEventListener("ddb:response-stt", handler);
            if (e?.detail?.success && e?.detail?.stt) {
              resolve(e.detail.stt);
            } else {
              resolve(null);
            }
          };
          window.addEventListener("ddb:response-stt", handler);
          window.dispatchEvent(new CustomEvent("ddb:request-stt", {
            detail: { cobaltSession: cleanToken }
          }));
          timer = setTimeout(() => {
            window.removeEventListener("ddb:response-stt", handler);
            resolve(null);
          }, 3000);
        });

        if (bridgedToken) {
          return bridgedToken;
        }
      } catch (err) {
        console.warn(`[${MODULE_ID}] Tampermonkey bridge attempt failed:`, err);
      }
    }

    return cleanToken;
  }

  async connect(config) {
    this.disconnect();

    const token = await this.resolveToken(config?.token, config?.proxyUrl);
    const url = this.buildSocketUrl({
      campaignId: config?.campaignId,
      userId: config?.userId,
      token
    });
    if (!url) return false;

    try {
      this.ws = new WebSocket(url);

      this.ws.onopen = () => {
        this.reconnectAttempts = 0;
        console.log(`[${MODULE_ID}] Connected to D&D Beyond Game Log (Campaign ${config.campaignId}).`);
        this.startHeartbeat();
      };

      this.ws.onmessage = (event) => {
        console.log(`[${MODULE_ID}] DDB WebSocket packet received:`, event.data);
        this.handleRawMessage(event.data);
      };

      this.ws.onerror = (err) => {
        console.warn(`[${MODULE_ID}] DDB Game Log WebSocket error:`, err);
      };

      this.ws.onclose = () => {
        this.stopHeartbeat();
        this.scheduleReconnect(config);
      };

      return true;
    } catch (err) {
      console.error(`[${MODULE_ID}] Failed to open DDB Game Log WebSocket:`, err);
      return false;
    }
  }

  handleRawMessage(rawData) {
    ddbDiagnostics.lastPacketAt = Date.now();
    let parsedPacket = null;
    try {
      parsedPacket = typeof rawData === "string" ? JSON.parse(rawData) : rawData;
      if (parsedPacket?.eventType === "character-sheet/character-update/fulfilled" && (parsedPacket.entityId || parsedPacket.data?.characterId)) {
        const charId = String(parsedPacket.entityId || parsedPacket.data?.characterId);
        const now = Date.now();
        this._lastAutoSync = this._lastAutoSync || new Map();
        const prev = this._lastAutoSync.get(charId) || 0;
        if (verifiedDdbSyncChars.has(charId)) {
          const matchingActor = matchDdbActor("", charId);
          const syncSlots = Boolean(matchingActor?.getFlag?.(MODULE_ID, FLAGS.DDB_SPELL_SLOTS_ENABLED));
          const syncHp = Boolean(matchingActor?.getFlag?.(MODULE_ID, FLAGS.DDB_HP_ENABLED));
          if (syncSlots || syncHp) {
            this._autoSyncTimers = this._autoSyncTimers || new Map();
            const existingTimer = this._autoSyncTimers.get(charId);
            if (existingTimer) clearTimeout(existingTimer);
            const timer = setTimeout(() => {
              this._autoSyncTimers.delete(charId);
              console.log(`[${MODULE_ID}] Live DDB character update received for ${matchingActor.name} (${charId}) -> auto-syncing (slots=${syncSlots}, hp=${syncHp}).`);
              syncDdbCharacter(matchingActor, { syncSlots, syncHp, silent: true }).catch((e) => console.warn(`[${MODULE_ID}] Auto-sync on character update failed:`, e));
            }, 2500);
            this._autoSyncTimers.set(charId, timer);
          }
        }
      }
    } catch (_err) { /* ignore non-JSON or unrelated packets */ }

    const rawRollId = String(parsedPacket?.data?.rollId || parsedPacket?.rollId || "").trim();
    const packetNow = Date.now();
    if (rawRollId) {
      const seenRollIdTime = this.seenMessageIds.get(`rollId:${rawRollId}`);
      if (seenRollIdTime && (packetNow - seenRollIdTime) < 10000) {
        return;
      }
    }

    const parsedRolls = parseDdbGameLogEvent(rawData);
    if (rawRollId && parsedRolls.length > 0) {
      this.seenMessageIds.set(`rollId:${rawRollId}`, packetNow);
    }
    const now = Date.now();
    this.recentSourceRolls = this.recentSourceRolls || new Map();
    for (const roll of parsedRolls) {
      const charKey = String(roll.ddbCharacterId || roll.characterName || "").trim().toLowerCase();
      const actionKey = normalizeCrossSourceActionKey(roll.actionName);
      const formulaKey = String(roll.formula || "").replace(/\s+/g, "").toLowerCase();
      const footprint = `${charKey}_${actionKey}_${roll.total}_${formulaKey}`;
      const lastSeenId = this.seenMessageIds.get(roll.id);
      const lastSeenFootprint = this.seenMessageIds.get(footprint);
      if ((lastSeenId && (now - lastSeenId) < 5000) || (lastSeenFootprint && (now - lastSeenFootprint) < 5000)) {
        recordDdbDiagnosticRoll(roll, "deduped");
        continue;
      }

      // Cross-source deduplication: when "Use D&D Beyond's Digital Dice" is ON, both DDB's native
      // `dice/roll/fulfilled` and Beyond20's `custom/beyond20/roll` or ChatMessage can fire for the same roll.
      const matchedActor = (typeof game !== "undefined" && game.actors)
        ? matchDdbActor(roll.characterName, roll.ddbCharacterId)
        : null;
      const sourceKeys = buildCrossSourceKeys(roll, matchedActor);
      const curSource = roll.source || "ddb";
      const isCrossDuplicate = sourceKeys.some((sk) => {
        const prev = this.recentSourceRolls.get(sk) || recentCrossSourceRolls.get(sk);
        return prev && prev.source !== curSource && (now - prev.time) < 10000;
      });
      if (isCrossDuplicate) {
        recordDdbDiagnosticRoll(roll, "deduped");
        continue;
      }

      this._pendingBeyond20Timers = this._pendingBeyond20Timers || new Map();
      const pendingKey = `${charKey}_any_${Math.trunc(Number(roll.total))}`;

      // If DDB's authoritative dice/roll/fulfilled arrives, cancel any deferred generic Beyond20 "Roll" for this character
      if (curSource === "ddb") {
        const charPrefix = `${charKey}_any_`;
        for (const [k, pending] of this._pendingBeyond20Timers.entries()) {
          if (k === pendingKey || k.startsWith(charPrefix)) {
            clearTimeout(pending);
            this._pendingBeyond20Timers.delete(k);
          }
        }
      }

      const commitAndEmit = () => {
        const emitNow = Date.now();
        ddbDiagnostics.sources[curSource === "beyond20" ? "beyond20Ws" : "ddb"] += 1;
        this.seenMessageIds.set(roll.id, emitNow);
        this.seenMessageIds.set(footprint, emitNow);
        for (const sk of sourceKeys) {
          this.recentSourceRolls.set(sk, { source: curSource, time: emitNow, total: roll.total });
          recentCrossSourceRolls.set(sk, { source: curSource, time: emitNow, total: roll.total });
        }

        if (this.seenMessageIds.size > 300) {
          for (const [k, time] of this.seenMessageIds.entries()) {
            if (emitNow - time > 15000) this.seenMessageIds.delete(k);
          }
        }
        if (this.recentSourceRolls.size > 300) {
          for (const [k, entry] of this.recentSourceRolls.entries()) {
            if (emitNow - entry.time > 15000) this.recentSourceRolls.delete(k);
          }
        }

        if (typeof this.onRollCallback === "function") {
          this.onRollCallback(roll);
        }
      };

      // Defer generic Beyond20 "Roll" packets briefly so paired DDB dice/roll/fulfilled packets win
      if (curSource === "beyond20" && actionKey === "roll" && Number.isFinite(Number(roll.total))) {
        const existingPending = this._pendingBeyond20Timers.get(pendingKey);
        if (existingPending) clearTimeout(existingPending);
        const timer = setTimeout(() => {
          this._pendingBeyond20Timers.delete(pendingKey);
          const checkNow = Date.now();
          const alreadySuperseded = sourceKeys.some((sk) => {
            const prev = this.recentSourceRolls.get(sk) || recentCrossSourceRolls.get(sk);
            return prev && prev.source !== curSource && (checkNow - prev.time) < 10000;
          });
          if (!alreadySuperseded) {
            commitAndEmit();
          }
        }, 150);
        this._pendingBeyond20Timers.set(pendingKey, timer);
        continue;
      }

      commitAndEmit();
    }
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ action: "ping" }));
      }
    }, 45000);
  }

  stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  scheduleReconnect(config) {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    ddbDiagnostics.reconnects += 1;
    const delay = Math.min(2000 * Math.pow(2, this.reconnectAttempts), this.maxReconnectDelayMs);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.connect(config);
    }, delay);
  }

  disconnect() {
    this.stopHeartbeat();
    if (this._pendingBeyond20Timers) {
      for (const timer of this._pendingBeyond20Timers.values()) {
        clearTimeout(timer);
      }
      this._pendingBeyond20Timers.clear();
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }
}

/**
 * Posts a normalized DDB roll to Foundry Chat using Cheap Dice styling.
 * @param {object} parsedRoll
 */
export async function postDdbRollToFoundry(parsedRoll) {
  const actor = matchDdbActor(parsedRoll.characterName, parsedRoll.ddbCharacterId);
  const dedupeKeys = buildCrossSourceKeys(parsedRoll, actor);
  if (hasRecentMatchingChatMessage(parsedRoll, actor, dedupeKeys)) {
    recordDdbDiagnosticRoll(parsedRoll, "deduped");
    return null;
  }

  const activeSocket = (typeof game !== "undefined" && game.modules?.get?.(MODULE_ID)?.api?.socket)
    || (typeof globalThis !== "undefined" ? globalThis.attackSocket : null);
  if (activeSocket && typeof activeSocket.executeAsGM === "function") {
    try {
      const claimed = await activeSocket.executeAsGM("claimDdbRoll", dedupeKeys, parsedRoll.source || "ddb");
      if (claimed === false) {
        recordDdbDiagnosticRoll(parsedRoll, "deduped");
        return null;
      }
    } catch (_err) {
      // Fall through if GM is unreachable or handler is not registered in test/mock environments
    }
  }

  let requireImported = false;
  try {
    if (typeof game !== "undefined" && game.settings) {
      requireImported = Boolean(game.settings.get(MODULE_ID, SETTINGS.DDB_REQUIRE_DDB_IMPORTER));
    }
  } catch (e) {
    requireImported = false;
  }

  const isImported = Boolean(
    actor?.flags?.ddbimporter?.dndbeyond?.characterId ||
    actor?.flags?.[MODULE_ID]?.ddbCharacterId
  );

  if (requireImported && (!actor || !isImported)) {
    recordDdbDiagnosticRoll(parsedRoll, "dropped");
    return null;
  }
  const token = actor?.getActiveTokens?.()[0] || null;
  const stripParens = (s) => String(s || "").replace(/\s*\([^)]*\)/g, "").trim();
  const stripWeaponQualifier = (s) => stripParens(s).replace(/\s*[,:]\s*.*$/, "").trim();
  const cleanAction = String(parsedRoll.actionName || "").trim().toLowerCase();
  const cleanActionNoSpace = cleanAction.replace(/[\s\-_']/g, "");
  const cleanActionNoParen = stripParens(cleanAction);
  const cleanActionNoParenNoSpace = cleanActionNoParen.replace(/[\s\-_']/g, "");
  const cleanActionBase = stripWeaponQualifier(cleanAction);
  const cleanActionBaseNoSpace = cleanActionBase.replace(/[\s\-_']/g, "");
  const isNameMatch = (candidate, allowParenFallback = true) => {
    const c = String(candidate || "").trim().toLowerCase();
    if (!c) return false;
    if (c === cleanAction || c.replace(/[\s\-_']/g, "") === cleanActionNoSpace) return true;
    if (!allowParenFallback) return false;
    const cNoParen = stripParens(c);
    if (cNoParen === cleanActionNoParen || cNoParen.replace(/[\s\-_']/g, "") === cleanActionNoParenNoSpace) return true;
    const cBase = stripWeaponQualifier(c);
    return Boolean(cBase) && (cBase === cleanActionBase || cBase.replace(/[\s\-_']/g, "") === cleanActionBaseNoSpace);
  };
  const matchingItem = actor?.items?.find((i) => isNameMatch(i.name, false))
    || actor?.items?.find((i) => isNameMatch(i.name, true))
    || null;

  const isManualTrayRoll = parsedRoll.rollType === "other"
    || ["roll", "manual roll", "dice roll"].includes(String(parsedRoll.actionName || "").toLowerCase().trim());
  const isDamageOnly = parsedRoll.rollType === "damage" || parsedRoll.rollType === "heal";
  const isSingleRoll = isManualTrayRoll || isDamageOnly;

  // Resolve d20 values for dual-box layout
  const d20_1 = Number(parsedRoll.keptD20 ?? parsedRoll.d20Values?.[0] ?? (parsedRoll.total - parsedRoll.modifier));
  let d20_2 = Math.floor(Math.random() * 20) + 1;
  if (parsedRoll.d20Values?.length > 1) {
    // When DDB rolls multiple d20s (advantage / disadvantage), find the non-kept die for d20_2
    const keptIdx = parsedRoll.d20Values.indexOf(d20_1);
    let otherIdx = -1;
    if (keptIdx !== -1) {
      otherIdx = parsedRoll.d20Values.findIndex((v, idx) => idx !== keptIdx);
    }
    d20_2 = otherIdx !== -1 ? parsedRoll.d20Values[otherIdx] : parsedRoll.d20Values[1];
  }

  const bonusDice = Array.isArray(parsedRoll.dice)
    ? parsedRoll.dice.filter((d) => d.dieType && d.dieType !== "d20" && !d.dropped)
    : [];
  const bonusDiceSum = bonusDice.reduce((sum, d) => sum + Number(d.dieValue || 0), 0);

  const roundClean = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);
  const total1 = roundClean(
    isSingleRoll
      ? Number(parsedRoll.total)
      : (bonusDice.length > 0 && Number.isFinite(Number(parsedRoll.total))
        ? Number(parsedRoll.total)
        : (d20_1 + parsedRoll.modifier + bonusDiceSum))
  );
  const total2 = roundClean(d20_2 + parsedRoll.modifier);
  const isAttackCrit = parsedRoll.rollType === "attack" && (Boolean(parsedRoll.isCrit) || d20_1 === 20 || d20_2 === 20);

  let fallbackReason = "";
  const isHijackableType = parsedRoll.rollType === "attack" || parsedRoll.rollType === "spell" || parsedRoll.rollType === "damage" || parsedRoll.rollType === "heal";
  if (isHijackableType) {
    if (!actor) fallbackReason = `no-actor:${parsedRoll.characterName}`;
    else if (!cleanAction) fallbackReason = "no-action";
    else if (!activeSocket) fallbackReason = "no-socket";
  }

  // Hijack DDB attack, spell, heal, and save-spell damage rolls into Dice Stuff's full execution engine if a matching config or quick macro exists
  if (isHijackableType && actor && cleanAction && activeSocket) {
    const mergeProfileSources = (category) => ({
      ...(actor?.getFlag?.("world", category) || {}),
      ...((typeof window !== "undefined" && window.CustomRolls?.getProfileData?.(actor, category)) || {})
    });
    const quickMacroProfiles = mergeProfileSources("quickMacroProfiles");
    const attackConfigs = mergeProfileSources("attackConfigs");
    const spellConfigs = mergeProfileSources("spellConfigs");

    const actorIdPrefix = `${actor.id}_`.toLowerCase();
    const actorNamePrefix = `${String(actor.name || "").trim().toLowerCase()}:`;
    const findConfigMatch = (configsObj, stripActorPrefix = false) => {
      if (!configsObj || typeof configsObj !== "object") return null;
      const entries = Object.entries(configsObj);
      for (const allowParenFallback of [false, true]) {
        for (const [key, cfg] of entries) {
          if (!cfg || typeof cfg !== "object") continue;
          let kLower = String(key || "").trim().toLowerCase();
          if (stripActorPrefix && kLower.startsWith(actorIdPrefix)) {
            kLower = kLower.slice(actorIdPrefix.length);
          }
          const candidates = [kLower, cfg.chatCardTitle, cfg.macroName, cfg.spellName];
          if (candidates.some((cand) => isNameMatch(cand, allowParenFallback))) {
            return cfg;
          }
        }
      }
      if (matchingItem?.id) {
        for (const [, cfg] of entries) {
          if (cfg && typeof cfg === "object" && cfg.itemId && String(cfg.itemId) === String(matchingItem.id)) {
            return cfg;
          }
        }
      }
      return null;
    };

    // 1. Check quickMacroProfiles directly on this actor
    let matchedQuickMacro = findConfigMatch(quickMacroProfiles, true);

    // 2. Also check Foundry game.macros owned/named for this actor & action (e.g. "Longsword Everything" or "Actor: Longsword Everything")
    if (!matchedQuickMacro && typeof game !== "undefined" && game.macros) {
      const macroList = Array.from(typeof game.macros.values === "function" ? game.macros.values() : game.macros);
      const findMacro = (allowParen) => macroList.find((m) => {
        const mName = String(m?.name || "").trim().toLowerCase();
        const mStripped = mName.startsWith(actorNamePrefix) ? mName.slice(actorNamePrefix.length).trim() : mName;
        return isNameMatch(mName, allowParen) || isNameMatch(mStripped, allowParen);
      });
      const matchingMacro = findMacro(false) || findMacro(true);
      if (matchingMacro?.command) {
        const profileMatch = matchingMacro.command.match(/profiles\[["']([^"']+)["']\]/);
        if (profileMatch && quickMacroProfiles[profileMatch[1]]) {
          matchedQuickMacro = quickMacroProfiles[profileMatch[1]];
        }
      }
    }

    const matchedAttack = !matchedQuickMacro && parsedRoll.rollType !== "damage" && parsedRoll.rollType !== "heal" ? findConfigMatch(attackConfigs) : null;
    const matchedSpell = (!matchedQuickMacro && !matchedAttack) ? findConfigMatch(spellConfigs) : null;
    let matchedConfig = matchedQuickMacro || matchedAttack || matchedSpell;

    // For damage-only DDB rolls, only hijack if the matched config is a save spell (leave weapon/rider damage alone)
    if (parsedRoll.rollType === "damage" && matchedConfig && matchedConfig.resolutionMethod !== "save") {
      matchedConfig = null;
    }
    // For heal DDB rolls, only hijack if the matched config is a healing/temp_hp/max_hp spell
    if (parsedRoll.rollType === "heal" && matchedConfig && !["heal", "temp_hp", "max_hp"].includes(matchedConfig.resolutionMethod)) {
      matchedConfig = null;
    }

    // Auto-synthesize a spell config from the actor's Foundry sheet spell if not yet configured in Dice Stuff
    let matchedSheetSpell = null;
    if (!matchedConfig && matchingItem?.type === "spell") {
      const synthesized = buildSpellConfigFromItem(matchingItem, actor);
      const matchesType =
        ((parsedRoll.rollType === "attack" || parsedRoll.rollType === "spell") && synthesized.resolutionMethod === "attack")
        || ((parsedRoll.rollType === "damage" || (parsedRoll.rollType === "spell" && Boolean(parsedRoll.pairedDamage))) && synthesized.resolutionMethod === "save")
        || (parsedRoll.rollType === "heal" && ["heal", "temp_hp", "max_hp"].includes(synthesized.resolutionMethod))
        || (parsedRoll.rollType === "spell" && synthesized.resolutionMethod === "other" && Boolean(getSpellBuffConfig(matchingItem?.name || parsedRoll.actionName)));
      if (matchesType) {
        matchedSheetSpell = synthesized;
        matchedConfig = synthesized;
      }
    }

    if (matchedConfig) {
      const isSpellConfig = Boolean(matchedSpell || matchedSheetSpell || (matchedQuickMacro && (matchedQuickMacro.spellName || matchedQuickMacro.resolutionMethod)));
      const handlerName = isSpellConfig ? "runSpellAttackRoll" : "runAttackRoll";
      const hijackConfig = typeof foundry !== "undefined" && foundry.utils?.deepClone
        ? foundry.utils.deepClone(matchedConfig)
        : JSON.parse(JSON.stringify(matchedConfig));
      hijackConfig.isDdbHijacked = true;

      if (isSpellConfig) {
        const baseLevel = Number(hijackConfig.baseLevel ?? matchingItem?.system?.level ?? 0) || 0;
        let resolvedCastLevel = resolveDdbCastLevel(parsedRoll, hijackConfig, matchingItem);
        if (
          (parsedRoll.rollType === "attack" || parsedRoll.rollType === "spell")
          && baseLevel > 0
          && resolvedCastLevel === baseLevel
          && !parsedRoll.castLevel
          && !parsedRoll.spellLevel
        ) {
          resolvedCastLevel = await promptDdbAttackCastLevel(actor, hijackConfig, baseLevel);
        }
        if (baseLevel > 0 && !(Number(hijackConfig.baseLevel) > 0)) {
          hijackConfig.baseLevel = baseLevel;
        }
        hijackConfig.castLevel = resolvedCastLevel;
        if (resolvedCastLevel > baseLevel) {
          delete hijackConfig.effectiveAttacks;
        }
        if (
          (parsedRoll.rollType === "damage" || parsedRoll.rollType === "heal")
          && resolvedCastLevel > baseLevel
        ) {
          const ddbDiceCount = Array.isArray(parsedRoll.dice)
            ? parsedRoll.dice.filter((d) => !d.dropped).length
            : 0;
          if (ddbDiceCount > (Number(hijackConfig.damageDiceCount) || 0)) {
            hijackConfig.damageDiceCount = ddbDiceCount;
          }
        }
      }

      if (parsedRoll.rollType === "damage" || parsedRoll.rollType === "heal") {
        if (Array.isArray(parsedRoll.dice) && parsedRoll.dice.length > 0) {
          hijackConfig.injectedDamageDice = parsedRoll.dice;
        }
        if (Number.isFinite(Number(parsedRoll.total))) {
          hijackConfig.injectedDamageTotal = Number(parsedRoll.total);
        }
        if (parsedRoll.damageType) {
          hijackConfig.damageType = parsedRoll.damageType;
        }
      } else {
        if (Number.isFinite(d20_1) && d20_1 >= 1 && d20_1 <= 20) {
          hijackConfig.injectedD20_1 = d20_1;
        }
        if (parsedRoll.d20Values?.length > 1 && Number.isFinite(d20_2) && d20_2 >= 1 && d20_2 <= 20) {
          hijackConfig.injectedD20_2 = d20_2;
        }
        if (parsedRoll.pairedDamage) {
          if (Array.isArray(parsedRoll.pairedDamage.dice) && parsedRoll.pairedDamage.dice.length > 0) {
            hijackConfig.injectedDamageDice = parsedRoll.pairedDamage.dice;
          }
          if (Number.isFinite(Number(parsedRoll.pairedDamage.total))) {
            hijackConfig.injectedDamageTotal = Number(parsedRoll.pairedDamage.total);
          }
          if (parsedRoll.pairedDamage.damageType) {
            hijackConfig.damageType = parsedRoll.pairedDamage.damageType;
          }
        } else if (parsedRoll.damageType) {
          hijackConfig.damageType = parsedRoll.damageType;
        }
      }

      const ownerUser = typeof game !== "undefined" && game.users?.find?.(
        (u) => !u.isGM && u.active && actor.testUserPermission?.(u, "OWNER")
      );
      const rollUserId = (ownerUser?.targets?.size > 0 ? ownerUser.id : null)
        || (typeof game !== "undefined" ? game.user?.id : null);

      // DDB hijacked attacks stay base-only: never auto-enable optional extra damage components
      if (Array.isArray(hijackConfig.additionalDamageComponents)) {
        hijackConfig.additionalDamageComponents = hijackConfig.additionalDamageComponents.map((comp) =>
          comp ? { ...comp, isActive: false } : comp
        );
      }

      const dmgDiceStr = Array.isArray(hijackConfig.injectedDamageDice) && hijackConfig.injectedDamageDice.length > 0
        ? hijackConfig.injectedDamageDice.map((d) => d?.dieValue ?? d).join(",")
        : "none";
      console.log(`[${MODULE_ID}] Hijacking DDB attack "${parsedRoll.actionName}" -> ${handlerName} (d20: ${d20_1}${hijackConfig.injectedD20_2 ? `, ${hijackConfig.injectedD20_2}` : ""}, dmgType: ${hijackConfig.damageType || "default"}, dmgDice: ${dmgDiceStr}, dmgTotal: ${hijackConfig.injectedDamageTotal ?? "none"})`);
      await activeSocket.executeAsGM(handlerName, hijackConfig, actor.id, rollUserId);
      recordDdbDiagnosticRoll(parsedRoll, "hijacked");
      return { hijacked: true, handler: handlerName, actorId: actor.id, actionName: parsedRoll.actionName };
    } else if (!fallbackReason) {
      fallbackReason = parsedRoll.rollType === "damage"
        ? "weapon-damage-fallback"
        : `no-config:${parsedRoll.actionName}`;
    }
  }

  if (fallbackReason && isHijackableType) {
    console.warn(`[${MODULE_ID}] DDB roll "${parsedRoll.actionName}" (${parsedRoll.rollType}) using fallback (${fallbackReason})`);
  }

  // Auto-roll damage for attacks if matching item exists (for card display, without pushing to 3D dice)
  let damageData = null;
  const finalRolls = [];

  let evaluatedRoll1 = null;
  let evaluatedRoll2 = null;
  try {
    if (typeof Roll !== "undefined") {
      if (isSingleRoll) {
        // Single roll mode: Damage or Manual Dice Tray
        evaluatedRoll1 = await new Roll(parsedRoll.formula).evaluate();
        injectDiceIntoRoll(evaluatedRoll1, parsedRoll.dice, Number(parsedRoll.total));
        finalRolls.push(evaluatedRoll1);
      } else {
        // D20 Test Mode (Attack, Check, Skill, Save, Initiative)
        // Each box in the card represents a single 1d20 test roll
        const modStr = parsedRoll.modifier > 0
          ? ` + ${parsedRoll.modifier}`
          : parsedRoll.modifier < 0
            ? ` - ${Math.abs(parsedRoll.modifier)}`
            : "";
        const singleD20Formula = `1d20${modStr}`;
        const bonusFormulaPart = bonusDice.map((d) => `1${d.dieType}`).join(" + ");
        const box1Formula = bonusFormulaPart ? `1d20 + ${bonusFormulaPart}${modStr}` : singleD20Formula;

        // Primary roll (Box 1)
        evaluatedRoll1 = await new Roll(box1Formula).evaluate();
        if (bonusDice.length > 0) {
          injectDiceIntoRoll(
            evaluatedRoll1,
            [{ dieType: "d20", dieValue: d20_1, dropped: false }, ...bonusDice],
            total1
          );
        } else {
          injectD20IntoRoll(evaluatedRoll1, d20_1, total1);
        }
        finalRolls.push(evaluatedRoll1);

        // Companion roll (Box 2: +/- Adv)
        evaluatedRoll2 = await new Roll(singleD20Formula).evaluate();
        injectD20IntoRoll(evaluatedRoll2, d20_2, total2);
        finalRolls.push(evaluatedRoll2);
      }
    }
  } catch (err) {
    console.warn(`[${MODULE_ID}] Could not render 3D rolls for DDB:`, err);
  }

  if (parsedRoll.rollType === "attack" && (matchingItem || parsedRoll.pairedDamage)) {
    const pairedDmg = parsedRoll.pairedDamage || null;
    const rawDmgFormula = pairedDmg?.formula || (matchingItem ? getItemDamageFormula(matchingItem, actor) : "");
    if (rawDmgFormula) {
      try {
        const abilityKey = matchingItem ? resolveItemAbility(matchingItem, actor) : null;
        const abilityMod = abilityKey ? (actor?.system?.abilities?.[abilityKey]?.mod ?? 0) : (pairedDmg?.modifier ?? 0);
        const rollData = typeof matchingItem?.getRollData === "function"
          ? matchingItem.getRollData()
          : (typeof actor?.getRollData === "function" ? actor.getRollData() : {});
        if (rollData.mod === undefined) rollData.mod = abilityMod;

        // Evaluate base damage roll, then enforce Beyond20's exact dice faces when pairedDamage is present
        const evalDmgFormula = (pairedDmg?.formula && pairedDmg?.dice?.length > 0)
          ? pairedDmg.formula
          : rawDmgFormula;
        const dmgRoll = await new Roll(evalDmgFormula, rollData).evaluate();
        if (pairedDmg) {
          injectDiceIntoRoll(dmgRoll, pairedDmg.dice, Number(pairedDmg.total));
        }
        finalRolls.push(dmgRoll);

        const diceResults = pairedDmg?.dice?.length
          ? pairedDmg.dice.filter((d) => !d.dropped).map((d) => Number(d.dieValue))
          : (dmgRoll.dice?.flatMap((d) => d.results.map((r) => r.result)) || []);
        const baseDiceTotal = pairedDmg?.dice?.length
          ? diceResults.reduce((acc, v) => acc + v, 0)
          : (dmgRoll.dice?.reduce((acc, d) => acc + d.total, 0) || dmgRoll.total);
        const normalTotal = pairedDmg && Number.isFinite(Number(pairedDmg.total))
          ? Number(pairedDmg.total)
          : dmgRoll.total;
        const damageMod = normalTotal - baseDiceTotal;

        let criticalTotal = normalTotal;
        let critBonus = 0;
        if (isAttackCrit) {
          critBonus = parseMaxDamageFromFormula(rawDmgFormula);
          criticalTotal = normalTotal + critBonus;
        }

        let dmgRenderHtml = "";
        try {
          if (typeof dmgRoll.render === "function") {
            dmgRenderHtml = await dmgRoll.render();
          }
        } catch (e) {}

        const itemDamageType = pairedDmg?.damageType
          || unwrapDnd5eString(matchingItem?.system?.damage?.parts?.[0]?.[1], "")
          || unwrapDnd5eString(matchingItem?.system?.activities?.values?.()?.next?.()?.value?.damage?.parts?.[0]?.types, "")
          || "fire";

        damageData = {
          formula: rawDmgFormula,
          evalFormula: rawDmgFormula,
          numericFormula: formatNumericFormula(rawDmgFormula, abilityMod),
          total: normalTotal,
          normalTotal,
          criticalTotal,
          critBonus,
          isCrit: isAttackCrit,
          diceResults,
          baseDiceTotal,
          damageMod,
          damageType: itemDamageType,
          renderHtml: dmgRenderHtml
        };
      } catch (err) {
        console.warn(`[${MODULE_ID}] Could not evaluate attack damage:`, err);
      }
    }
  }

  let rollHtml1 = "";
  let rollHtml2 = "";
  const critClass1 = d20_1 === 20 ? " critical" : d20_1 === 1 ? " fumble" : "";
  const critClass2 = d20_2 === 20 ? " critical" : d20_2 === 1 ? " fumble" : "";

  if (evaluatedRoll1 && typeof evaluatedRoll1.render === "function") {
    try {
      rollHtml1 = (await evaluatedRoll1.render()).replace(/\b(dice-tooltip)\s+expanded\b/g, "$1");
      if (critClass1) rollHtml1 = rollHtml1.replace("dice-total", `dice-total${critClass1}`);
    } catch (e) {
      console.warn(`[${MODULE_ID}] Could not render roll 1 HTML:`, e);
    }
  }

  if (evaluatedRoll2 && typeof evaluatedRoll2.render === "function") {
    try {
      rollHtml2 = (await evaluatedRoll2.render()).replace(/\b(dice-tooltip)\s+expanded\b/g, "$1");
      if (critClass2) rollHtml2 = rollHtml2.replace("dice-total", `dice-total${critClass2}`);
    } catch (e) {
      console.warn(`[${MODULE_ID}] Could not render roll 2 HTML:`, e);
    }
  }

  const isSaveDamageRoll = parsedRoll.rollType === "damage"
    || (parsedRoll.rollType === "spell" && Boolean(parsedRoll.pairedDamage || damageData));
  let saveInfo = isSaveDamageRoll
    ? resolveSpellSaveInfo(matchingItem, actor, parsedRoll.actionName)
    : null;
  if (isSaveDamageRoll && (parsedRoll.saveDC || parsedRoll.saveAbility)) {
    saveInfo = {
      isSaveSpell: true,
      saveAbility: parsedRoll.saveAbility || saveInfo?.saveAbility || "dex",
      saveSuccess: saveInfo?.saveSuccess || "half",
      spellAbility: saveInfo?.spellAbility || "int",
      spellDC: parsedRoll.saveDC || saveInfo?.spellDC || 10
    };
  }

  const content = buildDdbCustomChatCardHtml(parsedRoll, actor, {
    matchingItem,
    saveInfo,
    token,
    userId: game.user?.id,
    d20_2,
    total1,
    total2,
    isCrit: isAttackCrit,
    rollHtml1,
    rollHtml2,
    damage: damageData
  });

  const speaker = actor
    ? ChatMessage.getSpeaker({ actor, token })
    : { alias: parsedRoll.characterName };

  if (hasRecentMatchingChatMessage(parsedRoll, actor, dedupeKeys)) {
    recordDdbDiagnosticRoll(parsedRoll, "deduped");
    return null;
  }

  const fallbackBuffCfg = parsedRoll.rollType === "spell"
    ? getSpellBuffConfig(matchingItem?.name || parsedRoll.actionName)
    : null;
  if (actor && fallbackBuffCfg?.autoApplyOnCast) {
    const buffOpts = { casterActorId: actor.id };
    if (actor.isOwner || game.user?.isGM) {
      await applySpellBuffOnActor(actor, fallbackBuffCfg, buffOpts);
    } else if (activeSocket) {
      await activeSocket.executeAsGM("applySpellBuff", fallbackBuffCfg.key, actor.id, game.user?.id, { mode: "apply", ...buffOpts });
    }
  }

  await ChatMessage.create({
    user: game.user.id,
    speaker,
    content,
    rolls: finalRolls,
    sound: CONFIG.sounds?.dice,
    flags: {
      [MODULE_ID]: {
        ddbRoll: true,
        ddbSource: parsedRoll.source || "ddb",
        ddbMessageId: parsedRoll.id || parsedRoll.messageId || "",
        ddbDedupeKeys: dedupeKeys
      }
    }
  });
  recordDdbDiagnosticRoll(parsedRoll, "fallback", null, fallbackReason);
}

/**
 * Extracts a numeric D&D Beyond character ID from a character URL or raw ID string.
 * @param {string} urlOrId
 * @returns {string}
 */
export function extractDdbCharacterId(urlOrId) {
  const raw = String(urlOrId || "").trim();
  if (!raw) return "";
  if (/^\d+$/.test(raw)) return raw;
  const match = raw.match(/\/characters\/(\d+)/i);
  return match ? match[1] : "";
}

/**
 * Resolves the D&D Beyond character URL for an actor, auto-populating from DDB Importer flags if present.
 * @param {Actor} actor
 * @returns {string}
 */
export function getActorDdbCharacterUrl(actor) {
  if (!actor) return "";
  const customUrl = actor.getFlag?.(MODULE_ID, FLAGS.DDB_CHARACTER_URL);
  if (customUrl) return String(customUrl).trim();
  const ddbImporterUrl = actor.flags?.ddbimporter?.dndbeyond?.url;
  if (ddbImporterUrl) return String(ddbImporterUrl).trim();
  const ddbImporterId = actor.flags?.ddbimporter?.dndbeyond?.characterId
    || actor.flags?.[MODULE_ID]?.ddbCharacterId;
  if (ddbImporterId) return `https://www.dndbeyond.com/characters/${ddbImporterId}`;
  return "";
}

/**
 * Maps D&D Beyond character spellSlots & pactMagic data into Foundry actor.update() payload.
 * @param {Actor} actor
 * @param {object} charData
 * @returns {Record<string, number>}
 */
export function computeDdbSpellSlotUpdates(actor, charData) {
  const updates = {};
  const spells = actor?.system?.spells || {};
  const ddbSlots = Array.isArray(charData?.spellSlots) ? charData.spellSlots : [];

  for (const slot of ddbSlots) {
    const lvl = Number(slot?.level);
    if (!Number.isInteger(lvl) || lvl < 1 || lvl > 9) continue;
    const key = `spell${lvl}`;
    const existingMax = Number(spells[key]?.max) || 0;
    const ddbAvail = Number(slot?.available) || 0;
    const max = ddbAvail > 0 ? ddbAvail : existingMax;
    const used = Math.max(0, Number(slot?.used) || 0);
    const remaining = Math.max(0, max - used);
    if (ddbAvail > 0 && ddbAvail !== existingMax) {
      updates[`system.spells.${key}.max`] = ddbAvail;
    }
    updates[`system.spells.${key}.value`] = remaining;
  }

  const pactList = Array.isArray(charData?.pactMagic) ? charData.pactMagic : [];
  if (pactList.length > 0) {
    const pact = pactList.find((p) => Number(p?.available) > 0 || Number(p?.used) > 0) || pactList[0];
    if (pact) {
      const existingPactMax = Number(spells.pact?.max) || 0;
      const ddbPactAvail = Number(pact.available) || 0;
      const pactMax = ddbPactAvail > 0 ? ddbPactAvail : existingPactMax;
      const pactUsed = Math.max(0, Number(pact.used) || 0);
      const pactRemaining = Math.max(0, pactMax - pactUsed);
      if (ddbPactAvail > 0 && ddbPactAvail !== existingPactMax) {
        updates["system.spells.pact.max"] = ddbPactAvail;
      }
      updates["system.spells.pact.value"] = pactRemaining;
    }
  }

  return updates;
}

/**
 * Maps D&D Beyond character HP fields into Foundry actor.update() payload.
 * Uses Foundry's existing max HP unless DDB has overrideHitPoints set.
 * @param {Actor} actor
 * @param {object} charData
 * @returns {Record<string, number>}
 */
export function computeDdbHpUpdates(actor, charData) {
  const updates = {};
  if (!actor || !charData || typeof charData !== "object") return updates;

  const hp = actor.system?.attributes?.hp || {};
  const existingMax = Number(hp.effectiveMax ?? hp.max) || 0;
  const overrideHp = Number(charData.overrideHitPoints) || 0;
  const effectiveMax = overrideHp > 0 ? overrideHp : existingMax;

  const removed = Math.max(0, Number(charData.removedHitPoints) || 0);
  const tempHp = Math.max(0, Number(charData.temporaryHitPoints) || 0);
  const nextHp = Math.max(0, effectiveMax - removed);

  if (overrideHp > 0 && overrideHp !== Number(hp.max)) {
    updates["system.attributes.hp.max"] = overrideHp;
  }
  if (nextHp !== Number(hp.value)) {
    updates["system.attributes.hp.value"] = nextHp;
  }
  if (tempHp !== Number(hp.temp || 0)) {
    updates["system.attributes.hp.temp"] = tempHp;
  }

  return updates;
}

const verifiedDdbSyncChars = new Set();

/**
 * Fetches live character JSON from D&D Beyond for an actor using DDB Importer, proxy, or direct fetch.
 * @param {Actor} actor
 * @param {object} [options]
 * @param {boolean} [options.silent=false]
 * @returns {Promise<object|null>}
 */
async function fetchDdbCharacterData(actor, { silent = false } = {}) {
  if (!actor) return null;
  const charUrl = getActorDdbCharacterUrl(actor);
  const characterId = extractDdbCharacterId(charUrl);
  if (!characterId) {
    if (!silent) {
      ui.notifications?.warn?.(`No D&D Beyond character URL/ID found for ${actor.name}. Configure it in GM Tools.`);
    }
    return null;
  }

  // For DDB character proxy, prefer dedicated CobaltSession cookie, then ddb-importer's cookie, then non-JWT Dice Stuff token
  let cobalt = "";
  try {
    cobalt = String(game.settings.get(MODULE_ID, SETTINGS.DDB_COBALT_COOKIE) || "").trim();
  } catch (e) { /* ignore */ }
  if (!cobalt) {
    try {
      cobalt = String(game.settings.get("ddb-importer", "cobalt-cookie") || "").trim();
    } catch (e) { /* ignore */ }
  }
  if (!cobalt) {
    try {
      const dsToken = String(game.settings.get(MODULE_ID, SETTINGS.DDB_COBALT_TOKEN) || "").trim();
      // Only use Dice Stuff token as CobaltSession if it is not a short-term JWT (eyJ...)
      if (dsToken && !dsToken.startsWith("eyJ")) {
        cobalt = dsToken;
      }
    } catch (e) { /* ignore */ }
  }
  // Strip "CobaltSession=" prefix or surrounding quotes if pasted with key
  cobalt = cobalt.replace(/^["']|["']$/g, "");
  if (cobalt.toLowerCase().startsWith("cobaltsession=")) {
    cobalt = cobalt.slice(14).trim();
  }
  console.log(`[${MODULE_ID}] Syncing DDB character ${characterId} (cobalt present: ${Boolean(cobalt)}, length: ${cobalt.length})`);

  let customProxy = "";
  try {
    customProxy = String(game.settings.get(MODULE_ID, SETTINGS.DDB_PROXY_URL) || "").trim();
  } catch (e) { /* ignore */ }

  const proxyCandidates = [];
  if (customProxy) {
    proxyCandidates.push(customProxy.replace(/\/+$/, ""));
  }

  try {
    if (game.modules.get("ddb-importer")?.active) {
      const isCustomProxy = Boolean(game.settings.get("ddb-importer", "custom-proxy"));
      const importerEndpoint = String(game.settings.get("ddb-importer", "api-endpoint") || "").trim().replace(/\/+$/, "");
      if (isCustomProxy && importerEndpoint) {
        proxyCandidates.push(importerEndpoint);
      }
      proxyCandidates.push("https://proxy.ddb.mrprimate.co.uk");
    }
  } catch (e) { /* ignore */ }

  // Generic fallback public proxy candidate if not already present
  if (!proxyCandidates.includes("https://proxy.ddb.mrprimate.co.uk")) {
    proxyCandidates.push("https://proxy.ddb.mrprimate.co.uk");
  }

  let charJson = null;
  let lastError = null;

  const extractCharData = (payload) => {
    if (!payload || typeof payload !== "object") return null;
    if (Array.isArray(payload.spellSlots)) return payload;
    if (payload.data && Array.isArray(payload.data.spellSlots)) return payload.data;
    if (payload.character && Array.isArray(payload.character.spellSlots)) return payload.character;
    if (payload.data?.character && Array.isArray(payload.data.character.spellSlots)) return payload.data.character;
    return null;
  };

  // Strategy 0: Use installed ddb-importer's native DDBCharacter fetcher (handles proxy & auth natively)
  try {
    const ddbiLib = game.modules?.get?.("ddb-importer")?.api?.lib;
    if (ddbiLib?.DDBCharacter) {
      const ddbChar = new ddbiLib.DDBCharacter({ currentActor: actor, characterId });
      let fetched = null;
      if (typeof ddbChar.getCharacterData === "function") {
        try {
          fetched = await ddbChar.getCharacterData({ syncId: Date.now() });
        } catch (_e) {
          fetched = await ddbChar.getCharacterData();
        }
      }
      const candidate = ddbChar?.source?.ddb || fetched;
      const extracted = extractCharData(candidate);
      if (extracted) {
        charJson = extracted;
      }
    }
  } catch (err) {
    console.warn(`[${MODULE_ID}] ddb-importer DDBCharacter fetch failed:`, err);
    lastError = err;
  }

  // Strategy 1: Iterate proxy candidates
  if (!charJson) {
    for (const base of proxyCandidates) {
    if (charJson) break;
    try {
      const payload = { characterId: Number(characterId) || characterId };
      if (cobalt) payload.cobalt = cobalt;
      const res = await fetch(`${base}/proxy/character`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        const extracted = extractCharData(json);
        if (extracted) {
          charJson = extracted;
          break;
        }
        console.warn(`[${MODULE_ID}] Proxy ${base} returned 200 without character spellSlots:`, json);
        lastError = new Error(json?.message || json?.error || `${base} returned unexpected payload`);
      } else {
        console.warn(`[${MODULE_ID}] Proxy ${base} returned HTTP ${res.status}:`, json);
        lastError = new Error(json?.message || `${base} returned HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn(`[${MODULE_ID}] Proxy ${base} fetch error:`, err);
      lastError = err;
    }
    }
  }

  // Strategy 2: Direct fetch fallback (works in Electron / Foundry Desktop app without browser CORS)
  if (!charJson) {
    try {
      const res = await fetch(`https://character-service.dndbeyond.com/character/v5/character/${characterId}`);
      if (res.ok) {
        const json = await res.json();
        const extracted = extractCharData(json);
        if (extracted) {
          charJson = extracted;
        }
      }
    } catch (err) {
      if (!lastError) lastError = err;
    }
  }

  if (!charJson) {
    console.warn(`[${MODULE_ID}] Failed to sync DDB character for ${actor.name}:`, lastError);
    if (!silent) {
      const msg = String(lastError?.message || "");
      ui.notifications?.error?.(`Failed to sync D&D Beyond data for ${actor.name}: ${msg || "Check DDB proxy / Cobalt cookie."}`);
    }
    return null;
  }

  verifiedDdbSyncChars.add(String(characterId));
  return charJson;
}

/**
 * Fetches live character data from D&D Beyond and updates spell slots and/or HP on the Foundry actor.
 * @param {Actor} actor
 * @param {object} [options]
 * @param {boolean} [options.syncSlots=false]
 * @param {boolean} [options.syncHp=false]
 * @param {boolean} [options.silent=false]
 * @returns {Promise<boolean>}
 */
export async function syncDdbCharacter(actor, { syncSlots = false, syncHp = false, silent = false } = {}) {
  const charJson = await fetchDdbCharacterData(actor, { silent });
  if (!charJson) return false;

  const updates = {};
  if (syncSlots) {
    Object.assign(updates, computeDdbSpellSlotUpdates(actor, charJson));
  }
  if (syncHp) {
    Object.assign(updates, computeDdbHpUpdates(actor, charJson));
  }

  console.log(`[${MODULE_ID}] DDB updates for ${actor.name}:`, updates);
  if (Object.keys(updates).length > 0) {
    await actor.update(updates);
  }
  if (!silent) {
    const label = syncSlots && syncHp ? "character data" : (syncHp ? "HP" : "spell slots");
    ui.notifications?.info?.(`Synced ${label} from D&D Beyond for ${actor.name}.`);
  }
  return true;
}

/**
 * Fetches live spell slot usage from D&D Beyond for an actor and updates the Foundry actor sheet.
 * @param {Actor} actor
 * @param {object} [options]
 * @returns {Promise<boolean>}
 */
export async function syncDdbSpellSlots(actor, { silent = false } = {}) {
  return syncDdbCharacter(actor, { syncSlots: true, syncHp: false, silent });
}

/**
 * Fetches live HP & Temp HP from D&D Beyond for an actor and updates the Foundry actor sheet.
 * @param {Actor} actor
 * @param {object} [options]
 * @returns {Promise<boolean>}
 */
export async function syncDdbHp(actor, { silent = false } = {}) {
  return syncDdbCharacter(actor, { syncSlots: false, syncHp: true, silent });
}

/**
 * Parses a single campaign ID, campaign URL, or comma/whitespace-separated list into unique campaign IDs.
 * @param {string|string[]} raw
 * @returns {string[]}
 */
export function parseDdbCampaignIds(raw) {
  const parts = Array.isArray(raw)
    ? raw.map((item) => String(item ?? "").trim())
    : String(raw ?? "").split(/[\s,;]+/);

  const seen = new Set();
  const ids = [];
  for (const part of parts) {
    if (!part) continue;
    const urlMatch = part.match(/\/campaigns\/(\d+)/i);
    const cleanId = urlMatch ? urlMatch[1] : part.trim();
    if (cleanId && !seen.has(cleanId)) {
      seen.add(cleanId);
      ids.push(cleanId);
    }
  }
  return ids;
}

/**
 * Manages multiple DdbGameLogClient instances so the GM can listen to multiple campaigns simultaneously.
 */
export class DdbMultiCampaignManager {
  constructor(options = {}) {
    this.onRoll = options.onRoll || null;
    this.createClient = options.createClient || ((opts) => new DdbGameLogClient(opts));
    this.clients = new Map();
    this.fallbackClient = this.createClient({ onRoll: this.onRoll });
  }

  async connect(config = {}) {
    this.disconnect();

    const rawCampaigns = config.campaignIds ?? config.campaignId;
    const campaignIds = parseDdbCampaignIds(rawCampaigns);
    if (!campaignIds.length || !String(config.token || "").trim()) {
      return false;
    }

    let anyConnected = false;
    for (const campaignId of campaignIds) {
      const client = this.createClient({ onRoll: this.onRoll });
      const ok = await client.connect({
        campaignId,
        userId: config.userId,
        token: config.token,
        proxyUrl: config.proxyUrl
      });
      if (ok) {
        this.clients.set(campaignId, client);
        anyConnected = true;
      } else {
        client.disconnect();
      }
    }
    return anyConnected;
  }

  disconnect() {
    for (const client of this.clients.values()) {
      client.disconnect();
    }
    this.clients.clear();
  }

  handleRawMessage(rawData) {
    const firstClient = this.clients.values().next().value || this.fallbackClient;
    return firstClient.handleRawMessage(rawData);
  }

  getConnectedCampaignIds() {
    return Array.from(this.clients.keys());
  }
}

let activeClient = null;

/**
 * Initializes the DDB Game Log listener on GM login and exposes testing helpers.
 */
export function initDdbListener() {
  activeClient = new DdbMultiCampaignManager({
    onRoll: (parsedRoll) => {
      postDdbRollToFoundry(parsedRoll).catch((err) => {
        console.error(`[${MODULE_ID}] Failed to post DDB roll:`, err);
      });
    }
  });

  // Expose API on window.CustomRolls.ddb for testing & diagnostics
  window.CustomRolls = window.CustomRolls || {};
  window.CustomRolls.ddb = {
    syncSpellSlots: (actor) => syncDdbSpellSlots(actor),
    syncHp: (actor) => syncDdbHp(actor),
    syncCharacter: (actor, opts) => syncDdbCharacter(actor, opts),
    getActorDdbUrl: (actor) => getActorDdbCharacterUrl(actor),
    extractCharacterId: (urlOrId) => extractDdbCharacterId(urlOrId),
    connect: () => {
      if (!game.user?.isGM) return false;
      return activeClient.connect({
        campaignId: game.settings.get(MODULE_ID, SETTINGS.DDB_CAMPAIGN_ID),
        userId: game.settings.get(MODULE_ID, SETTINGS.DDB_USER_ID),
        token: game.settings.get(MODULE_ID, SETTINGS.DDB_COBALT_TOKEN),
        proxyUrl: game.settings.get(MODULE_ID, SETTINGS.DDB_PROXY_URL)
      });
    },
    disconnect: () => activeClient.disconnect(),
    getConnectedCampaigns: () => activeClient.getConnectedCampaignIds(),
    syncFromClipboard: async () => {
      if (!game.user?.isGM) return false;
      try {
        const text = await navigator.clipboard.readText();
        const clean = String(text || "").trim();
        if (!clean) {
          ui.notifications?.warn?.("Clipboard is empty. Click 'Sync DDB Token' on D&D Beyond first.");
          return false;
        }
        await game.settings.set(MODULE_ID, SETTINGS.DDB_COBALT_TOKEN, clean);
        ui.notifications?.info?.("DDB Token updated from clipboard! Connecting...");
        return await window.CustomRolls.ddb.connect();
      } catch (err) {
        ui.notifications?.error?.("Failed to read clipboard: " + (err?.message || err));
        return false;
      }
    },
    ingestEvent: (rawEvent) => activeClient.handleRawMessage(rawEvent),
    isBeyond20Message: (msg, data) => isBeyond20ChatMessage(msg, data),
    parseBeyond20Message: (msg, data) => parseBeyond20ChatMessage(msg, data),
    getStats: () => getDdbDiagnosticsStats(),
    getRecentRolls: (limit = 15) => getRecentDdbRolls(limit),
    resetStats: () => resetDdbDiagnostics(),
    simulateRoll: (actionName = "Longsword", rollType = "to hit", rollKind = "advantage") => {
      const sampleActor = canvas?.tokens?.controlled?.[0]?.actor || game.actors?.contents?.[0];
      const d1 = Math.floor(Math.random() * 20) + 1;
      const d2 = Math.floor(Math.random() * 20) + 1;
      const kept = rollKind === "disadvantage" ? Math.min(d1, d2) : Math.max(d1, d2);
      const mod = 7;
      const mockEvent = {
        id: `sim-${Date.now()}`,
        eventType: "dice/roll/fulfilled",
        entityId: "sim-char-1",
        context: { name: sampleActor?.name || "Test Hero" },
        data: {
          action: actionName,
          rolls: [
            {
              rollType,
              rollKind,
              diceNotation: {
                set: [{
                  count: rollKind === "normal" ? 1 : 2,
                  dieType: "d20",
                  dice: rollKind === "normal"
                    ? [{ dieType: "d20", dieValue: d1 }]
                    : [{ dieType: "d20", dieValue: d1 }, { dieType: "d20", dieValue: d2 }]
                }],
                constant: mod
              },
              result: {
                constant: mod,
                values: [rollKind === "normal" ? d1 : kept],
                total: (rollKind === "normal" ? d1 : kept) + mod,
                text: `${rollKind === "normal" ? d1 : kept} + ${mod}`
              }
            }
          ]
        }
      };
      activeClient.handleRawMessage(mockEvent);
      return mockEvent;
    }
  };

  // Delegated click handler for interactive Damage button on DDB cards
  Hooks.on("renderChatLog", (app, html) => {
    const root = html?.[0] ?? html;
    if (!root || root._gpDdbDamageBound) return;
    root._gpDdbDamageBound = true;

    root.addEventListener("click", async (e) => {
      const btn = e.target?.closest?.(".cheapdice-ddb-roll-damage");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();

      const actorId = btn.dataset.actorId;
      const itemId = btn.dataset.itemId;
      const isCrit = btn.dataset.isCrit === "true";

      const actor = game.actors?.get(actorId);
      const item = actor?.items?.get(itemId);
      if (!item) {
        ui.notifications?.warn?.("Matching Foundry item not found on actor.");
        return;
      }

      if (typeof item.rollDamage === "function") {
        await item.rollDamage({ critical: isCrit });
      } else if (typeof item.use === "function") {
        await item.use();
      }
    });
  });

  // Intercept Beyond20 ChatMessages (when D&D Beyond Digital Dice is off or Beyond20 echoes a digital-dice roll) and route into DDB pipeline
  Hooks.on("preCreateChatMessage", (message, data, options, userId) => {
    if (userId && game?.user?.id && userId !== game.user.id) return;
    if (!isBeyond20ChatMessage(message, data)) return;
    const parsedRolls = parseBeyond20ChatMessage(message, data);
    const hasRawRolls = (Array.isArray(message?.rolls) && message.rolls.length > 0)
      || (Array.isArray(data?.rolls) && data.rolls.length > 0);
    if (!parsedRolls || parsedRolls.length === 0) {
      if (hasRawRolls) return false;
      return;
    }

    const rollsToPost = mergeBeyond20AttackAndDamage(parsedRolls);

    const now = Date.now();
    ddbDiagnostics.lastPacketAt = now;
    Promise.resolve().then(async () => {
      for (const parsedRoll of rollsToPost) {
        const actor = (typeof game !== "undefined" && game.actors)
          ? matchDdbActor(parsedRoll.characterName, parsedRoll.ddbCharacterId)
          : null;
        const sourceKeys = buildCrossSourceKeys(parsedRoll, actor);
        const isCrossDuplicate = sourceKeys.some((sk) => {
          const prev = recentCrossSourceRolls.get(sk);
          return prev && prev.source !== "beyond20-chat" && (now - prev.time) < 10000;
        });
        if (isCrossDuplicate || hasRecentMatchingChatMessage(parsedRoll, actor, sourceKeys)) {
          recordDdbDiagnosticRoll(parsedRoll, "deduped", "beyond20Chat");
          continue;
        }
        ddbDiagnostics.sources.beyond20Chat += 1;
        for (const sk of sourceKeys) {
          recentCrossSourceRolls.set(sk, { source: "beyond20-chat", time: now, total: parsedRoll.total });
        }
        try {
          await postDdbRollToFoundry(parsedRoll);
        } catch (err) {
          console.error(`[${MODULE_ID}] Failed to post intercepted Beyond20 roll:`, err);
        }
      }
    });
    return false;
  });

  Hooks.once("ready", () => {
    if (!game.user?.isGM) return;
    const campaignIds = parseDdbCampaignIds(game.settings.get(MODULE_ID, SETTINGS.DDB_CAMPAIGN_ID));
    const token = game.settings.get(MODULE_ID, SETTINGS.DDB_COBALT_TOKEN);
    if (campaignIds.length > 0 && token) {
      window.CustomRolls.ddb.connect();
    }
  });
}
