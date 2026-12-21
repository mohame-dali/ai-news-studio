import fs from 'node:fs';
import path from 'node:path';

let envLoaded = false;

/**
 * Loads `.env.local` then `.env` from `cwd` into `process.env` without
 * overwriting variables already present in `process.env`.
 */
export function loadEnvFiles(cwd = process.cwd(), force = false): Record<string, string> {
  if (!force && process.env.STUDIO_SKIP_DOTENV === '1') {
    return {};
  }
  if (envLoaded && !force) {
    return {};
  }

  const loaded: Record<string, string> = {};
  const candidates = [
    path.resolve(cwd, '.env.local'),
    path.resolve(cwd, '.env'),
  ];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf-8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const cleanLine = trimmed.startsWith('export ')
          ? trimmed.slice('export '.length).trim()
          : trimmed;
        const eqIdx = cleanLine.indexOf('=');
        if (eqIdx <= 0) continue;

        const key = cleanLine.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

        let value = cleanLine.slice(eqIdx + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          const quote = value[0];
          value = value.slice(1, -1);
          if (quote === '"') {
            value = value
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, '\r')
              .replace(/\\t/g, '\t')
              .replace(/\\"/g, '"');
          }
        } else {
          const commentIdx = value.indexOf(' #');
          if (commentIdx !== -1) {
            value = value.slice(0, commentIdx).trim();
          }
        }

        if (process.env[key] === undefined && loaded[key] === undefined) {
          process.env[key] = value;
          loaded[key] = value;
        }
      }
    } catch {
      // Ignore unreadable env files
    }
  }

  envLoaded = true;
  return loaded;
}
