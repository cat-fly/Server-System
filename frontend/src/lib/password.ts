const LETTERS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
export const PASSWORD_SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?/|~';

/** Mirrors the backend policy: length + digit + letter + special symbol. */
export function passwordProblem(password: string, minimum: number): string | null {
  if (password.length < minimum) return `密码至少需要 ${minimum} 个字符`;
  if (new TextEncoder().encode(password).length > 72) return '密码过长（最多 72 字节）';
  if (!/[0-9]/.test(password)) return '密码必须包含数字';
  if (!/[A-Za-z]/.test(password)) return '密码必须包含英文字母';
  if (![...PASSWORD_SYMBOLS].some((symbol) => password.includes(symbol))) {
    return '密码必须包含特殊符号（如 !@#$%^&*）';
  }
  return null;
}

function randomInt(max: number): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return buffer[0] % max;
  }
  return Math.floor(Math.random() * max);
}

function pick(source: string): string {
  return source[randomInt(source.length)];
}

/** Random password that always satisfies the strong-password policy. */
export function generatePassword(length = 14): string {
  const size = Math.max(10, Math.min(64, length));
  const chars = [pick(LETTERS), pick(DIGITS), pick(PASSWORD_SYMBOLS)];
  const pool = LETTERS + DIGITS + PASSWORD_SYMBOLS;
  while (chars.length < size) chars.push(pick(pool));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}