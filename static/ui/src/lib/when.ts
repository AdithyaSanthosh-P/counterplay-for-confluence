/** A stored time as people read it: date and time, no seconds, in the viewer's locale. */
export const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
