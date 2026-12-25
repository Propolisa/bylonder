// Playwright's key combinations ("Shift+A", "NumpadDecimal") as Blender's events: { type, modifiers, text: what the key
// types, which numeric input and text editors read }.
const NAMED = { Tab: "TAB", Enter: "RET", Escape: "ESC", Delete: "DEL", Backspace: "BACK_SPACE", Space: "SPACE", " ": "SPACE", "\n": "RET", Home: "HOME",
  ArrowUp: "UP_ARROW", ArrowDown: "DOWN_ARROW", ArrowLeft: "LEFT_ARROW", ArrowRight: "RIGHT_ARROW", NumpadDecimal: "NUMPAD_PERIOD",
  "-": "MINUS", ".": "PERIOD", "0": "ZERO", "1": "ONE", "2": "TWO", "3": "THREE", "4": "FOUR", "5": "FIVE", "6": "SIX",
  "7": "SEVEN", "8": "EIGHT", "9": "NINE" };
const MODIFIERS = { Shift: "shift", Control: "ctrl", Alt: "alt" };

export function blenderKey(combo) {
  const parts = combo.length > 1 ? combo.split("+") : [combo], key = parts.pop();
  const type = NAMED[key] ?? (/^Numpad\d$/.test(key) ? `NUMPAD_${key.slice(6)}` : /^(F\d+|[a-z])$/i.test(key) ? key.toUpperCase() : "PERIOD");
  return { type, modifiers: parts.map((m) => MODIFIERS[m]), text: key.length === 1 && key !== "\n" && !parts.length ? key : "" };
}
// A text as the keys that type it.
export const blenderText = (text) => [...text].map((letter) => ({ ...blenderKey(letter), modifiers: [] }));
