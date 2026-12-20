/**
 * SideTone Camera FX extension entry (`main.mjs` after bundling).
 *
 * Real Sidetone contract (`extensions-infrastructure` branch):
 *   export async function onEnable(context)   // { id, version, directory, settings }
 *   export async function onDisable()
 *   export function onSignal(signal, { choice })
 *
 * The older `activate(context)` export stays for the local shell simulation,
 * panel preview and companion tests. SideTone itself only uses the three
 * functions above.
 */
import type { ExtensionActivation, SidetoneShellContext } from '../contracts.js';
import {
  onDisable as disableContractExtension,
  onEnable as enableContractExtension,
  onSignal as signalContractExtension,
} from './contract-host.js';
import { activateCameraFxExtension } from './runtime.js';

export const onEnable = enableContractExtension;
export const onDisable = disableContractExtension;
export const onSignal = signalContractExtension;

export async function activate(context: SidetoneShellContext): Promise<ExtensionActivation> {
  return activateCameraFxExtension(context);
}

export default { onEnable, onDisable, onSignal, activate };
