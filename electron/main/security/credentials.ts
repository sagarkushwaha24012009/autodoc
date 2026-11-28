import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

interface StoredSecretEntry {
  encryptedBase64?: string;
  aesFallbackBase64?: string;
  updatedAt: string;
}

type SecretMap = Record<string, StoredSecretEntry>;

interface SafeStorageLike {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export class CredentialStore {
  private readonly filePath: string;
  private readonly safeStorage: SafeStorageLike | null;
  private readonly machineFallbackKey: Buffer;

  constructor(userDataDir: string, safeStorageApi?: SafeStorageLike | null) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, 'credentials.enc.json');
    this.safeStorage = safeStorageApi ?? null;
    const machineSalt = `${process.env.COMPUTERNAME ?? 'win'}:${userDataDir}:autodoc-dpapi-fallback`;
    this.machineFallbackKey = crypto.createHash('sha256').update(machineSalt).digest();
  }

  private readAll(): SecretMap {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeAll(map: SecretMap): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private encryptAesGcm(plainText: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.machineFallbackKey, iv);
    const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]).toString('base64');
  }

  private decryptAesGcm(payloadBase64: string): string {
    const raw = Buffer.from(payloadBase64, 'base64');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.machineFallbackKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  public isOsProtected(): boolean {
    return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
  }

  public setSecret(key: string, value: string): void {
    const map = this.readAll();
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      const buf = this.safeStorage.encryptString(value);
      map[key] = {
        encryptedBase64: buf.toString('base64'),
        updatedAt: new Date().toISOString(),
      };
    } else {
      map[key] = {
        aesFallbackBase64: this.encryptAesGcm(value),
        updatedAt: new Date().toISOString(),
      };
    }
    this.writeAll(map);
  }

  public getSecret(key: string): string | null {
    const map = this.readAll();
    const entry = map[key];
    if (!entry) return null;
    try {
      if (entry.encryptedBase64 && this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        return this.safeStorage.decryptString(Buffer.from(entry.encryptedBase64, 'base64'));
      }
      if (entry.aesFallbackBase64) {
        return this.decryptAesGcm(entry.aesFallbackBase64);
      }
      return null;
    } catch {
      return null;
    }
  }

  public deleteSecret(key: string): void {
    const map = this.readAll();
    if (key in map) {
      delete map[key];
      this.writeAll(map);
    }
  }

  public hasSecret(key: string): boolean {
    return this.getSecret(key) !== null;
  }
}
