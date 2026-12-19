import { render } from '../src/index.ts';

/** @type {WeakRef<() => string>[]} */
const alive = [];
// A function, so the last filter made isn't still in scope here.
function renderOnce() {
  function shout() {
    return 'x';
  }
  render('{{ a | shout }}', {}, { filters: { shout } });
  alive.push(new WeakRef(shout));
}
for (let i = 0; i < 1000; i++) renderOnce();
// What a WeakRef points to stays alive until the turn that made it ends.
for (let round = 0; round < 2; round++) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  /** @type {() => void} */ (globalThis.gc)();
}
console.log(alive.filter((ref) => ref.deref() !== undefined).length);
