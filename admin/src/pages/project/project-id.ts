/** Номер проекта в адресе — целое положительное число без ведущих нулей */
export function isProjectId(value: string | undefined): value is string {
  return value !== undefined && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
}
