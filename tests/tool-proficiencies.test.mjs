import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { getActorToolEntries, resolveToolCheckData } from "../modules/socket-handlers.js";

function makeActor({ prof = 3, abilities = {}, tools = {}, items = [] } = {}) {
  return {
    system: {
      attributes: { prof },
      abilities: {
        str: { mod: 1 },
        dex: { mod: 4 },
        con: { mod: 2 },
        int: { mod: 2 },
        wis: { mod: 1 },
        cha: { mod: 0 },
        ...abilities
      },
      tools
    },
    items
  };
}

describe("Tool proficiency resolution", () => {
  it("recognizes dnd5e system.tools.woodcarver.value alongside item-based thieves tools", () => {
    const actor = makeActor({
      prof: 3,
      tools: {
        woodcarver: { value: 1, ability: "dex" }
      },
      items: [
        { id: "it1", type: "tool", name: "Thieves' Tools", system: { proficient: 1, ability: "dex" } },
        { id: "w1", type: "weapon", name: "Dart", system: { proficient: 1 } }
      ]
    });

    const entries = getActorToolEntries(actor, {});
    const proficient = entries.filter((e) => e.isProficient);
    const profKeys = proficient.map((e) => e.key);

    assert.ok(profKeys.includes("woodcarver"));
    assert.ok(profKeys.includes("thieves"));
    assert.equal(proficient.some((e) => e.name.toLowerCase().includes("dart")), false);

    const woodcarver = proficient.find((e) => e.key === "woodcarver");
    assert.equal(woodcarver.bonus, 7); // 4 dex + 3 pb
  });

  it("supports expertise (2), half proficiency (0.5), and apostrophe-normalized item matching", () => {
    const actor = makeActor({
      prof: 4,
      tools: {
        thieves: { value: 2, ability: "dex" },
        cook: { value: 0.5, ability: "wis" }
      },
      items: [
        { id: "it2", type: "tool", name: "Alchemist's Supplies", system: { value: 1, ability: "int" } }
      ]
    });

    const entries = getActorToolEntries(actor, {});
    const thieves = entries.find((e) => e.key === "thieves");
    const cook = entries.find((e) => e.key === "cook");
    const alchemist = entries.find((e) => e.key === "alchemist");

    assert.equal(thieves.profLevel, 2);
    assert.equal(thieves.bonus, 12); // 4 dex + 8 expertise
    assert.equal(cook.profLevel, 0.5);
    assert.equal(cook.bonus, 3); // 1 wis + floor(4 * 0.5)
    assert.equal(alchemist.isProficient, true);
    assert.equal(alchemist.bonus, 6); // 2 int + 4 pb
  });

  it("includes Vehicles, specific instruments, gaming sets, and custom tool items without dumping unproficient CONFIG.DND5E.tools aliases", () => {
    const actor = makeActor({
      prof: 2,
      tools: {
        land: { value: 1, ability: "dex" },
        lute: { value: 1, ability: "cha" },
        dice: { value: 1 },
        disg: { value: 1 }
      },
      items: [
        { id: "custom1", type: "tool", name: "Airship Helm", system: { value: 1, ability: new Set(["int"]) } }
      ]
    });

    const configTools = {
      disg: { label: "disg", ability: "cha" },
      thief: { label: "thief", ability: "dex" },
      fingerprintkit: { label: "Fingerprint Kit", ability: "int" }
    };

    const entries = getActorToolEntries(actor, configTools);
    const land = entries.find((e) => e.key === "land");
    const lute = entries.find((e) => e.key === "lute");
    const dice = entries.find((e) => e.key === "dice");
    const disguise = entries.find((e) => e.key === "disguise");
    const airship = entries.find((e) => e.key === "item_custom1");

    assert.equal(land?.name, "Vehicles (Land)");
    assert.equal(land?.isProficient, true);
    assert.equal(land?.bonus, 6);

    assert.equal(lute?.name, "Lute");
    assert.equal(lute?.bonus, 2);

    assert.equal(dice?.name, "Dice Set");
    assert.equal(dice?.bonus, 3); // 1 wis + 2 pb

    assert.equal(disguise?.isProficient, true);
    assert.equal(entries.some((e) => e.key === "disg" || e.key === "thief" || e.key === "fingerprintkit"), false);

    assert.equal(airship?.name, "Airship Helm");
    assert.equal(airship?.ability, "int");
    assert.equal(airship?.bonus, 4);
  });

  it("resolveToolCheckData resolves roll metadata for extra and custom tools", () => {
    const actor = makeActor({
      prof: 3,
      tools: {
        woodcarver: { value: 1, ability: "dex" }
      }
    });

    const resolved = resolveToolCheckData(actor, "woodcarver", {});
    assert.equal(resolved.name, "Woodcarver's Tools");
    assert.equal(resolved.ability, "dex");
    assert.equal(resolved.isProficient, true);
    assert.equal(resolved.bonus, 7);
    assert.equal(resolved.sublabel, "DEX Base + PB (+3)");
  });

  it("excludes dart and weaponIds keys even if present in actor.system.tools or CONFIG.DND5E.tools", () => {
    const actor = makeActor({
      prof: 3,
      tools: {
        dart: { value: 1, ability: "dex" },
        club: { value: 1, ability: "str" },
        woodcarver: { value: 1, ability: "dex" }
      }
    });

    const configTools = {
      dart: { label: "Dart", ability: "dex" }
    };
    const weaponIds = {
      dart: "Compendium.dnd5e.items.dart",
      club: "Compendium.dnd5e.items.club"
    };

    const entries = getActorToolEntries(actor, configTools, weaponIds);
    const keys = entries.map((e) => e.key);
    assert.equal(keys.includes("dart"), false);
    assert.equal(keys.includes("club"), false);
    assert.equal(keys.includes("woodcarver"), true);
  });

  it("formats concatenated lowercase tool keys with spaces and matches space-stripped tool items", () => {
    const actor = makeActor({
      prof: 3,
      tools: {
        monsterharvestingtools: { value: 1, ability: "wis" },
        tattooingtools: { value: 1, ability: "dex" }
      },
      items: [
        { id: "mht1", type: "tool", name: "Monster Harvesting Tools", system: { value: 1, ability: "wis" } }
      ]
    });

    const entries = getActorToolEntries(actor, {});
    const mht = entries.find((e) => e.key === "monsterharvestingtools");
    const tattoo = entries.find((e) => e.key === "tattooingtools");

    assert.equal(mht?.name, "Monster Harvesting Tools");
    assert.equal(mht?.isProficient, true);
    assert.equal(mht?.bonus, 4); // 1 wis + 3 pb
    assert.equal(entries.some((e) => e.key === "item_mht1"), false);

    assert.equal(tattoo?.name, "Tattooing Tools");
    assert.equal(tattoo?.isProficient, true);
  });
});
