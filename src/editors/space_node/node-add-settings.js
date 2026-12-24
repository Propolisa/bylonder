// A Python literal as node.add_node's settings hold them ('RGBA', 0.5, (1.0, 1.0, 1.0)).
const literal = (text) => {
  const value = String(text).trim();
  if (/^'.*'$|^".*"$/.test(value)) return value.slice(1, -1);
  if (value.startsWith('(')) return value.slice(1, -1).split(',').filter((v) => v.trim()).map(Number);
  return value === 'True' ? true : value === 'False' ? false : Number(value);
};
export const addSettings = (list = []) => Object.fromEntries(list.map((s) => [s.name, literal(s.value)]));
