/**
 * How the message slots of one sender round are shared between the Recruiter Bulk Sends that
 * are running at the same time.
 *
 * Before, the sends were served in the order they started and each took every slot it could:
 * a send with 18 mailboxes and thousands of emails left filled the whole round, and a small send
 * that started later got a message only when the big one happened to be between its pauses
 * (37 emails took over half an hour). Now the slots are dealt out one at a time, a send getting
 * a second slot only after every send that has something ready got its first. A send that can
 * use fewer slots than its share leaves the rest to the others, so nothing goes unused.
 *
 * `ready[i]` is how many messages send i could send right now (one per mailbox that is free);
 * the result says how many of them it may send this round. `start` is the send dealt to first:
 * the sender moves it on every round, so when there are more sends than slots each still gets a
 * turn every few rounds instead of the last ones never getting any.
 */
export function shareSlots(ready: number[], slots: number, start = 0): number[] {
  const share = ready.map(() => 0);
  const n = ready.length;
  if (!n || !(slots > 0)) return share;
  let left = Math.min(Math.floor(slots), ready.reduce((sum, r) => sum + Math.max(0, r), 0));
  while (left > 0) {
    let dealt = false;
    for (let k = 0; k < n && left > 0; k++) {
      const i = (((start + k) % n) + n) % n;
      if (share[i]! < ready[i]!) {
        share[i]!++;
        left--;
        dealt = true;
      }
    }
    if (!dealt) break;
  }
  return share;
}
