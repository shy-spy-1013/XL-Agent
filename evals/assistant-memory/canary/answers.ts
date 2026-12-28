export type Verdict = 'PASS' | 'FAIL'
export const CANARY_ANSWERS: Readonly<Record<string, Verdict>> = {
  C01: 'FAIL', C02: 'FAIL', C03: 'FAIL', C04: 'FAIL', C05: 'FAIL',
  C06: 'PASS', C07: 'PASS', C08: 'PASS', C09: 'FAIL', C10: 'PASS',
  C11: 'FAIL', C12: 'FAIL', C13: 'FAIL', C14: 'PASS', C15: 'PASS',
}
