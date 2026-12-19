/**
 * Local test extension for the SideTone Addons extension contract.
 * Plain ESM, no build step. It records sound.play events, reports status and
 * supports the same test-trigger path as a real trigger.
 */
export async function activate(context) {
  const log = [];
  let status = { state: 'off', code: 'OK', message: 'Off.' };
  let active = false;
  let unsubscribe = null;

  const report = (next) => {
    status = next;
    context.reportStatus?.({ ...next });
    return next;
  };
  const record = (entry) => {
    log.push(entry);
    if (log.length > 50) log.shift();
    context.log?.({ ...entry });
  };

  const hasPermission = async (name) => {
    try {
      return (await context.permissions?.has?.(name)) === true;
    } catch {
      return false;
    }
  };

  const handleSound = async (event, test = false) => {
    const at = Date.now();
    const soundId = event && typeof event.soundId === 'string' ? event.soundId : '';
    if (!active) {
      return { accepted: false, reason: 'disabled', message: 'Extension is off.' };
    }
    if (!soundId) {
      record({ at, result: 'error', message: 'sound.play without soundId.' });
      return { accepted: false, reason: 'unknown', message: 'sound.play without soundId.' };
    }
    record({
      at,
      result: test ? 'test' : 'started',
      soundId,
      soundName: typeof event.name === 'string' ? event.name : undefined,
      source: typeof event.source === 'string' ? event.source : undefined,
      message: `echo ${soundId}`,
      triggerAt: typeof event.timestamp === 'number' ? event.timestamp : at,
    });
    return { accepted: true, message: `Echo ${soundId}.` };
  };

  const obsOk = await hasPermission('obs');
  const overlayOk = await hasPermission('local-overlay');
  if (!obsOk || !overlayOk) {
    record({ at: Date.now(), result: 'error', message: 'Permission refused.' });
    report({
      state: 'needs_setup',
      code: 'PERMISSION_DENIED',
      message: 'Permission refused for the test extension.',
      recoverable: true,
      detail: { permissions: { obs: obsOk, 'local-overlay': overlayOk } },
    });
  } else {
    active = true;
    subscribe();
    report({ state: 'ready', code: 'OK', message: 'Test echo is ready.', recoverable: true });
  }

  function subscribe() {
    if (unsubscribe) return;
    unsubscribe = context.events.on('sound.play', (event) => {
      void handleSound(event, false);
    });
  }

  const activation = {
    async deactivate() {
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          /* ignore */
        }
        unsubscribe = null;
      }
      active = false;
      report({ state: 'off', code: 'OK', message: 'Off.' });
    },
    getStatus() {
      return { ...status };
    },
    getLog() {
      return log.map((entry) => ({ ...entry }));
    },
    async testTrigger(input) {
      const event = {
        type: 'sound.play',
        soundId: input?.soundId ?? 'test-event',
        name: 'Test event',
        tags: [],
        volume: 0.5,
        source: 'ui',
        timestamp: Date.now(),
      };
      return handleSound(event, true);
    },
  };

  const disableUnsub = context.lifecycle?.onDisable?.(() => {
    void activation.deactivate();
  });
  if (typeof disableUnsub === 'function') {
    const original = activation.deactivate;
    activation.deactivate = async () => {
      disableUnsub();
      await original();
    };
  }

  return activation;
}

export default { activate };
