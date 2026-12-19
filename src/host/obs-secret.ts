/**
 * Encrypted storage for the OBS WebSocket password.
 *
 * Uses Electron safeStorage (DPAPI on Windows, Keychain on macOS, libsecret on
 * Linux) and writes only ciphertext to camera-fx-obs.bin in the SideTone data
 * folder. If the OS store is unavailable the password stays in memory for this
 * session only; it is never written in plaintext and never logged.
 */
import { safeStorage } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

export type ObsPasswordStorage = 'safeStorage' | 'session-only';

const FILE_NAME = 'camera-fx-obs.bin';
let sessionPassword = '';

function secretFile(dataDir: string): string {
  return path.join(dataDir, FILE_NAME);
}

/** Whether new passwords can be stored encrypted on this machine. */
export function obsPasswordStorageMode(): ObsPasswordStorage {
  try {
    return safeStorage.isEncryptionAvailable() ? 'safeStorage' : 'session-only';
  } catch {
    return 'session-only';
  }
}

/** True when a password is held in memory or as an encrypted file. */
export function hasObsPassword(dataDir: string): boolean {
  if (sessionPassword.length > 0) return true;
  if (obsPasswordStorageMode() !== 'safeStorage') return false;
  try {
    const stat = fs.statSync(secretFile(dataDir));
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Load the password for this session. Returns '' when there is none or when
 * the encrypted file cannot be decrypted (for example after a Windows profile
 * reset). A broken file is ignored, never treated as a plaintext password.
 */
export function loadObsPassword(dataDir: string): string {
  if (sessionPassword.length > 0) return sessionPassword;
  if (obsPasswordStorageMode() !== 'safeStorage') return '';
  try {
    const encrypted = fs.readFileSync(secretFile(dataDir));
    if (encrypted.length === 0) return '';
    const decrypted = safeStorage.decryptString(encrypted);
    sessionPassword = decrypted;
    return decrypted;
  } catch {
    return '';
  }
}

/**
 * Save a password. With safeStorage available it is encrypted and written
 * atomically with owner-only permissions; otherwise it is kept for this
 * session and the returned mode is 'session-only'.
 */
export function saveObsPassword(dataDir: string, password: string): ObsPasswordStorage {
  sessionPassword = password;
  const mode = obsPasswordStorageMode();
  if (mode !== 'safeStorage' || password.length === 0) {
    try {
      fs.rmSync(secretFile(dataDir), { force: true });
    } catch {
      /* nothing to remove */
    }
    return mode;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const encrypted = safeStorage.encryptString(password);
  const target = secretFile(dataDir);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, encrypted, { mode: 0o600 });
  fs.renameSync(temp, target);
  return mode;
}

/** Forget the password in memory and remove the encrypted file. */
export function clearObsPassword(dataDir: string): void {
  sessionPassword = '';
  try {
    fs.rmSync(secretFile(dataDir), { force: true });
  } catch {
    /* already gone */
  }
}
