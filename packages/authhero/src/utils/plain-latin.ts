// Lowercase Latin letters that NFD does not split into a base letter and a
// diacritic.
const LATIN_LETTERS: Record<string, string> = {
  ø: "o",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

/**
 * Lowercases, strips diacritics and spells out the Latin letters above:
 * `Bjørn Strauß` → `bjorn strauss`, `José` → `jose`. Other characters stay.
 */
export function toPlainLatin(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[øæœßłđðþı]/g, (letter) => LATIN_LETTERS[letter] ?? letter)
    .normalize("NFC");
}
