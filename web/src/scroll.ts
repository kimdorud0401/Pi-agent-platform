// True when the scroll container shows (nearly) its end, so new content may pull the view along.
export const nearBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }, px = 80) => el.scrollHeight - el.scrollTop - el.clientHeight <= px;
