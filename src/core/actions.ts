/**
 * The 16 camera actions, in the order of the plan.
 *
 * Every visual is original procedural art. No copyrighted memes, anime frames
 * or sounds are shipped; the user binds their own SideTone sound to an action.
 */
import type { ActionId, ActionSpec, Binding, CameraFxConfig } from '../contracts.js';

export const ACTIONS: ActionSpec[] = [
  {
    id: 'flashbang',
    number: 1,
    name: 'Flashbang',
    short: 'Flashbang',
    description:
      'An original alpha explosion, then a bounded white flash. Opt-in with a photosensitivity warning.',
    durationMs: 800,
    cooldownMs: 1200,
    optIn: true,
    defaultEnabled: false,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'flash',
    flashMaxOpacity: 0.65,
    flashPulses: 2,
    soundHint: 'Flashbang bang',
  },
  {
    id: 'element-of-surprise',
    number: 2,
    name: 'ELEMENT OF SURPRISE',
    short: 'Surprise',
    description: 'A comic shock burst and a big text stamp over the live camera, with a short shake.',
    durationMs: 1500,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'overlay',
    soundHint: 'Surprise scream or impact',
  },
  {
    id: 'naruto-disappear',
    number: 3,
    name: 'Naruto Disappear',
    short: 'Disappear',
    description:
      'Freeze, smoke puff, empty room via the clean plate, then the live camera returns. Without a clean plate only a small smoke puff is drawn.',
    durationMs: 2000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: true,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'cleanplate',
    soundHint: 'Ninja whoosh and smoke pop',
  },
  {
    id: 'wood-log',
    number: 4,
    name: 'Wood Log Substitution Jutsu',
    short: 'Wood Log',
    description:
      'A smoke puff, an original wood log on the clean plate where the person stood, then smoke and the camera returns.',
    durationMs: 2500,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: true,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'cleanplate',
    soundHint: 'Wood knock and smoke poof',
  },
  {
    id: 'instant-transmission',
    number: 5,
    name: 'Dragon Ball Instant Transmission',
    short: 'Instant Transmission',
    description:
      'An original two-finger gesture and aura appear, then the clean plate hides the person for 2 to 8 seconds before they pop back.',
    durationMs: 10000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: true,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'cleanplate',
    soundHint: 'Aura charge, ting and whoosh',
  },
  {
    id: 'emergency-meeting',
    number: 6,
    name: 'Emergency Meeting',
    short: 'Emergency Meeting',
    description: 'A freeze frame, a red pulsing rim and a big original emergency banner with a bean icon.',
    durationMs: 3500,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'freeze',
    soundHint: 'Two-tone alarm and airhorn',
  },
  {
    id: 'za-warudo',
    number: 7,
    name: 'ZA WARUDO (Time Stop)',
    short: 'Time Stop',
    description: 'A sepia freeze frame with an original gold clock and scanline overlay for five seconds.',
    durationMs: 5000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'freeze',
    soundHint: 'Deep gong and bass hit',
  },
  {
    id: 'you-died',
    number: 8,
    name: 'YOU DIED',
    short: 'YOU DIED',
    description: 'A desaturated freeze with a dark vignette and a big original YOU DIED title.',
    durationMs: 3000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'freeze',
    soundHint: 'Somber gong or sting',
  },
  {
    id: 'fake-bsod',
    number: 9,
    name: 'Fake Blue Screen (BSOD)',
    short: 'Fake BSOD',
    description: 'A full-frame fake blue screen with a sad face and a fake progress bar. It never touches the real system.',
    durationMs: 3000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'overlay',
    soundHint: 'Error chord',
  },
  {
    id: 'rage-quit',
    number: 10,
    name: 'Rage Quit / Table Flip',
    short: 'Rage Quit',
    description: 'The frame shakes, a red comic burst appears and an original controller flies across the screen.',
    durationMs: 2000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'overlay',
    soundHint: 'Smash or boom',
  },
  {
    id: 'anime-power-up',
    number: 11,
    name: 'Anime Power-Up (Speed Lines)',
    short: 'Power-Up',
    description: 'Black-and-white speed lines rush inward around a colored aura with a short zoom pulse.',
    durationMs: 2500,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'overlay',
    soundHint: 'Rising charge and aura burst',
  },
  {
    id: 'buffering',
    number: 12,
    name: 'Buffering / Lag Spike',
    short: 'Buffering',
    description: 'A pixelated freeze frame with a spinner and a fake "Buffering... 99%" label.',
    durationMs: 2500,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'freeze',
    soundHint: 'Dial-up or glitch clicks',
  },
  {
    id: 'censored',
    number: 13,
    name: 'Censored!',
    short: 'Censored',
    description: 'A mosaic patch over a configurable box, a black bar and a CENSORED stamp.',
    durationMs: 1800,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'overlay',
    soundHint: 'Bleep and stamp thud',
  },
  {
    id: 'shock-punch-in',
    number: 14,
    name: 'Shock Punch-In',
    short: 'Shock Punch-In',
    description: 'The last frame punches in at 1.35x with a white border, a comic exclamation burst and a quick snap back.',
    durationMs: 1200,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: true,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'freeze',
    soundHint: 'Record scratch and gasp',
  },
  {
    id: 'boss-intro',
    number: 15,
    name: 'Boss Intro',
    short: 'Boss Intro',
    description: 'Letterbox bars, a BOSS name card and a fake health bar draining over three seconds.',
    durationMs: 3000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'ignore',
    actionClass: 'overlay',
    soundHint: 'Short boss fanfare',
  },
  {
    id: 'togi-sunflower',
    number: 16,
    name: 'Togi Sunflower',
    short: 'Togi Sunflower',
    description:
      'Two original placeholder characters, one in a red-and-black mask hood and one smiling up at the sky, fade into a sunflower. Use your own clip and a free sound.',
    durationMs: 3000,
    cooldownMs: 0,
    optIn: false,
    defaultEnabled: true,
    needsCleanPlate: false,
    needsScreenshot: false,
    needsSound: true,
    busyPolicy: 'restart',
    actionClass: 'overlay',
    soundHint: 'Your own Togi clip or a free sound',
  },
];

/**
 * Custom Effect is a 17th choice on top of the 16 built-in actions. It is not
 * in ACTIONS (the gallery/plan list stays at 16); presets supply its visuals.
 */
export const CUSTOM_ACTION: ActionSpec = {
  id: 'custom',
  number: 17,
  name: 'Custom Effect',
  short: 'Custom effect',
  description: 'Your own effect preset from the Camera FX panel: text, colours, background or chroma green, duration and timing.',
  durationMs: 2200,
  cooldownMs: 0,
  optIn: false,
  defaultEnabled: true,
  needsCleanPlate: false,
  needsScreenshot: false,
  needsSound: true,
  busyPolicy: 'restart',
  actionClass: 'overlay',
  soundHint: 'Any sound you bind in SideTone',
};

export const ACTION_IDS: ActionId[] = ACTIONS.map((action) => action.id);

export const CHOICE_ACTION_IDS: ActionId[] = [...ACTION_IDS, CUSTOM_ACTION.id];

const BY_ID = new Map<string, ActionSpec>([
  ...ACTIONS.map((action): [string, ActionSpec] => [action.id, action]),
  [CUSTOM_ACTION.id, CUSTOM_ACTION],
]);

export function isActionId(value: unknown): value is ActionId {
  return typeof value === 'string' && BY_ID.has(value);
}

export function actionById(id: string): ActionSpec | undefined {
  return typeof id === 'string' ? BY_ID.get(id) : undefined;
}

/** Whether an action is on. Opt-in actions (flashbang) need an explicit true. */
export function actionEnabled(config: CameraFxConfig, action: ActionSpec): boolean {
  const override = config.actionSettings[action.id]?.enabled;
  if (typeof override === 'boolean') return override;
  return action.defaultEnabled;
}

/** The first binding for a SideTone sound wins. */
export function bindingForSound(config: CameraFxConfig, soundId: string): Binding | null {
  if (typeof soundId !== 'string' || !soundId) return null;
  const found = config.bindings.find((binding) => binding.soundId === soundId);
  if (!found) return null;
  return { soundId: found.soundId, actionId: found.actionId, ...(found.preset ? { preset: found.preset } : {}) };
}
