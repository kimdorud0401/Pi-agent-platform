export const Confirm = ({ text, yes, no }: { text: string; yes: () => void; no: () => void }) =>
  <span className="confirm">{text} <button type="button" className="danger sm" onClick={yes}>예</button><button type="button" className="sm" onClick={no}>아니오</button></span>;
