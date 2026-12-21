/**
 * Virtual camera filter status and installer bridge.
 *
 * The DirectShow filter is the OBS Virtual Camera module built from the source
 * in virtualcam/obs-studio. Installing copies the DLLs to Program Files and
 * registers them in HKLM (Administrator rights); vcam-admin.ps1 reports
 * clearly when those rights are missing and can show a UAC prompt with
 * -Elevate. This module only talks to that script; it never writes to HKLM.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { VcamStatus } from '../contracts.js';

export type { VcamStatus };

export const VCAM_CLSID = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}';

export function vcamSetupPath(root: string): string {
  return path.join(root, 'virtualcam', 'bin', 'camera-fx-vcam-setup.exe');
}

export function vcamWriterPath(root: string): string {
  return path.join(root, 'virtualcam', 'bin', 'camera-fx-vcam-writer.exe');
}

function runProcess(
  file: string,
  args: string[],
  timeoutMs?: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | null = null;
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
        reject(new Error(`Command timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
      timer.unref?.();
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function failedStatus(error: string, admin?: boolean): VcamStatus {
  return {
    supported: false,
    installed: false,
    complete: false,
    dll64: null,
    dll32: null,
    dll64Exists: false,
    dll32Exists: false,
    directShow64: false,
    directShow32: false,
    target: path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'SideTone Camera FX', 'virtualcam'),
    ...(admin !== undefined ? { admin } : {}),
    error,
  };
}

/** Reads the real HKLM registration status through camera-fx-vcam-setup.exe status --json. */
export async function getVcamStatus(root: string): Promise<VcamStatus> {
  if (process.platform !== 'win32') return failedStatus('The virtual camera filter is Windows-only.');
  const setup = vcamSetupPath(root);
  if (!fs.existsSync(setup)) return failedStatus('The virtual camera setup helper is missing from this package.');
  try {
    const result = await runProcess(setup, ['status', '--json'], 15000);
    if (result.code !== 0) {
      return failedStatus((result.stderr || result.stdout || 'Could not read virtual camera status.').trim());
    }
    const text = result.stdout.replace(/^\uFEFF/, '').trim();
    const line = text.split(/\r?\n/).filter(Boolean).pop() ?? '';
    const raw = JSON.parse(line) as Record<string, unknown>;
    return {
      supported: true,
      installed: raw.installed === true,
      complete: raw.complete === true,
      dll64: typeof raw.dll64 === 'string' && raw.dll64 ? raw.dll64 : null,
      dll32: typeof raw.dll32 === 'string' && raw.dll32 ? raw.dll32 : null,
      dll64Exists: raw.dll64Exists === true,
      dll32Exists: raw.dll32Exists === true,
      directShow64: raw.directShow64 === true,
      directShow32: raw.directShow32 === true,
      target: typeof raw.target === 'string' ? raw.target : '',
      admin: raw.admin === true,
    };
  } catch (error) {
    return failedStatus(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Runs install or uninstall with a UAC prompt (--elevate). Throws with the
 * helper's clear message when the user declines or registration fails.
 */
export async function runVcamAction(root: string, action: 'install' | 'uninstall'): Promise<void> {
  if (process.platform !== 'win32') throw new Error('The virtual camera filter is Windows-only.');
  const setup = vcamSetupPath(root);
  if (!fs.existsSync(setup)) throw new Error('The virtual camera setup helper is missing from this package.');
  const result = await runProcess(setup, [action, '--elevate']);
  if (result.code !== 0) {
    const detail = [result.stderr, result.stdout]
      .join('\n')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join(' ');
    throw new Error(
      detail ||
        (result.code === 5
          ? 'Administrator rights are required to register the virtual camera filter.'
          : `Virtual camera ${action} failed with exit code ${result.code}.`),
    );
  }
}
