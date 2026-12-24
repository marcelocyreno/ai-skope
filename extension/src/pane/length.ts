/**
 * How long an answer should be, named by what comes back. It used to be five
 * numbered steps, three of them shades of "concise", with a bare 4 on the
 * button that meant nothing without the scale in mind.
 *
 * The values are still the server's 1 to 5 (concisenessLine in chat/packer.go
 * holds the instruction behind each); 2 is no longer offered, see storage.ts.
 */
import { CONCISENESS_NORMAL, type Conciseness } from "@/stores/storage";

export interface LengthStop {
  value: Conciseness;
  label: string;
  /** What to expect, in the menu's second line. */
  gives: string;
}

/** Auto sends no instruction at all, so the control can be ignored entirely. */
const AUTO: LengthStop = { value: CONCISENESS_NORMAL, label: "Auto", gives: "The model decides" };

export const LENGTH_STOPS: LengthStop[] = [
  AUTO,
  { value: 1, label: "Brief", gives: "One sentence, just the answer" },
  { value: 3, label: "Short", gives: "A paragraph or a few bullets" },
  { value: 5, label: "Detailed", gives: "Reasoning, caveats and examples" },
];

export function lengthStop(value: number): LengthStop {
  return LENGTH_STOPS.find((s) => s.value === value) ?? AUTO;
}
