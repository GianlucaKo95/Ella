// Rückfragen und Meldungen im Look der App statt alert()/confirm() des
// Browsers. Aufrufbar von überall, gezeichnet von <DialogHost>.

export type DialogOptions = {
  title: string;
  text?: string;
  confirm?: string; // Beschriftung des Hauptknopfs
  danger?: boolean; // löscht etwas oder ist nicht umkehrbar
};
type Dialog = DialogOptions & { id: number; cancelable: boolean; resolve: (ok: boolean) => void };

let queue: Dialog[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: Dialog[]) {
  queue = next;
  listeners.forEach((l) => l());
}

function open(options: DialogOptions, cancelable: boolean): Promise<boolean> {
  return new Promise((resolve) => update([...queue, { ...options, id: nextId++, cancelable, resolve }]));
}

/** Rückfrage: true nur, wenn der Hauptknopf getippt wurde. */
export const ask = (options: DialogOptions & { confirm: string }) => open(options, true);

/** Meldung mit einem "OK". */
export const tell = (title: string, text?: string) => open({ title, text }, false);

export function closeDialog(dialog: Dialog, ok: boolean) {
  update(queue.filter((d) => d.id !== dialog.id));
  dialog.resolve(ok);
}

export const subscribeDialogs = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const currentDialog = () => queue[0] ?? null;
