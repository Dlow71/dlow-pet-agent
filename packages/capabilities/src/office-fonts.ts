// Only the generator chooses installed face names. Previews use CSS fallbacks.
export function officeFont(cjk: boolean, serif = false) {
  if (!cjk) return serif ? 'Georgia' : 'Arial';
  if (process.platform === 'darwin') return serif ? '宋体-简' : 'Hiragino Sans GB';
  if (process.platform === 'win32') return serif ? 'SimSun' : 'Microsoft YaHei';
  return serif ? 'Noto Serif CJK SC' : 'Noto Sans CJK SC';
}

export const hasHan = (text: string) => /[\u3400-\u9fff\uf900-\ufaff]/u.test(text);
