// Load .env (gitignored) if present. Values are never logged.
export function loadDotEnv(file = '.env') {
  try {
    process.loadEnvFile(file);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
