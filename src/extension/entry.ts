/**
 * SideTone Camera FX extension entry (`main.mjs` after bundling).
 *
 * Real Sidetone contract:
 *   export async function onEnable(context)
 *   export async function onDisable()
 *   export function onSignal(signal, context)
 *   export function onPanelMessage(message, context)
 *
 * The older `activate(context)` export stays for the local shell simulation,
 * panel preview and companion tests. SideTone itself only uses the four
 * functions above.
 */
import type { ExtensionActivation, SidetoneShellContext } from '../contracts.js';
import {
  onDisable as disableContractExtension,
  onEnable as enableContractExtension,
  onPanelMessage as panelContractExtension,
  onSignal as signalContractExtension,
} from './contract-host.js';
import { activateCameraFxExtension } from './runtime.js';

export const onEnable = enableContractExtension;
export const onDisable = disableContractExtension;
export const onSignal = signalContractExtension;
export const onPanelMessage = panelContractExtension;

export async function activate(context: SidetoneShellContext): Promise<ExtensionActivation> {
  return activateCameraFxExtension(context);
}

export default { onEnable, onDisable, onSignal, onPanelMessage, activate };
