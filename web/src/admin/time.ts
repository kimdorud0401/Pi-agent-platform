export const fmt = (iso?: string) => { const d = iso ? new Date(iso) : undefined; return d && !isNaN(+d) ? d.toLocaleString() : "-"; };
export const expired = (iso?: string) => !!iso && +new Date(iso) < Date.now();
