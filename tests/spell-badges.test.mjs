import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSpellBadgeMetadata,
  buildSpellInspectorTags,
  buildSpellDescriptionChatTags,
  renderSpellBadgeHtml
} from "../modules/custom-rolls.js";

function makeMockActor(items = []) {
  const byId = new Map(items.map((it) => [it.id, it]));
  const byName = new Map(items.map((it) => [it.name, it]));
  return {
    items: {
      get: (id) => byId.get(id) ?? null,
      getName: (name) => byName.get(name) ?? null
    }
  };
}

test("resolveSpellBadgeMetadata unwraps modern dnd5e Set properties as fallback for older configs", () => {
  const actor = makeMockActor([
    {
      id: "spell-1",
      name: "Detect Magic",
      type: "spell",
      system: {
        level: 1,
        properties: new Set(["vocal", "somatic", "concentration", "ritual"]),
        activation: { cost: 1, type: "action" },
        range: { value: 30, units: "ft" },
        duration: { value: 10, units: "minute" }
      }
    }
  ]);

  // Older saved config without ritual/components/duration populated
  const legacyConfig = {
    itemId: "spell-1",
    spellName: "Detect Magic",
    baseLevel: 1,
    targetType: "self"
  };

  const meta = resolveSpellBadgeMetadata(legacyConfig, actor);
  assert.equal(meta.levelTag, "Level 1");
  assert.equal(meta.castingTime, "1 action");
  assert.equal(meta.range, "30 ft");
  assert.equal(meta.durTag, "Dur: 10 minute");
  assert.equal(meta.targetTag, "Target: Self");
  assert.equal(meta.concentration, true);
  assert.equal(meta.ritual, true);
  assert.equal(meta.compTag, "Comp: V,S");
});

test("buildSpellInspectorTags includes components, duration, range, concentration, and ritual", () => {
  const cfg = {
    baseLevel: 3,
    castingTime: "1 Action",
    range: "120 ft",
    duration: "1 Minute",
    effectiveDuration: "10 Minutes",
    concentration: true,
    ritual: true,
    extraTargets: 2,
    conditions: ["charmed"],
    components: { v: true, s: true, m: true, costly: true }
  };

  const tags = buildSpellInspectorTags(cfg, null);
  assert.deepEqual(tags, [
    "1 Action",
    "120 ft",
    "Dur: 10 Minutes",
    "Comp: V,S,M*",
    "+2 Targets",
    "Concentration",
    "Ritual",
    "Charmed"
  ]);
});

test("buildSpellDescriptionChatTags includes base level and cast-card style badges without duplicates", () => {
  const sp = {
    baseLevel: 0,
    castingTime: "1 Action",
    range: "60 ft",
    duration: "Instantaneous",
    targetType: "area",
    areaShape: "cone",
    areaSize: "15 ft",
    concentration: false,
    ritual: false,
    components: { v: true, s: true, m: false, costly: false }
  };

  const inspectorTags = buildSpellInspectorTags(sp, null);
  const chatTags = buildSpellDescriptionChatTags(sp, null, inspectorTags);

  assert.deepEqual(chatTags, [
    "Cantrip",
    "1 Action",
    "60 ft",
    "Target: Cone (15 ft)",
    "Dur: Instantaneous",
    "Comp: V,S"
  ]);
});

test("buildSpellDescriptionChatTags always uses baseLevel for leveled ritual spells", () => {
  const sp = {
    baseLevel: 2,
    castingTime: "10 Minutes",
    range: "Touch",
    duration: "1 Hour",
    targetType: "creature",
    concentration: true,
    ritual: true,
    components: { v: true, s: true, m: true, costly: false }
  };

  const chatTags = buildSpellDescriptionChatTags(sp, null);
  assert.equal(chatTags[0], "Level 2");
  assert.ok(chatTags.includes("Ritual"));
  assert.ok(chatTags.includes("Concentration"));
  assert.ok(chatTags.includes("Comp: V,S,M"));
  assert.ok(chatTags.includes("Dur: 1 Hour"));
  assert.ok(chatTags.includes("Target: Creature(s)"));
});

test("renderSpellBadgeHtml applies distinct styling for Concentration and Ritual", () => {
  const concChat = renderSpellBadgeHtml("Concentration", { variant: "chat" });
  const ritualChat = renderSpellBadgeHtml("Ritual", { variant: "chat" });
  const ritualInsp = renderSpellBadgeHtml("Ritual", { variant: "inspector" });

  assert.match(concChat, /#a34848/);
  assert.match(ritualChat, /#0f766e/);
  assert.match(ritualInsp, /#0f766e/);
  assert.match(ritualInsp, /font-weight: 700/);
});
