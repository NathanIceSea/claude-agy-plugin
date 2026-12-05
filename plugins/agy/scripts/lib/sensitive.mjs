// Secret files are recognized by name for review material and the session policy.
export const DEFAULT_PATTERNS = [
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa*", "id_ecdsa*", "id_ed25519*",
];
/** Names that look like secrets but are meant to be shared. */
export const DEFAULT_EXCLUDES = [
  ".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults", "*.pub",
];
/** Files inside these directories are secret, regardless of their names. */
export const SECRET_DIR_NAMES = ["secrets", ".secrets", "credentials", ".credentials"];

function globToRegExp(pattern) {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "i");
}

const names = DEFAULT_PATTERNS.map(globToRegExp);
const exceptions = DEFAULT_EXCLUDES.map(globToRegExp);

/** True when the file name or any enclosing directory matches a secret pattern. */
export function isSecretPath(path) {
  const parts = path.toLowerCase().split(/[\\/]/);
  const file = parts.pop();
  return parts.some((dir) => SECRET_DIR_NAMES.includes(dir)) ||
    (names.some((pattern) => pattern.test(file)) && !exceptions.some((pattern) => pattern.test(file)));
}

export function patternsText() {
  const dirs = SECRET_DIR_NAMES.map((dir) => dir + "/");
  return [...DEFAULT_PATTERNS, ...dirs].join(", ") + "; filename exceptions: " + DEFAULT_EXCLUDES.join(", ");
}
