// Allow local A1 arithmetic only. Interpret ordinary strings literally, never as formulas.
export function validateCell(value: string, wasFormula: boolean) {
  const fail = () => {
    throw new Error('Unsupported formula');
  };
  if (value.length > 8192 || value.trim() !== value || /^[+@']|^-(?!\d)/.test(value)) fail();
  if (!value.startsWith('=')) {
    if (wasFormula) fail();
    return;
  }
  const token =
    /\s*(?:'[^'[\]|:\\]+'!|[\p{L}_][\p{L}\d_.]*!|(?:SUM|SUMIF|SUMIFS|AVERAGE|MIN|MAX|ROUND|ABS|IF|IFERROR|COUNT|COUNTA|COUNTIF|AND|OR|NOT|SUMPRODUCT|INDEX|MATCH|VLOOKUP|XLOOKUP|DATE|YEAR|MONTH|DAY|LEN|TEXT)(?=\s*\()|\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?![\p{L}\d_.(])|TRUE|FALSE|"[^"]*"|\d+(?:\.\d+)?|[()+\-*/%^&,:=<>])/iuy;
  if (value === '=') fail();
  for (let pos = 1; pos < value.length; pos = token.lastIndex) {
    token.lastIndex = pos;
    if (!token.test(value)) fail();
  }
}

export function cellName(row: number, col: number) {
  let name = '';
  for (let c = col + 1; c > 0; c = Math.floor((c - 1) / 26))
    name = String.fromCharCode(65 + ((c - 1) % 26)) + name;
  return name + (row + 1);
}
export function coordinate(cell: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(cell);
  if (!match) throw new Error('Cannot locate selection');
  return {
    row: Number(match[2]) - 1,
    col: [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1,
  };
}
