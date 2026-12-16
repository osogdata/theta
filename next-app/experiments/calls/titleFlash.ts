/**
 * Swaps `document.title` with `text` every second, so a ringing call is seen
 * in a background tab. Returns the stop, which restores the title it found.
 */
export function flashTitle(text: string): () => void {
  const original = document.title;
  let flashed = true;
  document.title = text;
  const timer = setInterval(() => {
    flashed = !flashed;
    document.title = flashed ? text : original;
  }, 1000);
  return () => {
    clearInterval(timer);
    document.title = original;
  };
}
