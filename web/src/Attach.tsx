import { useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { api, errText } from "./api.ts";
import { Icon } from "./icons.tsx";

const MAX = 5 * 1024 * 1024, PER_MESSAGE = 10;
const failText = (e: unknown) => {
  const s = (e as { status?: number }).status;
  return s === 415 ? "텍스트 파일만 첨부할 수 있습니다" : s === 413 ? "첨부 한도를 넘었습니다 (파일당 5 MiB, 세션당 20개·50 MiB)" : errText(e);
};
const base64 = (f: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => { const u = String(r.result); res(u.slice(u.indexOf(",") + 1)); };
  r.onerror = () => rej(r.error);
  r.readAsDataURL(f);
});

// Paperclip button: uploads each picked file at once and keeps the names the server gave back; Chat sends them with the next message.
export function AttachButton({ base, files, setFiles, setUploading, disabled, onError }: {
  base: string; files: string[]; setFiles: Dispatch<SetStateAction<string[]>>; setUploading: Dispatch<SetStateAction<number>>; disabled: boolean; onError: (m: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pick = async (list: File[]) => {
    let room = PER_MESSAGE - files.length;
    for (const f of list) {
      if (room <= 0) { onError(`한 메시지에 ${PER_MESSAGE}개까지 첨부할 수 있습니다`); break; }
      if (f.size > MAX) { onError(`${f.name}: 5 MiB를 넘는 파일은 첨부할 수 없습니다`); continue; }
      room--;
      setUploading((n) => n + 1);
      try {
        const r = await api<{ name: string }>(`${base}/files`, { method: "POST", body: { name: f.name, content: await base64(f) } });
        setFiles((l) => (l.includes(r.name) ? l : [...l, r.name]));
      } catch (e) { onError(`${f.name}: ${failText(e)}`); room++; }
      setUploading((n) => n - 1);
    }
  };
  return (
    <>
      <input ref={input} type="file" multiple hidden onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ""; void pick(l); }} />
      <button type="button" className="icon" title="파일 첨부 (텍스트, 5 MiB까지)" aria-label="파일 첨부" disabled={disabled} onClick={() => input.current?.click()}><Icon name="clip" /></button>
    </>
  );
}

export function AttachChips({ files, setFiles, uploading }: { files: string[]; setFiles: Dispatch<SetStateAction<string[]>>; uploading: number }) {
  if (!files.length && !uploading) return null;
  return (
    <ul className="attach-chips" aria-label="첨부 파일">
      {files.map((n) => (
        <li key={n} className="badge">{n}<button type="button" className="sm" aria-label={`${n} 첨부 빼기`} title="빼기" onClick={() => setFiles((l) => l.filter((x) => x !== n))}>×</button></li>
      ))}
      {uploading > 0 && <li className="badge" role="status">올리는 중…</li>}
    </ul>
  );
}
