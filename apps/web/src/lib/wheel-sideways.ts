/** Pixels per wheel "line" (Firefox reports some mice in lines). */
const LINE_PX = 16;

/**
 * How far a mouse wheel turn should move a sideways scroller, in pixels, or null to leave the
 * event alone: a mostly horizontal gesture (it scrolls natively), a pinch zoom, a scroller that
 * doesn't overflow, or one already at the end it would move towards, so the page scrolls on.
 */
export function wheelToSideways(
  e: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey">,
  el: Pick<HTMLElement, "scrollLeft" | "scrollWidth" | "clientWidth">,
): number | null {
  if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return null;
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? el.clientWidth : 1;
  const delta = e.deltaY * unit;
  // `scrollLeft` can be fractional at the end under zoom; the widths are whole pixels.
  const canMove =
    delta < 0 ? el.scrollLeft > 0 : Math.ceil(el.scrollLeft) < el.scrollWidth - el.clientWidth;
  return canMove ? delta : null;
}

/**
 * A ref callback that lets the mouse wheel scroll a row sideways while the pointer is over it.
 * The listener is not passive, so it can keep the page from scrolling too.
 */
export function wheelScrollsSideways(el: HTMLElement | null) {
  if (!el) return;
  const onWheel = (e: WheelEvent) => {
    const delta = wheelToSideways(e, el);
    if (delta === null) return;
    e.preventDefault();
    el.scrollLeft += delta;
  };
  el.addEventListener("wheel", onWheel, { passive: false });
  return () => el.removeEventListener("wheel", onWheel);
}
