/** Four wires as in "4x150", or five if one of them is for protection. A screen as in "4x95/50" is for that too. */
const EQUAL = /(?<![\d.,])[45]\s*[x×*]\s*\d/i;
/** Three phases and a neutral of its own size, as in "3x95/50", "3x95 SM/50", "3x70+54.6" or "3x95 mm² + 1x50 mm²". */
const OWN_SIZE =
  /(?<![\d.,])3\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(?:mm[²2])?\s*[a-z]{0,2}\s*(?:mm[²2])?\s*[/+]\s*(?:[12]\s*[x×*]\s*)?(\d+(?:[.,]\d+)?)/i;

/**
 * What the name of a low-voltage cable says about its neutral: the cross-section in percent of that of a phase. Undefined if it
 * says nothing, or something that no neutral has. The second number can also be a thin screen or a voltage.
 */
export function neutralPercentIn(name: string): number | undefined {
  if (EQUAL.test(name)) return 100;
  const [phase, neutral] = (OWN_SIZE.exec(name) ?? []).slice(1).map((size) => Number(size.replace(",", ".")));
  const percent = Math.round((100 * neutral) / phase);
  return percent >= 25 && percent <= 400 ? percent : undefined;
}
