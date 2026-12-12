// =============================================================================
// CHEAP DICE: CONSTANTS & ENUMS
// =============================================================================

const _detectedModuleId = typeof import.meta?.url === "string"
  ? (import.meta.url.match(/\/modules\/([^/]+)\//)?.[1] ?? null)
  : null;

export const MODULE_ID = _detectedModuleId || "cheapdice";

export const FLAGS = Object.freeze({
  SHOW_AC: "showAC",
  HUD_ASSIGNED_SLOTS: "hudAssignedSlots",
  SPELL_CONFIGS: "spellConfigs",
  ATTACK_CONFIGS: "attackConfigs",
  D20_PROFILES: "d20ProfilesV2",
  DDB_SPELL_SLOTS_ENABLED: "ddbSpellSlotsEnabled",
  DDB_HP_ENABLED: "ddbHpEnabled",
  DDB_CHARACTER_URL: "ddbCharacterUrl",
  WARFARE: "warfare",
  WARFARE_COMPONENT: "warfareComponent"
});

export const SETTINGS = Object.freeze({
  GLOBAL_SHOW_AC: "globalShowAC",
  CUSTOM_ROLL_PROFILES: "customRollProfiles",
  FEATURES: Object.freeze({
    TOKEN_AC: "featureTokenAc",
    TOKEN_HUD: "featureTokenHud",
    ELEVATION_CONTROL: "featureElevationControl",
    CUSTOM_ROLLS: "featureCustomRolls",
    PRESET_EDITORS: "featurePresetEditors",
    SOCKET_HANDLERS: "featureSocketHandlers",
    ANIMATIONS: "featureAnimations",
    MACRO_GENERATOR: "enableMacroGenerator",
    CORE_SETTINGS_ENFORCER: "coreSettingsEnforcer",
    APPLY_CUSTOM_KEYBINDINGS: "applyCustomKeybindings",
    CHAT_CONTROLS: "featureChatControls",
    DICE_TRAY: "featureDiceTrayCopycat",
    DDB_LISTENER: "featureDdbListener",
    SMARTPHONE_WIDGET: "featureSmartphoneWidget",
    WARFARE: "featureWarfare"
  }),
  SMARTPHONE_THEME: "smartphoneTheme",
  SMARTPHONE_HIDE_SIDEBAR: "smartphoneHideSidebar",
  SMARTPHONE_PLAYER_SHOW_SIDEBAR: "smartphonePlayerShowSidebar",
  SMARTPHONE_DISABLED_APPS: "smartphoneDisabledApps",
  DDB_CAMPAIGN_ID: "ddbCampaignId",
  DDB_USER_ID: "ddbUserId",
  DDB_COBALT_TOKEN: "ddbCobaltToken",
  DDB_COBALT_COOKIE: "ddbCobaltCookie",
  DDB_PROXY_URL: "ddbProxyUrl",
  DDB_AUTO_DAMAGE: "ddbAutoDamage",
  DDB_REQUIRE_DDB_IMPORTER: "ddbRequireDdbImporter"
});
