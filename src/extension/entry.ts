/**
 * SideTone Camera FX extension entry (`main.mjs` after bundling).
 *
 * Assumed shell API (see docs/SHELL-CONTRACT.md): the shell imports this file
 * as an ES module and calls `activate(context)` with a SidetoneShellContext.
 * The returned object deactivates the extension on toggle-off.
 */
import type { ExtensionActivation, SidetoneShellContext } from '../contracts.js';
import { activateCameraFxExtension } from './runtime.js';

export async function activate(context: SidetoneShellContext): Promise<ExtensionActivation> {
  return activateCameraFxExtension(context);
}

export default { activate };
