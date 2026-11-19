export const MAX = 5 * 1024 * 1024, PER_MESSAGE = 10;

// Pre-check before uploading: `have` files are already attached or uploading. Returns what may go up and the messages for the rest.
export function takeFiles<T extends { name: string; size: number }>(list: T[], have: number): { ok: T[]; errors: string[] } {
  const ok: T[] = [], errors: string[] = [];
  for (const f of list) {
    if (have + ok.length >= PER_MESSAGE) { errors.push(`한 메시지에 ${PER_MESSAGE}개까지 첨부할 수 있습니다`); break; }
    if (f.size > MAX) { errors.push(`${f.name}: 5 MiB를 넘는 파일은 첨부할 수 없습니다`); continue; }
    ok.push(f);
  }
  return { ok, errors };
}
